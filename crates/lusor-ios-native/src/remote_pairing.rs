//! Explicit, user-approved iOS 27+ RemotePairing transport over Wi-Fi and routed Tailscale.
//!
//! Uses upstream `idevice`'s `remote_pairing` module to pair explicitly with an iPhone
//! (requiring user Trust approval or a 6-digit PIN on the device), persist the resulting
//! `RpPairingFile` inside an owner-only `0700`/`0600` store, and open authenticated
//! TLS-PSK CoreDevice tunnels for [`crate::ConnectOptions::network`].
//!
//! Security invariants:
//! - Never auto-pairs or auto-trusts an unauthenticated network host.
//! - Pairing credentials are stored with `0700` directory and `0600` atomic symlink-safe writes.
//! - All pairing, parsing, verify, and tunnel setup calls execute under a no-op `tracing`
//!   subscriber so wire payloads and keys are never logged.
//! - Pairing keys and raw secrets never appear in `Debug`, `Display`, errors, or JSON output.

use std::fmt;
use std::future::Future;
use std::io::ErrorKind;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use idevice::IdeviceError;
use idevice::IdeviceService;
use idevice::RsdService;
use idevice::pairing_file::PairingFile;
use idevice::remote_pairing::errors::RemotePairingError;
use idevice::remote_pairing::{
    RemotePairingClient, RemotePairingLockdownService, RpPairingFile, RpPairingSocket,
    RpPairingSocketProvider, connect_tls_psk_tunnel_native,
};
use idevice::services::lockdown::LockdownClient;
use serde::{Deserialize, Serialize};
use tokio::net::TcpStream;

use crate::doctor::DoctorDevice;
use crate::pairing::{
    AbortOnDrop, DefaultPairingStore, PairedProvider, PairingStore, checked_store_dir, quiet,
    read_secure_file, remove_secure_file, secure_file_exists, write_secure_file,
};
use crate::{
    DeviceConnection, Error, NetOpener, NetTunnel, Result, STEP_TIMEOUT, WEBINSPECTOR_RSD_SERVICES,
    bounded, ddi, ios_major, list_raw_devices, lockdown_info, pick_usb_device, provider, rsd,
    same_udid,
};

/// Default TCP port served by Apple's `remotepairingdeviced` on iOS 27+.
pub const DEFAULT_REMOTE_PAIRING_PORT: u16 = 49152;

/// Environment variable overriding the RemotePairing store directory.
pub const REMOTE_PAIRING_DIR_ENV: &str = "LUSOR_IOS_REMOTE_PAIRING_DIR";

const HOST_IDENTITY_FILE: &str = "host-identity.json";
const INDEX_FILE: &str = "index.json";
const REMOTE_TCP_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const REMOTE_PAIR_VERIFY_TIMEOUT: Duration = Duration::from_secs(25);
const REMOTE_PAIR_SETUP_TIMEOUT: Duration = Duration::from_secs(90);
const REMOTE_DOCTOR_TIMEOUT: Duration = Duration::from_secs(15);

fn default_remote_pairing_port() -> u16 {
    DEFAULT_REMOTE_PAIRING_PORT
}

/// Validated remote iOS host target (`<ip-or-host>[:port]`).
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct RemoteIosHost {
    /// Canonical lowercase IP literal or DNS/Tailscale hostname (without brackets).
    pub host: String,
    /// RemotePairing TCP control port (defaults to [`DEFAULT_REMOTE_PAIRING_PORT`]).
    pub port: u16,
}

impl RemoteIosHost {
    /// Formats the endpoint in canonical `host:port` form (bracketing IPv6 addresses).
    #[must_use]
    pub fn normalized(&self) -> String {
        if self.host.contains(':') {
            format!("[{}]:{}", self.host, self.port)
        } else {
            format!("{}:{}", self.host, self.port)
        }
    }

    /// Formats the endpoint concisely for CLI hints (omitting the default port `49152`).
    #[must_use]
    pub fn display_for_cli(&self) -> String {
        if self.port == DEFAULT_REMOTE_PAIRING_PORT {
            self.host.clone()
        } else {
            self.normalized()
        }
    }

    /// Resolves this endpoint to a concrete TCP [`SocketAddr`] within a bounded timeout.
    ///
    /// # Errors
    ///
    /// Returns [`Error`] with code `unreachable`, `timeout`, or `bad_request` if resolution fails.
    pub async fn resolve(&self) -> Result<SocketAddr> {
        if let Ok(ip) = self.host.parse::<IpAddr>() {
            return Ok(SocketAddr::new(ip, self.port));
        }
        let host = self.host.clone();
        let port = self.port;
        let addrs: Vec<SocketAddr> = bounded(
            "resolve remote iOS host",
            REMOTE_TCP_CONNECT_TIMEOUT,
            async move {
                tokio::net::lookup_host((host.as_str(), port))
                    .await
                    .map(Iterator::collect)
                    .map_err(|err| {
                        Error::new(
                            "unreachable",
                            format!("failed to resolve remote iOS host {host}: {err}"),
                        )
                    })
            },
        )
        .await?;
        addrs
            .into_iter()
            .find(|addr| !addr.ip().is_unspecified())
            .ok_or_else(|| {
                Error::new(
                    "unreachable",
                    format!(
                        "remote iOS host {} resolved to no usable address",
                        self.host
                    ),
                )
            })
    }
}

impl fmt::Display for RemoteIosHost {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.normalized())
    }
}

/// Parses and strictly validates a remote iOS host string (`<ip-or-host>[:port]`).
///
/// Accepts IPv4 (`192.168.1.42`, `100.64.0.2:49152`), IPv6 (`fd7a::1`, `[fd7a::1]:49152`),
/// and hostnames (`iphone.tailnet.ts.net`, `iphone.local:49152`). Rejects URL schemes,
/// paths, whitespace, control characters, unspecified addresses (`0.0.0.0`, `::`), and
/// invalid or zero ports.
///
/// # Errors
///
/// Returns [`Error`] with code `bad_request` when `raw` is not a valid `<host[:port]>`.
pub fn parse_remote_ios_host(raw: &str) -> Result<RemoteIosHost> {
    if raw.chars().any(|c| c.is_control() || c == '\0') {
        return Err(Error::new(
            "bad_request",
            "remote iOS host must not contain control characters",
        ));
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(Error::new(
            "bad_request",
            "remote iOS host cannot be empty; expected <ip-or-host>[:port]",
        ));
    }
    if trimmed.chars().any(char::is_whitespace) {
        return Err(Error::new(
            "bad_request",
            "remote iOS host must not contain whitespace or control characters",
        ));
    }
    if trimmed.contains("://") {
        return Err(Error::new(
            "bad_request",
            "remote iOS host must be <ip-or-host>[:port] without a URL scheme (omit http:// or tcp://)",
        ));
    }
    if trimmed.contains(['/', '?', '#', '@', '\\']) {
        return Err(Error::new(
            "bad_request",
            "remote iOS host must be <ip-or-host>[:port] with no path, query, or userinfo",
        ));
    }

    let (raw_host, port) = if let Some(after_open) = trimmed.strip_prefix('[') {
        let Some((inside, rest)) = after_open.split_once(']') else {
            return Err(Error::new(
                "bad_request",
                "invalid IPv6 remote iOS host: missing closing ']'",
            ));
        };
        if inside.is_empty() {
            return Err(Error::new(
                "bad_request",
                "invalid IPv6 remote iOS host: empty brackets",
            ));
        }
        let ip: IpAddr = inside.parse().map_err(|_| {
            Error::new(
                "bad_request",
                format!("invalid IPv6 literal in remote iOS host: {inside:?}"),
            )
        })?;
        if !matches!(ip, IpAddr::V6(_)) {
            return Err(Error::new(
                "bad_request",
                "bracketed remote iOS host must contain an IPv6 address",
            ));
        }
        let port = if rest.is_empty() {
            DEFAULT_REMOTE_PAIRING_PORT
        } else if let Some(port_str) = rest.strip_prefix(':') {
            parse_remote_port(port_str)?
        } else {
            return Err(Error::new(
                "bad_request",
                "invalid remote iOS host: expected optional :port after ']'",
            ));
        };
        (ip.to_string(), port)
    } else if trimmed.contains(']') {
        return Err(Error::new(
            "bad_request",
            "invalid remote iOS host: unexpected ']'",
        ));
    } else if let Ok(ip) = trimmed.parse::<IpAddr>() {
        (ip.to_string(), DEFAULT_REMOTE_PAIRING_PORT)
    } else if let Some((h, p)) = trimmed.rsplit_once(':') {
        if h.contains(':') {
            return Err(Error::new(
                "bad_request",
                "invalid IPv6 remote iOS host; wrap IPv6 addresses with a port in brackets like [fd7a::1]:49152",
            ));
        }
        let port = parse_remote_port(p)?;
        (h.to_string(), port)
    } else {
        (trimmed.to_string(), DEFAULT_REMOTE_PAIRING_PORT)
    };

    let canonical_host = if let Ok(ip) = raw_host.parse::<IpAddr>() {
        if ip.is_unspecified() {
            return Err(Error::new(
                "bad_request",
                "remote iOS host cannot be an unspecified address (0.0.0.0 or ::)",
            ));
        }
        ip.to_string()
    } else {
        validate_hostname(&raw_host)?
    };

    Ok(RemoteIosHost {
        host: canonical_host,
        port,
    })
}

