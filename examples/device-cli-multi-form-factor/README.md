# Multi-form-factor device CLI starter kit

Zero-account, zero-dependency starter kit for driving phones, tablets, Apple TV (tvOS), Apple Watch (watchOS), Android TV, Fire TV, Wear OS, simulators, emulators, and local `vphone-cli` 3.x virtual Apple devices.

No `npm install` is required. Clone or fork this folder and run the verification script directly with Node 18 or later.

## Copy this prompt into Claude Code, Cursor, Codex, Gemini CLI, or Pi

```text
Run `node scripts/verify-multi-device.mjs` in this repo to confirm `device-cli@0.1.0`, `tvos-cli@0.1.0`, `watchos-cli@0.1.0`, `wear-cli@0.1.0`, `blood-phone@0.2.0`, and `phone-cli@0.6.0` App Map validation all pass locally with no hardware, account, or model key. Then install the 4-file agent skill bundle with `npx -y phone-cli@0.6.0 skill install`, run `npx -y device-cli@0.1.0 devices` and `npx -y phone-cli@0.6.0 doctor`, and help me pick the right CLI for my device (iPhone, iPad, Android phone or tablet, Apple TV, Apple Watch, Android TV, Fire TV, Wear OS, simulator, emulator, or local `vphone-cli` 3.x VM).
```

## 15-second zero-hardware verification

Run this command with no hardware attached, no Lusor account, and no model API key:

```bash
node scripts/verify-multi-device.mjs
```

You can also run `npm run verify`. The script runs seven live checks against npm:

1. `npx -y device-cli@0.1.0 --version`
2. `npx -y tvos-cli@0.1.0 --version`
3. `npx -y watchos-cli@0.1.0 --version`
4. `npx -y wear-cli@0.1.0 --version`
5. `npx -y blood-phone@0.2.0 --version`
6. `npx -y phone-cli@0.6.0 map validate --strict sample-app-map.json`
7. `npx -y phone-cli@0.6.0 map show sample-app-map.json --format mermaid`

## Multi-form-factor package matrix

All local packages run directly on your machine over USB, Wi-Fi, Tailscale, isolated tunnels (`--wda-url`), emulators, simulators, or local `vphone-cli` 3.x sockets (`--vphone-sock`) with no account and no model API key. Pass `--cloud` on `phone-cli` or `device-cli` with `LUSOR_API_KEY` when you want hosted Lusor Cloud phones.

| Package | Version | Target devices and defaults | Key commands and highlights |
| --- | --- | --- | --- |
| `device-cli` | `0.1.0` | All Apple and Android form factors (no forced platform filter) | Unified wrapper over `phone-cli` (also installs the `device` alias); supports phones, tablets, TVs, watches, simulators, emulators, `vphone-cli` 3.x VMs, and `--cloud`. |
| `tvos-cli` | `0.1.0` | Apple TV (tvOS) devices, simulators, and local virtual guests (`--platform ios` default) | Remote navigation examples: `press dpad_right`, `press dpad_center`, `press menu`, `press play_pause`, plus `snapshot -i` and `screenshot`. |
| `watchos-cli` | `0.1.0` | Apple Watch (watchOS) devices, simulators, and local virtual guests (`--platform ios` default) | Watch control examples: `tap e2 --seq 1`, `swipe up`, `press crown`, `press home`, plus `snapshot -i` and `screenshot`. |
| `wear-cli` | `0.1.0` | Wear OS watches and emulators (`--platform android` default) | Works over Wi-Fi (`adb connect` and Wireless Debugging), USB `adb`, and emulators; supports `press stem_primary` and `press crown`. |
| `blood-phone` | `0.2.0` | Local Android (`adb`), zero-Xcode iOS 27+ (companion `phone` helper), and loopback WDA | 1.53 MiB stripped pure-Blood binary on Linux x86_64 (downloads the ~8 MiB `phone-cli` helper for iOS 27+; `v0.1.0` benchmark measured 1.45 MiB and 1.17 ms median cold start), 0 external Blood packages, Markdown `read`, and 11-tool stdio MCP. |
| `pi-phone-cli` | `0.2.0` | Native Pi extension wrapping `phone-cli` across all form factors | Install via `pi install npm:pi-phone-cli`; registers 18 flat `phone_*` tools, `/phone` command, and bundled `SKILL.md` with zero runtime dependencies. |
| `pi-blood-phone` | `0.1.0` | Native Pi extension wrapping `blood-phone` | Install via `pi install npm:pi-blood-phone`; registers 11 flat `blood_phone_*` tools and `/blood-phone` with zero tool-name collisions alongside `pi-phone-cli`. |

Prebuilt `phone-cli@0.6.0` and wrapper binaries cover macOS arm64, macOS x64, and Linux x64. Windows and Linux arm64 build from source with Rust.

## Example commands by form factor

```bash
# Discover every connected phone, tablet, TV, watch, simulator, emulator, or local vphone VM
npx -y device-cli@0.1.0 devices

# Apple TV (tvOS) remote navigation
npx -y tvos-cli@0.1.0 snapshot -i
npx -y tvos-cli@0.1.0 press dpad_center

# Apple Watch (watchOS) digital crown and tap
npx -y watchos-cli@0.1.0 snapshot -i
npx -y watchos-cli@0.1.0 press crown

# Wear OS over Wi-Fi adb, USB adb, or Android Emulator
npx -y wear-cli@0.1.0 doctor android
npx -y wear-cli@0.1.0 press stem_primary

# Pure-Blood single-binary local control and Markdown screen read
npx -y blood-phone@0.2.0 doctor
npx -y blood-phone@0.2.0 read -i
```

## Validate and visualize App Maps

This starter ships a sanitized synthetic `app-map.json` (`sample-app-map.json`) following the `app-map.json` v1 schema with deterministic SHA-256 screen keys and zero personal data.

Validate it strictly, render a Mermaid diagram, or compute a shortest semantic route locally:

```bash
# Strict schema and PII validation
npx -y phone-cli@0.6.0 map validate --strict sample-app-map.json

# Render the screen graph as Mermaid
npx -y phone-cli@0.6.0 map show sample-app-map.json --format mermaid

# Compute the shortest semantic route to a screen
npx -y phone-cli@0.6.0 map route sample-app-map.json --to "Now Playing" --app com.example.mediaremote
```

Or run `npm run verify:map` to validate and print the Mermaid graph in one step.

Browse interactive visual App Maps, verified `SKILL.md` guides, and copyable `phone-cli` commands at [browseapps.sh](https://browseapps.sh). Submit sanitized community App Maps (`app_maps/<slug>/app-map.json`) validated with `phone map validate <path> --strict` to [github.com/lusor-ai/phone-cli](https://github.com/lusor-ai/phone-cli).

## License

MIT. See [LICENSE](LICENSE).