fn parse_remote_port(raw: &str) -> Result<u16> {
    if raw.is_empty() || !raw.bytes().all(|b| b.is_ascii_digit()) {
        return Err(Error::new(
            "bad_request",
            format!("invalid remote iOS port {raw:?}: expected an integer between 1 and 65535"),
        ));
    }
    let port: u16 = raw.parse().map_err(|_| {
        Error::new(
            "bad_request",
            format!("invalid remote iOS port {raw:?}: expected an integer between 1 and 65535"),
        )
    })?;
    if port == 0 {
        return Err(Error::new(
            "bad_request",
            "remote iOS port must be between 1 and 65535 (got 0)",
        ));
    }
    Ok(port)
}

fn validate_hostname(raw: &str) -> Result<String> {
    let trimmed = raw.strip_suffix('.').unwrap_or(raw);
    if trimmed.is_empty() || trimmed.len() > 253 {
        return Err(Error::new(
            "bad_request",
            format!("invalid remote iOS hostname {raw:?}"),
        ));
    }
    for label in trimmed.split('.') {
        if label.is_empty()
            || label.len() > 63
            || label.starts_with('-')
            || label.ends_with('-')
            || !label
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            return Err(Error::new(
                "bad_request",
                format!("invalid remote iOS hostname {raw:?}"),
            ));
        }
    }
    Ok(trimmed.to_ascii_lowercase())
}

/// Validates a 6-digit RemotePairing PIN without echoing the input on error.
///
/// # Errors
///
/// Returns [`Error`] with code `bad_request` if the trimmed PIN is not exactly 6 ASCII digits.
pub fn validate_remote_pin(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.len() != 6 || !trimmed.bytes().all(|b| b.is_ascii_digit()) {
        return Err(Error::new(
            "bad_request",
            "RemotePairing PIN must be exactly 6 digits",
        ));
    }
    Ok(trimmed.to_string())
}

/// Non-secret metadata for a stored RemotePairing device credential.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemotePairingRecord {
    /// Device UDID reported by the iPhone during RemotePairing setup.
    pub udid: String,
    /// Last paired IP address or hostname when configured for network RemotePairing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    /// RemotePairing TCP control port (defaults to 49152).
    #[serde(default = "default_remote_pairing_port")]
    pub port: u16,
    /// Device display name reported during pairing (for example `iPhone Air`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Hardware model identifier reported during pairing (for example `iPhone18,4`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// Unix timestamp in seconds when this pairing record was stored or verified.
    pub paired_at_unix: u64,
}

impl RemotePairingRecord {
    /// Returns the parsed [`RemoteIosHost`] when `host` is set and valid.
    #[must_use]
    pub fn endpoint(&self) -> Option<RemoteIosHost> {
        let host = self.host.as_deref()?;
        if host.contains(':') {
            parse_remote_ios_host(&format!("[{host}]:{}", self.port)).ok()
        } else {
            parse_remote_ios_host(&format!("{host}:{}", self.port)).ok()
        }
    }

    /// Formats the host/port concisely for CLI flags (omitting default port 49152).
    #[must_use]
    pub fn cli_host(&self) -> Option<String> {
        self.endpoint().map(|ep| ep.display_for_cli())
    }
}

/// Outcome returned by [`pair_remote`] and [`seed_remote_pairing_usb`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemotePairOutcome {
    /// Stored non-secret device pairing metadata.
    pub record: RemotePairingRecord,
    /// `true` when an existing stored credential was already accepted by the iPhone.
    pub already_paired: bool,
}

/// Diagnostic result returned by [`doctor_remote`].
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteDoctorReport {
    /// Target host and port checked.
    pub endpoint: String,
    /// Whether a local RemotePairing credential exists for this host/UDID.
    pub paired_locally: bool,
    /// Whether the remote iPhone is iOS 27+, authenticated, and ready for control.
    pub ready: bool,
    /// Structured device readiness details when the tunnel connected.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub device: Option<DoctorDevice>,
    /// Machine-readable error code when readiness check failed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    /// Human-readable status summary.
    pub summary: String,
    /// Actionable remediation hint when `ready` is `false`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fix: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HostIdentityFile {
    host_name: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemotePairingIndex {
    version: u32,
    #[serde(default)]
    records: Vec<RemotePairingRecord>,
}

/// Redacted holder for a parsed `RpPairingFile` so secrets can never format into `Debug`.
struct SecretPairingFile(RpPairingFile);

impl fmt::Debug for SecretPairingFile {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("SecretPairingFile(<redacted>)")
    }
}

/// Owner-only file store for iOS RemotePairing credentials (`0700` dir, `0600` atomic writes).
///
/// Defaults to `LUSOR_IOS_REMOTE_PAIRING_DIR` when set and non-blank, otherwise
/// `~/.phone-cli/ios-remote-pairings/`. Refuses relative paths, `.` / `..`, invalid UDIDs,
/// and symbolic links.
#[derive(Debug, Clone)]
pub struct RemotePairingStore {
    dir: PathBuf,
}

impl RemotePairingStore {
    /// Creates a store rooted at `dir`.
    #[must_use]
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self { dir: dir.into() }
    }

    /// Resolves the default store from `LUSOR_IOS_REMOTE_PAIRING_DIR` or
    /// `~/.phone-cli/ios-remote-pairings`.
    #[must_use]
    pub fn from_env() -> Self {
        if let Some(dir) = std::env::var_os(REMOTE_PAIRING_DIR_ENV) {
            let trimmed = dir.to_string_lossy().trim().to_string();
            if !trimmed.is_empty() {
                return Self::new(trimmed);
            }
        }
        let home = std::env::var_os("HOME")
            .or_else(|| std::env::var_os("USERPROFILE"))
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("/tmp"));
        Self::new(home.join(".phone-cli").join("ios-remote-pairings"))
    }

    /// Returns the configured store directory path.
    #[must_use]
    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// Returns the persistent per-install unique host name (`phone-cli-<uuid-prefix>`),
    /// generating and saving it on first use so separate machines never overwrite each other's
    /// RemotePairing record on the same iPhone.
    ///
    /// # Errors
    ///
    /// Returns [`Error`] if the store path is invalid, symlinked, or cannot be read/written.
    pub fn host_name(&self) -> Result<String> {
        let _ = checked_store_dir(&self.dir, REMOTE_PAIRING_DIR_ENV)?;
        if let Some(bytes) =
            read_secure_file(&self.dir, REMOTE_PAIRING_DIR_ENV, HOST_IDENTITY_FILE)?
            && let Ok(parsed) = serde_json::from_slice::<HostIdentityFile>(&bytes)
        {
            let candidate = parsed.host_name.trim();
            if !candidate.is_empty()
                && candidate.len() <= 64
                && candidate.bytes().all(|b| b.is_ascii_graphic())
            {
                return Ok(candidate.to_string());
            }
        }
        let short = &uuid::Uuid::new_v4().simple().to_string()[..12];
        let generated = format!("phone-cli-{short}");
        let encoded = serde_json::to_vec_pretty(&HostIdentityFile {
            host_name: generated.clone(),
        })
        .map_err(|_| Error::new("pairing", "failed to encode host identity"))?;
        write_secure_file(
            &self.dir,
            REMOTE_PAIRING_DIR_ENV,
            HOST_IDENTITY_FILE,
            &encoded,
        )?;
        Ok(generated)
    }

    /// Lists all saved remote pairing records whose credential files are present on disk.
    ///
    /// # Errors
    ///
    /// Returns [`Error`] if the store directory or index violates path/symlink checks or is corrupt.
    pub fn list(&self) -> Result<Vec<RemotePairingRecord>> {
        let index = self.read_index()?;
        let mut out = Vec::with_capacity(index.records.len());
        for record in index.records {
            let Ok(file_name) = rppairing_filename(&record.udid) else {
                continue;
            };
            if secure_file_exists(&self.dir, REMOTE_PAIRING_DIR_ENV, &file_name)? {
                out.push(record);
            }
        }
        Ok(out)
    }

    /// Resolves the stored [`RemotePairingRecord`] for `endpoint` (and optional `udid`).
    ///
    /// # Errors
    ///
    /// Returns [`Error`] with code `unpaired`, `ambiguous_device`, or `pairing`.
    pub fn resolve_for_endpoint(
        &self,
        endpoint: &RemoteIosHost,
        explicit_udid: Option<&str>,
    ) -> Result<RemotePairingRecord> {
        let records = self.list()?;
        if let Some(want) = explicit_udid.map(str::trim).filter(|s| !s.is_empty()) {
            return records
                .into_iter()
                .find(|r| same_udid(&r.udid, want))
                .ok_or_else(|| {
                    Error::new(
                        "unpaired",
                        format!(
                            "no RemotePairing record found for UDID {want}; run `phone devices pair-remote {}` to pair explicitly",
                            endpoint.display_for_cli()
                        ),
                    )
                });
        }

        let exact_matches: Vec<RemotePairingRecord> = records
            .iter()
            .filter(|r| {
                r.host
                    .as_deref()
                    .is_some_and(|h| h.eq_ignore_ascii_case(&endpoint.host))
                    && r.port == endpoint.port
            })
            .cloned()
            .collect();
        if exact_matches.len() == 1 {
            return Ok(exact_matches.into_iter().next().unwrap());
        }
        if exact_matches.len() > 1 {
            return Err(Error::new(
                "ambiguous_device",
                format!(
                    "multiple RemotePairing records match {}; pass --device <udid>",
                    endpoint.normalized()
                ),
            ));
        }

        let host_matches: Vec<RemotePairingRecord> = records
            .iter()
            .filter(|r| {
                r.host
                    .as_deref()
                    .is_some_and(|h| h.eq_ignore_ascii_case(&endpoint.host))
            })
            .cloned()
            .collect();
        if host_matches.len() == 1 {
            return Ok(host_matches.into_iter().next().unwrap());
        }
        if host_matches.len() > 1 {
            return Err(Error::new(
                "ambiguous_device",
                format!(
                    "multiple RemotePairing records match host {}; pass --device <udid>",
                    endpoint.host
                ),
            ));
        }

        let unbound_hint = records
            .iter()
            .find(|r| r.host.is_none())
            .map(|r| {
                format!(
                    " (or pass --device {} --ios-host {} to use an existing USB-seeded pairing)",
                    r.udid,
                    endpoint.display_for_cli()
                )
            })
            .unwrap_or_default();

        Err(Error::new(
            "unpaired",
            format!(
                "no RemotePairing record found for {}; run `phone devices pair-remote {}` to pair explicitly{unbound_hint}",
                endpoint.normalized(),
                endpoint.display_for_cli()
            ),
        ))
    }

    /// Saves a pairing credential and its non-secret metadata atomically with `0700`/`0600` modes.
    ///
    /// # Errors
    ///
    /// Returns [`Error`] on invalid UDID, symlink/path-traversal violations, or I/O failure.
    pub fn save_record(&self, record: &RemotePairingRecord, rp_bytes: &[u8]) -> Result<()> {
        let file_name = rppairing_filename(&record.udid)?;
        // Validate the credential parses cleanly under a no-op tracing subscriber before persisting.
        let _ = parse_rp_pairing_file_quiet(rp_bytes)?;
        write_secure_file(&self.dir, REMOTE_PAIRING_DIR_ENV, &file_name, rp_bytes)?;

        let mut index = self.read_index()?;
        index.version = 1;
        if let Some(existing) = index
            .records
            .iter_mut()
            .find(|r| same_udid(&r.udid, &record.udid))
        {
            *existing = record.clone();
        } else {
            index.records.push(record.clone());
        }
        self.write_index(&index)
    }

    /// Removes the stored RemotePairing credential matching `query` (UDID, `host`, or `host:port`).
    ///
    /// # Errors
    ///
    /// Returns [`Error`] with code `not_found`, `ambiguous_device`, or `pairing`.
    pub fn remove(&self, query: &str) -> Result<RemotePairingRecord> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Err(Error::new(
                "bad_request",
                "unpair-remote requires a device UDID or remote host",
            ));
        }

        let mut index = self.read_index()?;
        let parsed_host = parse_remote_ios_host(trimmed).ok();

        let matches: Vec<usize> = index
            .records
            .iter()
            .enumerate()
            .filter(|(_, r)| {
                same_udid(&r.udid, trimmed)
                    || parsed_host.as_ref().is_some_and(|ep| {
                        r.host
                            .as_deref()
                            .is_some_and(|h| h.eq_ignore_ascii_case(&ep.host))
                            && (r.port == ep.port || !trimmed.contains(':'))
                    })
                    || r.host
                        .as_deref()
                        .is_some_and(|h| h.eq_ignore_ascii_case(trimmed))
            })
            .map(|(i, _)| i)
            .collect();

        match matches.len() {
            0 => {
                // Clean up an orphaned `<UDID>.rppairing` file if the user passed a valid UDID.
                if let Ok(file_name) = rppairing_filename(trimmed)
                    && remove_secure_file(&self.dir, REMOTE_PAIRING_DIR_ENV, &file_name)?
                {
                    return Ok(RemotePairingRecord {
                        udid: trimmed.to_string(),
                        host: None,
                        port: DEFAULT_REMOTE_PAIRING_PORT,
                        name: None,
                        model: None,
                        paired_at_unix: 0,
                    });
                }
                Err(Error::new(
                    "not_found",
                    format!("no saved RemotePairing record matches \"{trimmed}\""),
                ))
            }
            1 => {
                let removed = index.records.remove(matches[0]);
                let file_name = rppairing_filename(&removed.udid)?;
                let _ = remove_secure_file(&self.dir, REMOTE_PAIRING_DIR_ENV, &file_name)?;
                self.write_index(&index)?;
                Ok(removed)
            }
            n => Err(Error::new(
                "ambiguous_device",
                format!(
                    "\"{trimmed}\" matches {n} saved RemotePairing records; pass the exact UDID"
                ),
            )),
        }
    }

    fn load_pairing_file(&self, udid: &str) -> Result<SecretPairingFile> {
        let file_name = rppairing_filename(udid)?;
        let Some(bytes) = read_secure_file(&self.dir, REMOTE_PAIRING_DIR_ENV, &file_name)? else {
            return Err(Error::new(
                "unpaired",
                format!("no RemotePairing credential file found for UDID {udid}"),
            ));
        };
        parse_rp_pairing_file_quiet(&bytes)
    }

    fn read_index(&self) -> Result<RemotePairingIndex> {
        let Some(bytes) = read_secure_file(&self.dir, REMOTE_PAIRING_DIR_ENV, INDEX_FILE)? else {
            return Ok(RemotePairingIndex {
                version: 1,
                records: Vec::new(),
            });
        };
        serde_json::from_slice(&bytes).map_err(|_| {
            Error::new(
                "pairing",
                "stored RemotePairing index is corrupt; remove or re-pair the device",
            )
        })
    }

    fn write_index(&self, index: &RemotePairingIndex) -> Result<()> {
        let bytes = serde_json::to_vec_pretty(index)
            .map_err(|_| Error::new("pairing", "failed to serialize RemotePairing index"))?;
        write_secure_file(&self.dir, REMOTE_PAIRING_DIR_ENV, INDEX_FILE, &bytes)
    }
}

fn validate_udid_key(udid: &str) -> Result<&str> {
    let trimmed = udid.trim();
    let valid = !trimmed.is_empty()
        && trimmed.len() <= 128
        && trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if !valid {
        return Err(Error::new(
            "pairing",
            format!("the iPhone UDID {udid:?} is not a valid identifier"),
        ));
    }
    Ok(trimmed)
}

fn rppairing_filename(udid: &str) -> Result<String> {
    let clean = validate_udid_key(udid)?;
    Ok(format!("{clean}.rppairing"))
}

fn parse_rp_pairing_file_quiet(bytes: &[u8]) -> Result<SecretPairingFile> {
    // INVARIANT: `RpPairingFile::from_bytes` logs the raw plist dictionary at `tracing::debug!`,
    // which includes `private_key`. Run under `NoSubscriber` and never echo raw plist content.
    let parsed = tracing::subscriber::with_default(
        tracing::subscriber::NoSubscriber::default(),
        || RpPairingFile::from_bytes(bytes),
    )
    .map_err(|_| {
        Error::new(
            "pairing",
            "stored RemotePairing credential is invalid or unreadable; re-pair with `phone devices pair-remote <host>`",
        )
    })?;
    if parsed.identifier().trim().is_empty() {
        return Err(Error::new(
            "pairing",
            "stored RemotePairing credential is missing a host identifier",
        ));
    }
    Ok(SecretPairingFile(parsed))
}

fn serialize_rp_pairing_file_quiet(pf: &RpPairingFile) -> Vec<u8> {
    tracing::subscriber::with_default(tracing::subscriber::NoSubscriber::default(), || {
        pf.to_bytes()
    })
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// Lists saved RemotePairing records from [`RemotePairingStore::from_env`].
///
/// # Errors
///
/// Returns [`Error`] if the store path is invalid or unreadable.
pub fn list_remote_pairings() -> Result<Vec<RemotePairingRecord>> {
    RemotePairingStore::from_env().list()
}

/// Explicitly pairs this host with an iOS 27+ iPhone over Wi-Fi or Tailscale RemotePairing.
///
/// Requires explicit user approval on the iPhone (Trust / consent dialog or 6-digit PIN).
/// Persists the authenticated `RpPairingFile` and host metadata in `store` with `0700`/`0600`
/// atomic symlink-safe writes. Never logs keys or secrets.
///
/// # Errors
///
/// Returns [`Error`] on connection refusal, unreachability, timeout, user rejection, invalid PIN,
/// UDID mismatch, or storage failure.
pub async fn pair_remote<F, Fut>(
    endpoint: &RemoteIosHost,
    expected_udid: Option<&str>,
    store: &RemotePairingStore,
    on_wait_user: impl Fn(&str) + Send + Sync + 'static,
    on_pin_prompt: F,
) -> Result<RemotePairOutcome>
where
    F: Fn() -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Result<String>> + Send + 'static,
{
    let host_name = store.host_name()?;
    let existing = store
        .resolve_for_endpoint(endpoint, expected_udid)
        .ok()
        .and_then(|rec| {
            store
                .load_pairing_file(&rec.udid)
                .ok()
                .map(|pf| (rec, pf.0))
        });

    let addr = endpoint.resolve().await?;
    let tcp = connect_remote_tcp(addr, endpoint).await?;
    let socket = RpPairingSocket::new(tcp);

    let endpoint_clone = endpoint.clone();
    let expected = expected_udid.map(ToString::to_string);
    let outcome = run_remote_pairing_exchange(
        socket,
        host_name,
        existing,
        Some(endpoint_clone),
        expected,
        on_wait_user,
        on_pin_prompt,
    )
    .await?;

    let (record, rp_bytes, already_paired) = outcome;
    store.save_record(&record, &rp_bytes)?;
    Ok(RemotePairOutcome {
        record,
        already_paired,
    })
}

/// Explicitly seeds a RemotePairing credential over USB via
/// `com.apple.dt.remotepairingdeviced.lockdown` so the iPhone can later be driven over Wi-Fi
/// or Tailscale with `--ios-host`.
///
/// # Errors
///
/// Returns [`Error`] if no matching USB iPhone is connected, lockdown pairing is missing or
/// rejected, RemotePairing setup fails, or storage fails.
pub async fn seed_remote_pairing_usb<F, Fut>(
    udid: Option<&str>,
    host_hint: Option<&RemoteIosHost>,
    store: &RemotePairingStore,
    on_wait_user: impl Fn(&str) + Send + Sync + 'static,
    on_pin_prompt: F,
) -> Result<RemotePairOutcome>
where
    F: Fn() -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Result<String>> + Send + 'static,
{
    let host_name = store.host_name()?;
    let raw_devices = list_raw_devices().await?;
    let dev = match udid.map(str::trim).filter(|s| !s.is_empty()) {
        Some(want) => pick_usb_device(raw_devices, want)?,
        None => {
            let usb_only: Vec<_> = raw_devices
                .into_iter()
                .filter(|d| matches!(d.connection_type, idevice::usbmuxd::Connection::Usb))
                .collect();
            match usb_only.len() {
                0 => {
                    return Err(Error::new(
                        "no_device",
                        "no USB-attached iPhone found via usbmuxd; connect over USB or omit --usb to pair over Wi-Fi/Tailscale",
                    ));
                }
                1 => usb_only.into_iter().next().unwrap(),
                n => {
                    return Err(Error::new(
                        "ambiguous_device",
                        format!("{n} USB iPhones attached; pass --udid <udid>"),
                    ));
                }
            }
        }
    };

    let lockdown_store = DefaultPairingStore::from_env();
    let Some(lockdown_bytes) = lockdown_store.get(&dev.udid).await? else {
        return Err(Error::new(
            "untrusted",
            "this computer is not paired with the USB iPhone yet; unlock it and tap Trust first",
        ));
    };
    let lockdown_pf = PairingFile::from_bytes(&lockdown_bytes).map_err(|_| {
        Error::new(
            "pairing",
            "stored USB lockdown pairing record did not parse",
        )
    })?;

    let existing = store
        .list()?
        .into_iter()
        .find(|r| same_udid(&r.udid, &dev.udid))
        .and_then(|rec| {
            store
                .load_pairing_file(&rec.udid)
                .ok()
                .map(|pf| (rec, pf.0))
        });

    let rp_service = bounded(
        "remote pairing usb service",
        STEP_TIMEOUT,
        quiet(async {
            let prov = PairedProvider::new(provider(&dev), lockdown_pf);
            RemotePairingLockdownService::connect(&prov)
                .await
                .map_err(map_rp_err("connect remotepairingdeviced over USB"))
        }),
    )
    .await?;

    let socket = rp_service
        .idevice
        .get_socket()
        .ok_or_else(|| Error::new("transport", "USB remotepairingdeviced returned no socket"))?;
    let rp_socket = RpPairingSocket::new(socket);

    let (record, rp_bytes, already_paired) = run_remote_pairing_exchange(
        rp_socket,
        host_name,
        existing,
        host_hint.cloned(),
        Some(dev.udid.clone()),
        on_wait_user,
        on_pin_prompt,
    )
    .await?;

    store.save_record(&record, &rp_bytes)?;
    Ok(RemotePairOutcome {
        record,
        already_paired,
    })
}

async fn run_remote_pairing_exchange<R, F, Fut>(
    socket: R,
    host_name: String,
    existing: Option<(RemotePairingRecord, RpPairingFile)>,
    endpoint: Option<RemoteIosHost>,
    expected_udid: Option<String>,
    on_wait_user: impl Fn(&str) + Send + Sync + 'static,
    on_pin_prompt: F,
) -> Result<(RemotePairingRecord, Vec<u8>, bool)>
where
    R: RpPairingSocketProvider + Send + 'static,
    F: Fn() -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Result<String>> + Send + 'static,
{
    let task = AbortOnDrop(tokio::spawn(quiet(async move {
        let mut rp = RemotePairingClient::new(socket, &host_name);
        rp.attempt_pair_verify()
            .await
            .map_err(map_rp_err("RemotePairing handshake"))?;

        let mut pf = if let Some((mut existing_record, mut existing_pf)) = existing {
            match rp.validate_pairing(&mut existing_pf).await {
                Ok(()) => {
                    if let Some(ep) = endpoint {
                        existing_record.host = Some(ep.host);
                        existing_record.port = ep.port;
                    }
                    existing_record.paired_at_unix = now_unix_secs();
                    let rp_bytes = serialize_rp_pairing_file_quiet(&existing_pf);
                    return Ok((existing_record, rp_bytes, true));
                }
                Err(IdeviceError::RemotePairing(RemotePairingError::PairVerifyFailed)) => {
                    RpPairingFile::generate(&host_name)
                }
                Err(err) => return Err(map_rp_err("RemotePairing verify")(err)),
            }
        } else {
            let mut probe_pf = RpPairingFile::generate(&host_name);
            match rp.validate_pairing(&mut probe_pf).await {
                Err(IdeviceError::RemotePairing(RemotePairingError::PairVerifyFailed)) => probe_pf,
                Ok(()) => {
                    return Err(Error::new(
                        "pairing",
                        "unexpected pair-verify acceptance for an unstored key",
                    ));
                }
                Err(err) => return Err(map_rp_err("RemotePairing verify")(err)),
            }
        };

        on_wait_user(
            "Unlock your iPhone and approve the pairing prompt (or enter the 6-digit PIN if shown)",
        );

        let (pin_err_tx, mut pin_err_rx) = tokio::sync::oneshot::channel::<Error>();
        let pin_err_tx = Arc::new(Mutex::new(Some(pin_err_tx)));
        let on_pin = Arc::new(on_pin_prompt);
        let pin_cb = move || {
            let on_pin = Arc::clone(&on_pin);
            let pin_err_tx = Arc::clone(&pin_err_tx);
            async move {
                match on_pin().await.and_then(|raw| validate_remote_pin(&raw)) {
                    Ok(valid_pin) => valid_pin,
                    Err(err) => {
                        if let Some(tx) = pin_err_tx
                            .lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner)
                            .take()
                        {
                            let _ = tx.send(err);
                        }
                        std::future::pending::<String>().await
                    }
                }
            }
        };

        let pair_res = tokio::select! {
            res = rp.pair(&mut pf, pin_cb) => res.map_err(map_rp_err("RemotePairing setup")),
            err = &mut pin_err_rx => {
                Err(err.unwrap_or_else(|_| Error::new("pairing", "RemotePairing PIN input cancelled")))
            }
        };
        pair_res?;

        let peer = rp
            .paired_peer_device()
            .map_err(map_rp_err("RemotePairing peer info"))?
            .clone();
        let peer_udid = validate_udid_key(&peer.remotepairing_udid)?.to_string();
        if let Some(want) = expected_udid.as_deref()
            && !same_udid(&peer_udid, want)
        {
            return Err(Error::new(
                "device_mismatch",
                format!(
                    "paired iPhone UDID {peer_udid} does not match expected --udid {want}; credential not saved"
                ),
            ));
        }

        let record = RemotePairingRecord {
            udid: peer_udid,
            host: endpoint.as_ref().map(|ep| ep.host.clone()),
            port: endpoint.map_or(DEFAULT_REMOTE_PAIRING_PORT, |ep| ep.port),
            name: (!peer.name.trim().is_empty()).then_some(peer.name),
            model: (!peer.model.trim().is_empty()).then_some(peer.model),
            paired_at_unix: now_unix_secs(),
        };
        let rp_bytes = serialize_rp_pairing_file_quiet(&pf);
        Ok((record, rp_bytes, false))
    })));

    bounded(
        "RemotePairing setup",
        REMOTE_PAIR_SETUP_TIMEOUT,
        async move {
            task.join().await.unwrap_or_else(|err| {
                Err(Error::new(
                    "pairing",
                    if err.is_panic() {
                        "RemotePairing setup aborted after an internal protocol error"
                    } else {
                        "RemotePairing setup was cancelled"
                    },
                ))
            })
        },
    )
    .await
}

/// Builds a [`NetOpener`] that opens an authenticated TLS-PSK CoreDevice tunnel over
/// Wi-Fi or Tailscale for [`crate::ConnectOptions::network`].
///
/// Validates upfront that a stored `RpPairingFile` exists in `store`. Never silently
/// re-pairs if the iPhone rejects the stored credential.
///
/// # Errors
///
/// Returns [`Error`] with code `unpaired`, `ambiguous_device`, or `pairing` if no valid
/// stored RemotePairing credential is available.
pub fn remote_net_opener(
    endpoint: RemoteIosHost,
    udid: Option<String>,
    store: RemotePairingStore,
) -> Result<NetOpener> {
    let record = store.resolve_for_endpoint(&endpoint, udid.as_deref())?;
    let SecretPairingFile(mut pf) = store.load_pairing_file(&record.udid)?;
    let host_name = store.host_name()?;

    Ok(Box::new(move || {
        Box::pin(async move {
            let addr = endpoint.resolve().await?;
            let control_tcp = connect_remote_tcp(addr, &endpoint).await?;

            let endpoint_for_err = endpoint.clone();
            let task = AbortOnDrop(tokio::spawn(quiet(async move {
                let mut rp =
                    RemotePairingClient::new(RpPairingSocket::new(control_tcp), &host_name);
                rp.attempt_pair_verify()
                    .await
                    .map_err(map_rp_err("RemotePairing handshake"))?;

                match rp.validate_pairing(&mut pf).await {
                    Ok(()) => {}
                    Err(IdeviceError::RemotePairing(
                        RemotePairingError::PairVerifyFailed
                        | RemotePairingError::PairingRejected(_),
                    )) => {
                        return Err(Error::new(
                            "pairing_rejected",
                            format!(
                                "the iPhone at {} rejected the stored RemotePairing credential; re-pair explicitly with `phone devices pair-remote {}`",
                                endpoint_for_err.normalized(),
                                endpoint_for_err.display_for_cli()
                            ),
                        ));
                    }
                    Err(err) => return Err(map_rp_err("RemotePairing pair-verify")(err)),
                }

                let tunnel_port = rp
                    .create_tcp_listener()
                    .await
                    .map_err(map_rp_err("RemotePairing createListener"))?;
                if tunnel_port == 0 {
                    return Err(Error::new(
                        "transport",
                        "RemotePairing createListener returned port 0",
                    ));
                }

                let tunnel_addr = SocketAddr::new(addr.ip(), tunnel_port);
                let tunnel_tcp = connect_remote_tcp(tunnel_addr, &endpoint_for_err).await?;
                let cd_tunnel = connect_tls_psk_tunnel_native(tunnel_tcp, rp.encryption_key())
                    .await
                    .map_err(map_rp_err("RemotePairing TLS-PSK tunnel"))?;

                let client_ip: IpAddr = cd_tunnel.info.client_address.parse().map_err(|_| {
                    Error::new(
                        "transport",
                        "RemotePairing CDTunnel returned an invalid client IPv6 address",
                    )
                })?;
                let server_ip: IpAddr = cd_tunnel.info.server_address.parse().map_err(|_| {
                    Error::new(
                        "transport",
                        "RemotePairing CDTunnel returned an invalid server IPv6 address",
                    )
                })?;
                let rsd_port = cd_tunnel.info.server_rsd_port;
                if rsd_port == 0 {
                    return Err(Error::new(
                        "transport",
                        "RemotePairing CDTunnel returned RSD port 0",
                    ));
                }

                let stream: Box<dyn crate::ReadWrite> = Box::new(cd_tunnel.into_inner());
                Ok((stream, client_ip, server_ip, rsd_port, rp))
            })));

            let (stream, client_ip, server_ip, rsd_port, rp) = bounded(
                "RemotePairing tunnel",
                REMOTE_PAIR_VERIFY_TIMEOUT,
                async move {
                    task.join().await.unwrap_or_else(|err| {
                        Err(Error::new(
                            "transport",
                            if err.is_panic() {
                                "RemotePairing tunnel aborted after an internal protocol error"
                            } else {
                                "RemotePairing tunnel task cancelled"
                            },
                        ))
                    })
                },
            )
            .await?;

            Ok(NetTunnel {
                stream,
                client_ip,
                server_ip,
                rsd_port,
                keepalive: Box::new(rp),
            })
        })
    }))
}

/// Probes an explicitly targeted RemotePairing iOS host without starting the display stream
/// or auto-pairing.
pub async fn doctor_remote(
    endpoint: &RemoteIosHost,
    udid: Option<&str>,
    store: &RemotePairingStore,
) -> RemoteDoctorReport {
    let record = match store.resolve_for_endpoint(endpoint, udid) {
        Ok(rec) => rec,
        Err(err) => {
            return RemoteDoctorReport {
                endpoint: endpoint.normalized(),
                paired_locally: false,
                ready: false,
                device: None,
                error_code: Some(err.code.to_string()),
                summary: err.message,
                fix: Some(format!(
                    "Run `phone devices pair-remote {}` to pair explicitly with this iPhone.",
                    endpoint.display_for_cli()
                )),
            };
        }
    };

    let opener = match remote_net_opener(endpoint.clone(), Some(record.udid.clone()), store.clone())
    {
        Ok(op) => op,
        Err(err) => {
            return RemoteDoctorReport {
                endpoint: endpoint.normalized(),
                paired_locally: false,
                ready: false,
                device: None,
                error_code: Some(err.code.to_string()),
                summary: err.message,
                fix: Some(format!(
                    "Run `phone devices pair-remote {}` to refresh this pairing record.",
                    endpoint.display_for_cli()
                )),
            };
        }
    };

    let probe_res = bounded("doctor remote", REMOTE_DOCTOR_TIMEOUT, async move {
        let net = opener().await?;
        let NetTunnel {
            stream,
            client_ip,
            server_ip,
            rsd_port,
            keepalive: _keepalive,
        } = net;
        let adapter = idevice::tcp::adapter::Adapter::new(Box::new(stream), client_ip, server_ip);
        let mut conn = rsd(adapter, rsd_port).await?;
        if let Some(got) = conn
            .1
            .properties
            .get("UniqueDeviceID")
            .and_then(|v| v.as_string())
            && !same_udid(got, &record.udid)
        {
            return Err(Error::new(
                "device_mismatch",
                format!(
                    "remote host {} reached iPhone {got}, not paired UDID {}",
                    endpoint.normalized(),
                    record.udid
                ),
            ));
        }

        let mut ld = LockdownClient::connect_rsd(&mut conn.0, &mut conn.1)
            .await
            .map_err(map_rp_err("lockdown over RSD"))?;
        let dev_mode = ld
            .get_value(
                Some("DeveloperModeStatus"),
                Some("com.apple.security.mac.amfi"),
            )
            .await
            .ok()
            .and_then(|v| v.as_boolean());
        let info = lockdown_info(&mut ld).await;
        let _ = ld.shutdown().await;

        let missing_ddi = ddi::missing_services(&conn.1);
        let ddi_ready = missing_ddi.is_empty();
        let webinspector_ready = WEBINSPECTOR_RSD_SERVICES
            .iter()
            .any(|svc| conn.1.services.contains_key(*svc));

        let mut issues = Vec::new();
        let (udid_out, device_name, model, ios_version, ios_supported, developer_mode) = match info {
            Ok(phone) => {
                let supported = ios_major(&phone.ios_version) >= 27;
                if !supported {
                    issues.push(format!(
                        "iOS {} detected; iOS 27 or later is required for zero-Xcode native control",
                        phone.ios_version
                    ));
                }
                (
                    phone.udid,
                    (!phone.name.is_empty()).then_some(phone.name),
                    (!phone.model.is_empty()).then_some(phone.model),
                    (!phone.ios_version.is_empty()).then_some(phone.ios_version),
                    Some(supported),
                    dev_mode.or(Some(true)),
                )
            }
            Err(err) if err.code == "developer_mode_off" => {
                issues.push(
                    "Developer Mode is off; enable Settings > Privacy & Security > Developer Mode"
                        .to_string(),
                );
                (
                    record.udid.clone(),
                    record.name.clone(),
                    record.model.clone(),
                    None,
                    None,
                    Some(false),
                )
            }
            Err(err) => return Err(err),
        };

        if !ddi_ready {
            issues.push(
                "Developer Disk Image services are not mounted yet (will auto-install on first connect)"
                    .to_string(),
            );
        }

        Ok(DoctorDevice {
            udid: udid_out,
            device_id: 0,
            connection: DeviceConnection::Network {
                address: endpoint.normalized(),
            },
            ios_version,
            model,
            ios_supported,
            paired: true,
            device_name,
            developer_mode,
            ddi_ready: Some(ddi_ready),
            webinspector_ready: Some(webinspector_ready),
            issues,
        })
    })
    .await;

    match probe_res {
        Ok(device) => {
            let ready = device.ios_supported == Some(true)
                && device.paired
                && device.developer_mode != Some(false);
            let label = device
                .device_name
                .as_deref()
                .or(device.model.as_deref())
                .unwrap_or(&device.udid);
            let ver = device.ios_version.as_deref().unwrap_or("unknown");
            let summary = if ready {
                format!(
                    "ready: {label} (iOS {ver}) reachable over RemotePairing at {}",
                    endpoint.normalized()
                )
            } else {
                format!(
                    "RemotePairing tunnel connected to {label} at {}, but setup action is needed",
                    endpoint.normalized()
                )
            };
            let fix = (!ready && !device.issues.is_empty()).then(|| device.issues.join(". "));
            RemoteDoctorReport {
                endpoint: endpoint.normalized(),
                paired_locally: true,
                ready,
                device: Some(device),
                error_code: None,
                summary,
                fix,
            }
        }
        Err(err) => {
            let fix = match err.code {
                "pairing_rejected" | "unpaired" => format!(
                    "Re-pair explicitly with `phone devices pair-remote {}`.",
                    endpoint.display_for_cli()
                ),
                "refused" | "unreachable" | "timeout" => format!(
                    "Verify the iPhone is unlocked, online on Wi-Fi or Tailscale, and reachable at {}.",
                    endpoint.normalized()
                ),
                _ => format!(
                    "Verify RemotePairing connectivity to {} and rerun `phone --ios-host {} doctor ios`.",
                    endpoint.normalized(),
                    endpoint.display_for_cli()
                ),
            };
            RemoteDoctorReport {
                endpoint: endpoint.normalized(),
                paired_locally: true,
                ready: false,
                device: None,
                error_code: Some(err.code.to_string()),
                summary: err.message,
                fix: Some(fix),
            }
        }
    }
}

async fn connect_remote_tcp(addr: SocketAddr, endpoint: &RemoteIosHost) -> Result<TcpStream> {
    let stream = bounded(
        "connect remote iOS host",
        REMOTE_TCP_CONNECT_TIMEOUT,
        async move {
            TcpStream::connect(addr).await.map_err(|err| {
                let code = match err.kind() {
                    ErrorKind::ConnectionRefused => "refused",
                    ErrorKind::TimedOut => "timeout",
                    ErrorKind::NetworkUnreachable
                    | ErrorKind::HostUnreachable
                    | ErrorKind::AddrNotAvailable => "unreachable",
                    _ => "unreachable",
                };
                Error::new(
                    code,
                    format!(
                        "cannot connect to remote iOS host {} ({addr}): {err}",
                        endpoint.normalized()
                    ),
                )
            })
        },
    )
    .await?;
    let _ = stream.set_nodelay(true);
    Ok(stream)
}

fn map_rp_err(ctx: &'static str) -> impl FnOnce(IdeviceError) -> Error {
    move |err| match err {
        IdeviceError::RemotePairing(RemotePairingError::PairVerifyFailed) => {
            Error::new("pairing_rejected", format!("{ctx}: pair-verify failed"))
        }
        IdeviceError::RemotePairing(RemotePairingError::PairingRejected(reason)) => {
            let clean = reason.trim();
            if clean.is_empty() {
                Error::new(
                    "pairing_rejected",
                    format!("{ctx}: pairing rejected by the iPhone"),
                )
            } else {
                Error::new(
                    "pairing_rejected",
                    format!("{ctx}: pairing rejected by the iPhone ({clean})"),
                )
            }
        }
        IdeviceError::RemotePairing(RemotePairingError::SrpAuthFailed) => Error::new(
            "pairing_rejected",
            format!("{ctx}: RemotePairing PIN or SRP authentication failed"),
        ),
        IdeviceError::RemotePairing(_) => {
            Error::new("pairing", format!("{ctx}: RemotePairing protocol error"))
        }
        IdeviceError::Socket(io_err) => {
            let code = match io_err.kind() {
                ErrorKind::ConnectionRefused => "refused",
                ErrorKind::TimedOut => "timeout",
                ErrorKind::NetworkUnreachable | ErrorKind::HostUnreachable => "unreachable",
                _ => "transport",
            };
            Error::new(code, format!("{ctx}: {io_err}"))
        }
        IdeviceError::Timeout => Error::new("timeout", format!("{ctx}: timed out")),
        IdeviceError::Plist(_) => {
            Error::new("pairing", format!("{ctx}: malformed RemotePairing plist"))
        }
        other => Error::new("transport", format!("{ctx}: {other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_remote_ios_host_accepts_ipv4_ipv6_and_hostnames() {
        let ipv4 = parse_remote_ios_host("100.92.14.8").unwrap();
        assert_eq!(ipv4.host, "100.92.14.8");
        assert_eq!(ipv4.port, DEFAULT_REMOTE_PAIRING_PORT);
        assert_eq!(ipv4.normalized(), "100.92.14.8:49152");
        assert_eq!(ipv4.display_for_cli(), "100.92.14.8");

        let ipv4_port = parse_remote_ios_host("192.168.1.42:55123").unwrap();
        assert_eq!(ipv4_port.host, "192.168.1.42");
        assert_eq!(ipv4_port.port, 55123);
        assert_eq!(ipv4_port.display_for_cli(), "192.168.1.42:55123");

        let ipv6 = parse_remote_ios_host("fd7a:115c:a1e0::1").unwrap();
        assert_eq!(ipv6.host, "fd7a:115c:a1e0::1");
        assert_eq!(ipv6.port, DEFAULT_REMOTE_PAIRING_PORT);
        assert_eq!(ipv6.normalized(), "[fd7a:115c:a1e0::1]:49152");

        let ipv6_port = parse_remote_ios_host("[fd7a:115c:a1e0::1]:49200").unwrap();
        assert_eq!(ipv6_port.host, "fd7a:115c:a1e0::1");
        assert_eq!(ipv6_port.port, 49200);
        assert_eq!(ipv6_port.display_for_cli(), "[fd7a:115c:a1e0::1]:49200");

        let ts = parse_remote_ios_host("iPhone-Air.Tail1234.ts.net").unwrap();
        assert_eq!(ts.host, "iphone-air.tail1234.ts.net");
        assert_eq!(ts.port, DEFAULT_REMOTE_PAIRING_PORT);

        let local = parse_remote_ios_host("127.0.0.1:49152").unwrap();
        assert_eq!(local.host, "127.0.0.1");
        assert_eq!(local.port, 49152);
    }

    #[test]
    fn parse_remote_ios_host_rejects_schemes_paths_whitespace_and_bad_ports() {
        for bad in [
            "",
            "   ",
            "http://100.64.0.1",
            "tcp://100.64.0.1:49152",
            "100.64.0.1/path",
            "100.64.0.1?a=1",
            "user@100.64.0.1",
            "100.64.0.1:0",
            "100.64.0.1:99999",
            "100.64.0.1:abc",
            "100.64.0.1:",
            "100.64.0.1 49152",
            "100.64.0.1\n",
            "0.0.0.0",
            "::",
            "[::]:49152",
            "[fd7a::1",
            "fd7a::1]",
            "[]",
            "bad..host",
            "-bad.host",
            "bad-.host",
        ] {
            let err = parse_remote_ios_host(bad).unwrap_err();
            assert_eq!(err.code, "bad_request", "expected bad_request for {bad:?}");
        }
    }

    #[test]
    fn validate_remote_pin_checks_six_digits_without_echoing_secret() {
        assert_eq!(validate_remote_pin(" 123456 ").unwrap(), "123456");
        for bad in ["", "12345", "1234567", "12345a", "abcdef"] {
            let err = validate_remote_pin(bad).unwrap_err();
            assert_eq!(err.code, "bad_request");
            assert!(
                !err.message.contains(bad) || bad.is_empty(),
                "error message must not echo PIN input"
            );
        }
    }

    #[test]
    fn remote_pairing_store_perms_atomic_write_symlink_and_secret_safety() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("remote-pairings");
        let store = RemotePairingStore::new(&dir);

        let host_a = store.host_name().unwrap();
        assert!(host_a.starts_with("phone-cli-"));
        assert_eq!(store.host_name().unwrap(), host_a);

        // Fresh store has its own unique host_name so two machines never collide.
        let store_b = RemotePairingStore::new(tmp.path().join("remote-pairings-b"));
        let host_b = store_b.host_name().unwrap();
        assert_ne!(host_a, host_b);

        let mut pf = RpPairingFile::generate(&host_a);
        pf.alt_irk = Some(vec![0x5Au8; 16]);
        let secret_priv_hex = format!("{:02x?}", pf.private_key_bytes());
        let rp_bytes = serialize_rp_pairing_file_quiet(&pf);

        let record = RemotePairingRecord {
            udid: "00008140-001A2B3C4D5E6F00".to_string(),
            host: Some("100.92.14.8".to_string()),
            port: DEFAULT_REMOTE_PAIRING_PORT,
            name: Some("iPhone Air".to_string()),
            model: Some("iPhone18,4".to_string()),
            paired_at_unix: 1_700_000_000,
        };
        store.save_record(&record, &rp_bytes).unwrap();

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let dir_mode = std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777;
            assert_eq!(dir_mode, 0o700);
            let cred_mode = std::fs::metadata(dir.join("00008140-001A2B3C4D5E6F00.rppairing"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(cred_mode, 0o600);
            let idx_mode = std::fs::metadata(dir.join(INDEX_FILE))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(idx_mode, 0o600);
        }

        // Index JSON and Debug/Serialize output must never contain private key material.
        let idx_raw = std::fs::read_to_string(dir.join(INDEX_FILE)).unwrap();
        assert!(!idx_raw.contains("private_key"));
        assert!(!idx_raw.contains("alt_irk"));
        let debug_str = format!("{record:?}");
        assert!(!debug_str.contains(&secret_priv_hex));

        // SecretPairingFile Debug is redacted.
        let loaded = store.load_pairing_file(&record.udid).unwrap();
        let secret_debug = format!("{loaded:?}");
        assert_eq!(secret_debug, "SecretPairingFile(<redacted>)");
        assert!(!secret_debug.contains(&secret_priv_hex));

        let listed = store.list().unwrap();
        assert_eq!(listed, vec![record.clone()]);

        let ep = parse_remote_ios_host("100.92.14.8").unwrap();
        let resolved = store.resolve_for_endpoint(&ep, None).unwrap();
        assert_eq!(resolved, record);

        // Unpaired host must fail with `unpaired` and never auto-pair.
        let other_ep = parse_remote_ios_host("100.92.14.9").unwrap();
        let err = remote_net_opener(other_ep, None, store.clone())
            .err()
            .expect("unpaired host must fail");
        assert_eq!(err.code, "unpaired");
        assert!(err.message.contains("pair-remote"));

        // Relative paths and traversal UDIDs are rejected.
        let rel = RemotePairingStore::new("relative/dir");
        assert!(rel.list().is_err());
        let bad_rec = RemotePairingRecord {
            udid: "../escape".to_string(),
            ..record.clone()
        };
        assert!(store.save_record(&bad_rec, &rp_bytes).is_err());

        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let outside = tmp.path().join("outside.rppairing");
            std::fs::write(&outside, &rp_bytes).unwrap();
            symlink(&outside, dir.join("SYMLINK-UDID.rppairing")).unwrap();
            let sym_rec = RemotePairingRecord {
                udid: "SYMLINK-UDID".to_string(),
                ..record.clone()
            };
            assert!(store.save_record(&sym_rec, &rp_bytes).is_err());
            assert!(store.load_pairing_file("SYMLINK-UDID").is_err());

            let link_dir = tmp.path().join("link-store");
            symlink(&dir, &link_dir).unwrap();
            let link_store = RemotePairingStore::new(&link_dir);
            assert!(link_store.list().is_err());
        }

        // Remove by host cleans up both credential file and index entry.
        let removed = store.remove("100.92.14.8").unwrap();
        assert_eq!(removed.udid, record.udid);
        assert!(store.list().unwrap().is_empty());
        assert!(!dir.join("00008140-001A2B3C4D5E6F00.rppairing").exists());
    }

    #[tokio::test]
    async fn remote_net_opener_reports_pairing_rejected_without_autopairing() {
        // Loopback mock server speaking RPPairing handshake + verifyManualPairing ErrorResponse.
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();

            async fn read_frame(sock: &mut TcpStream) -> serde_json::Value {
                let mut magic = [0u8; 9];
                sock.read_exact(&mut magic).await.unwrap();
                assert_eq!(&magic, b"RPPairing");
                let mut len = [0u8; 2];
                sock.read_exact(&mut len).await.unwrap();
                let mut body = vec![0u8; u16::from_be_bytes(len) as usize];
                sock.read_exact(&mut body).await.unwrap();
                serde_json::from_slice(&body).unwrap()
            }

            async fn write_frame(sock: &mut TcpStream, val: serde_json::Value) {
                let body = serde_json::to_vec(&val).unwrap();
                sock.write_all(b"RPPairing").await.unwrap();
                sock.write_all(&(body.len() as u16).to_be_bytes())
                    .await
                    .unwrap();
                sock.write_all(&body).await.unwrap();
                sock.flush().await.unwrap();
            }

            // 1. Handshake
            let hs = read_frame(&mut sock).await;
            assert!(hs["message"]["plain"]["_0"]["request"]["_0"]["handshake"].is_object());
            write_frame(
                &mut sock,
                serde_json::json!({
                    "message": {
                        "plain": {
                            "_0": {
                                "response": {
                                    "_1": {
                                        "handshake": {
                                            "_0": { "wireProtocolVersion": 19 }
                                        }
                                    }
                                }
                            }
                        }
                    },
                    "originatedBy": "device",
                    "sequenceNumber": 0
                }),
            )
            .await;

            // 2. verifyManualPairing M1 -> respond with TLV8 ErrorResponse (type=0x07, len=1, val=0x02)
            let verify = read_frame(&mut sock).await;
            assert_eq!(
                verify["message"]["plain"]["_0"]["event"]["_0"]["pairingData"]["_0"]["kind"],
                "verifyManualPairing"
            );
            // State=0x02 (0x06, 0x01, 0x02), ErrorResponse=0x02 (0x07, 0x01, 0x02) -> base64 "BgECBwEC"
            write_frame(
                &mut sock,
                serde_json::json!({
                    "message": {
                        "plain": {
                            "_0": {
                                "event": {
                                    "_0": {
                                        "pairingData": {
                                            "_0": {
                                                "data": "BgECBwEC",
                                                "kind": "verifyManualPairing",
                                                "startNewSession": false
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    },
                    "originatedBy": "device",
                    "sequenceNumber": 1
                }),
            )
            .await;

            // 3. Client sends pairVerifyFailed and MUST close without sending setupManualPairing.
            let failed = read_frame(&mut sock).await;
            assert!(
                failed["message"]["plain"]["_0"]["event"]["_0"]["pairVerifyFailed"].is_object()
            );
            let mut extra = [0u8; 16];
            let n = sock.read(&mut extra).await.unwrap_or(0);
            assert_eq!(n, 0, "client must never auto-pair after pair-verify fails");
        });

        let tmp = tempfile::tempdir().unwrap();
        let store = RemotePairingStore::new(tmp.path().join("rp"));
        let host_name = store.host_name().unwrap();
        let pf = RpPairingFile::generate(&host_name);
        let rp_bytes = serialize_rp_pairing_file_quiet(&pf);
        let record = RemotePairingRecord {
            udid: "00008140-0011223344556677".to_string(),
            host: Some("127.0.0.1".to_string()),
            port: addr.port(),
            name: Some("Loopback iPhone".to_string()),
            model: Some("iPhone18,4".to_string()),
            paired_at_unix: 1_700_000_000,
        };
        store.save_record(&record, &rp_bytes).unwrap();

        let ep = parse_remote_ios_host(&format!("127.0.0.1:{}", addr.port())).unwrap();
        let opener = remote_net_opener(ep, None, store).unwrap();
        let err = opener().await.err().expect("verify rejection must fail");
        assert_eq!(err.code, "pairing_rejected");
        assert!(err.message.contains("pair-remote"));
        server.await.unwrap();
    }

    #[tokio::test]
    async fn remote_net_opener_maps_closed_port_to_refused() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);

        let tmp = tempfile::tempdir().unwrap();
        let store = RemotePairingStore::new(tmp.path().join("rp-refused"));
        let host_name = store.host_name().unwrap();
        let pf = RpPairingFile::generate(&host_name);
        let rp_bytes = serialize_rp_pairing_file_quiet(&pf);
        let record = RemotePairingRecord {
            udid: "00008140-00AABBCCDDEEFF00".to_string(),
            host: Some("127.0.0.1".to_string()),
            port,
            name: None,
            model: None,
            paired_at_unix: 1_700_000_000,
        };
        store.save_record(&record, &rp_bytes).unwrap();

        let ep = parse_remote_ios_host(&format!("127.0.0.1:{port}")).unwrap();
        let opener = remote_net_opener(ep, None, store).unwrap();
        let err = opener().await.err().expect("closed port must fail");
        assert_eq!(err.code, "refused");
    }

    #[test]
    fn parse_rp_pairing_file_quiet_emits_zero_tracing_events() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tracing::Subscriber;

        struct CountingSubscriber(Arc<AtomicUsize>);
        impl Subscriber for CountingSubscriber {
            fn enabled(&self, _: &tracing::Metadata<'_>) -> bool {
                true
            }
            fn new_span(&self, _: &tracing::span::Attributes<'_>) -> tracing::span::Id {
                tracing::span::Id::from_u64(1)
            }
            fn record(&self, _: &tracing::span::Id, _: &tracing::span::Record<'_>) {}
            fn record_follows_from(&self, _: &tracing::span::Id, _: &tracing::span::Id) {}
            fn event(&self, _: &tracing::Event<'_>) {
                self.0.fetch_add(1, Ordering::SeqCst);
            }
            fn enter(&self, _: &tracing::span::Id) {}
            fn exit(&self, _: &tracing::span::Id) {}
        }

        let pf = RpPairingFile::generate("phone-cli-test");
        let bytes = serialize_rp_pairing_file_quiet(&pf);
        let events = Arc::new(AtomicUsize::new(0));
        let sub = CountingSubscriber(Arc::clone(&events));
        tracing::subscriber::with_default(sub, || {
            let parsed = parse_rp_pairing_file_quiet(&bytes).unwrap();
            assert_eq!(format!("{parsed:?}"), "SecretPairingFile(<redacted>)");
        });
        assert_eq!(
            events.load(Ordering::SeqCst),
            0,
            "quiet parsing must emit zero tracing events"
        );
    }
}
