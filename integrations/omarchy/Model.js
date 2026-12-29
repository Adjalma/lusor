// Pure JavaScript helpers shared by Panel.qml and Node unit tests.
var MAX_DEVICES = 32
var MAX_ID_LENGTH = 128
var DEFAULT_API_ORIGIN = "https://api.lusor.ai"
var DASHBOARD_URL = "https://app.lusor.ai/devices"
var CLOUD_CURL_ARGV = [
  "curl",
  "--disable",
  "--silent",
  "--show-error",
  "--max-time",
  "10",
  "--proto",
  "=https,http",
  "--max-redirs",
  "0",
  "--write-out",
  "\n%{http_code}",
  "--config",
  "-"
]

function hasControlChars(text) {
  for (var i = 0; i < text.length; i++) {
    var code = text.charCodeAt(i)
    if (code < 32 || code === 127) return true
  }
  return false
}

function cleanId(value) {
  if (typeof value !== "string") return ""
  var trimmed = value.trim()
  if (!trimmed || trimmed.length > MAX_ID_LENGTH) return ""
  if (trimmed.charAt(0) === "-") return ""
  if (hasControlChars(trimmed)) return ""
  return trimmed
}

function cleanText(value, maxLength) {
  if (typeof value !== "string") return ""
  var limit = maxLength || 96
  var cleaned = value.replace(/[\r\n\t]+/g, " ").trim()
  if (!cleaned) return ""
  if (cleaned.length > limit) return cleaned.slice(0, limit - 1) + "..."
  return cleaned
}

function sanitizeFileSegment(value) {
  var raw = String(value || "phone").replace(/[^A-Za-z0-9._-]+/g, "-")
  raw = raw.replace(/^-+|-+$/g, "")
  if (!raw) return "phone"
  return raw.slice(0, 40)
}

function clampIndex(index, length) {
  if (!length || length <= 0) return 0
  if (index < 0) return 0
  if (index >= length) return length - 1
  return index
}

function moveIndex(index, delta, length) {
  if (!length || length <= 0) return 0
  return clampIndex(index + delta, length)
}

function validateCloudApiUrl(raw) {
  if (typeof raw === "string" && hasControlChars(raw)) {
    return { ok: false, origin: "", error: "Invalid Lusor Cloud API URL" }
  }
  var trimmed = typeof raw === "string" ? raw.trim() : ""
  if (!trimmed) {
    return { ok: true, origin: DEFAULT_API_ORIGIN, error: "" }
  }
  if (/\s/.test(trimmed) || /["'\\]/.test(trimmed)) {
    return { ok: false, origin: "", error: "Invalid Lusor Cloud API URL" }
  }
  var match = /^(https?):\/\/(\[[0-9a-fA-F:]+\]|[^\/:?#]+)(?::(\d+))?(\/[^?#]*)?$/i.exec(trimmed)
  if (!match) {
    return { ok: false, origin: "", error: "API URL must be an https:// origin" }
  }
  var scheme = match[1].toLowerCase()
  var host = match[2].toLowerCase()
  var port = match[3] ? ":" + match[3] : ""
  var isLoopback = host === "127.0.0.1" || host === "localhost" || host === "[::1]"
  if (scheme !== "https" && !isLoopback) {
    return {
      ok: false,
      origin: "",
      error: "Refusing plaintext HTTP for non-loopback Lusor Cloud API URL"
    }
  }
  var pathPart = (match[4] || "").replace(/\/+$/, "")
  return {
    ok: true,
    origin: scheme + "://" + host + port + pathPart,
    error: ""
  }
}

function buildCloudCurlArgv() {
  return CLOUD_CURL_ARGV.slice()
}

function buildCloudCurlConfig(origin, apiKey) {
  var urlCheck = validateCloudApiUrl(origin)
  if (!urlCheck.ok) {
    return { ok: false, config: "", error: urlCheck.error }
  }
  if (typeof apiKey !== "string") {
    return { ok: false, config: "", error: "Missing LUSOR_API_KEY" }
  }
  if (hasControlChars(apiKey) || /["'\\]/.test(apiKey)) {
    return { ok: false, config: "", error: "Invalid LUSOR_API_KEY" }
  }
  var key = apiKey.trim()
  if (!key) {
    return { ok: false, config: "", error: "Missing LUSOR_API_KEY" }
  }
  if (/\s/.test(key)) {
    return { ok: false, config: "", error: "Invalid LUSOR_API_KEY" }
  }
  var lines = [
    'url = "' + urlCheck.origin + '/v1/devices"',
    'header = "Authorization: Bearer ' + key + '"',
    'header = "Accept: application/json"'
  ]
  return {
    ok: true,
    config: lines.join("\n") + "\n",
    error: ""
  }
}

function parseCurlHttpOutput(raw) {
  var text = String(raw || "")
  var lastNewline = text.lastIndexOf("\n")
  if (lastNewline === -1) {
    return { ok: false, status: 0, body: "", error: "Lusor Cloud unreachable" }
  }
  var codeStr = text.slice(lastNewline + 1).trim()
  if (!/^\d{3}$/.test(codeStr)) {
    return { ok: false, status: 0, body: "", error: "Lusor Cloud unreachable" }
  }
  var status = parseInt(codeStr, 10)
  var body = text.slice(0, lastNewline)
  if (status >= 300 && status < 400) {
    return { ok: false, status: status, body: body, error: "Lusor Cloud redirect refused" }
  }
  if (status === 401 || status === 403) {
    return { ok: false, status: status, body: body, error: "Lusor Cloud rejected LUSOR_API_KEY" }
  }
  if (status >= 200 && status < 300) {
    return { ok: true, status: status, body: body, error: "" }
  }
  return { ok: false, status: status, body: body, error: "Lusor Cloud unreachable" }
}

function formatPlatformOs(platform, deviceOs, iosVersion, androidVersion) {
  var osKey = String(deviceOs || platform || "").toLowerCase()
  if (osKey === "ios" || osKey === "iphone") {
    return iosVersion ? "iOS " + cleanText(iosVersion, 24) : "iOS"
  }
  if (osKey === "ipados") return iosVersion ? "iPadOS " + cleanText(iosVersion, 24) : "iPadOS"
  if (osKey === "tvos") return "tvOS"
  if (osKey === "watchos") return "watchOS"
  if (osKey === "visionos") return "visionOS"
  if (osKey === "android-tv") return "Android TV"
  if (osKey === "fire-tv") return "Fire TV"
  if (osKey === "wear-os") return "Wear OS"
  if (osKey === "macos") return "macOS"
  if (osKey === "android") {
    return androidVersion ? "Android " + cleanText(androidVersion, 24) : "Android"
  }
  return cleanText(osKey, 24) || "Device"
}

function formatTransport(transport, driver) {
  var t = String(transport || "").toLowerCase()
  if (t === "wifi") return "Wi-Fi"
  if (t === "usb") return driver === "adb" ? "USB adb" : "USB"
  if (t === "emulator") return "Emulator"
  if (t === "simulator") return "Simulator"
  if (t === "tailscale") return "Tailscale"
  if (t === "tunnel") return "Tunnel"
  if (t === "wda") return "WDA"
  if (t === "cloud") return "Managed Cloud"
  if (driver === "adb") return "adb"
  if (driver === "wda") return "WDA"
  if (driver === "cloud") return "Managed Cloud"
  return cleanText(t, 24)
}

function platformIcon(platform) {
  var p = String(platform || "").toLowerCase()
  if (p === "ios" || p === "iphone" || p === "macos") return "󰀵"
  if (p === "android") return "󰀲"
  return "󰄜"
}

function deviceStatusLabel(device) {
  if (!device) return "Unknown"
  if (device.source === "cloud") {
    if (device.paused) return "Paused"
    return device.ready ? "Online" : "Offline"
  }
  var state = String(device.state || "").toLowerCase()
  if (device.ready || state === "ready" || state === "device") return "Ready"
  if (state === "unauthorized") return "Unauthorized"
  if (state === "no permissions") return "No permissions"
  if (state === "offline") return "Offline"
  if (state === "unpaired") return "Unpaired"
  return cleanText(device.state, 24) || "Unavailable"
}

function deviceSubtitle(device) {
  if (!device) return ""
  var parts = []
  if (device.osLabel) parts.push(device.osLabel)
  if (device.transportLabel) parts.push(device.transportLabel)
  if (parts.length === 0 && device.id) parts.push(device.id)
  return parts.join(" · ")
}

function adbRecoveryHint(state) {
  if (state === "unauthorized") {
    return "Accept the debugging prompt on the phone"
  }
  if (state === "no permissions") {
    return "Add Android udev rules and plugdev group access"
  }
  if (state === "offline") {
    return "Reconnect over Wi-Fi or USB, or restart the emulator"
  }
  return "Check adb device status and reconnect"
}

function inferAdbTransport(serial) {
  if (/^emulator-\d+$/i.test(serial)) return "emulator"
  if (/:\d+$/.test(serial) || /_adb-tls-connect\._tcp/i.test(serial)) return "wifi"
  return "usb"
}

function parseAdbDevices(stdout) {
  var lines = String(stdout || "").split(/\r?\n/)
  var list = []
  var seen = {}
  for (var i = 0; i < lines.length && list.length < MAX_DEVICES; i++) {
    var trimmed = lines[i].trim()
    if (!trimmed || trimmed.indexOf("List of devices") === 0 || trimmed.charAt(0) === "*") {
      continue
    }
    var words = trimmed.split(/\s+/)
    if (words.length < 2) continue
    var serial = cleanId(words[0])
    if (!serial || seen[serial]) continue
    var twoWord = words[1] === "no" && words[2] === "permissions"
    var state = twoWord ? "no permissions" : words[1]
    var rest = twoWord ? words.slice(3) : words.slice(2)
    var model = ""
    var deviceCode = ""
    for (var j = 0; j < rest.length; j++) {
      if (rest[j].indexOf("model:") === 0) model = rest[j].slice(6).replace(/_/g, " ")
      else if (rest[j].indexOf("device:") === 0) deviceCode = rest[j].slice(7)
    }
    var ready = state === "device"
    var transport = inferAdbTransport(serial)
    var label = cleanText(model || deviceCode || serial, 48)
    seen[serial] = true
    list.push({
      id: serial,
      label: label,
      platform: "android",
      osLabel: "Android",
      transport: transport,
      transportLabel: formatTransport(transport, "adb"),
      state: state,
      ready: ready,
      paused: false,
      source: "local",
      driver: "adb",
      recoveryHint: ready ? "" : adbRecoveryHint(state),
      canScreenshot: false,
      canKey: ready,
      dashboardUrl: ""
    })
  }
  return list
}

function parsePhoneCliDevices(raw) {
  var text = String(raw || "").trim()
  if (!text) return { ok: false, devices: [] }
  var parsed
  try {
    parsed = JSON.parse(text)
  } catch (e) {
    return { ok: false, devices: [] }
  }
  if (parsed && parsed.ok === false) {
    return { ok: false, devices: [] }
  }
  var items = Array.isArray(parsed)
    ? parsed
    : (parsed && Array.isArray(parsed.devices) ? parsed.devices : null)
  if (!items) return { ok: false, devices: [] }

  var list = []
  var seen = {}
  for (var i = 0; i < items.length && list.length < MAX_DEVICES; i++) {
    var item = items[i]
    if (!item || typeof item !== "object") continue
    var id = cleanId(String(item.id || ""))
    if (!id || seen[id]) continue
    seen[id] = true
    var platform = String(item.platform || "android").toLowerCase()
    var driver = cleanText(String(item.driver || "phone"), 24) || "phone"
    var state = cleanText(String(item.state || ""), 32) || (item.ready ? "ready" : "unavailable")
    var ready = Boolean(item.ready || state === "ready" || state === "device")
    var label = cleanText(item.alias || item.name || item.model || id, 48)
    var transport = cleanText(String(item.transport || ""), 24)
    list.push({
      id: id,
      label: label,
      platform: platform,
      osLabel: formatPlatformOs(platform, item.deviceOs, item.iosVersion, item.androidVersion),
      transport: transport,
      transportLabel: formatTransport(transport, driver),
      state: state,
      ready: ready,
      paused: false,
      source: "local",
      driver: "phone-cli",
      recoveryHint: ready ? "" : cleanText(String(item.recoveryHint || ""), 120),
      canScreenshot: ready && platform !== "macos",
      canKey: ready && platform !== "macos",
      dashboardUrl: ""
    })
  }
  return { ok: true, devices: list }
}

function parseCloudDevices(raw) {
  var text = String(raw || "").trim()
  if (!text) return { ok: false, devices: [] }
  var parsed
  try {
    parsed = JSON.parse(text)
  } catch (e) {
    return { ok: false, devices: [] }
  }
  var items = Array.isArray(parsed)
    ? parsed
    : (parsed && Array.isArray(parsed.devices)
      ? parsed.devices
      : (parsed && Array.isArray(parsed.data) ? parsed.data : null))
  if (!items) return { ok: false, devices: [] }

  var list = []
  var seen = {}
  for (var i = 0; i < items.length && list.length < MAX_DEVICES; i++) {
    var item = items[i]
    if (!item || typeof item !== "object") continue
    var tier = String(item.tier || "").trim().toLowerCase()
    if (tier === "byod") continue
    var id = cleanId(String(item.id || ""))
    if (!id || seen[id]) continue
    seen[id] = true
    var platform = String(item.platform || "android").toLowerCase()
    var paused = Boolean(item.paused)
    var connected = Boolean(item.connected)
    var ready = connected && !paused
    var label = cleanText(item.name || ("Cloud " + id.slice(0, 8)), 48)
    list.push({
      id: id,
      label: label,
      platform: platform,
      osLabel: formatPlatformOs(platform, item.deviceOs, item.iosVersion, item.androidVersion),
      transport: "cloud",
      transportLabel: !tier || tier === "cloud" || tier === "cloud_managed"
        ? "Lusor Cloud"
        : "Cloud (" + cleanText(String(item.tier), 20) + ")",
      state: paused ? "paused" : (connected ? "online" : "offline"),
      ready: ready,
      paused: paused,
      source: "cloud",
      driver: "cloud",
      recoveryHint: paused ? "Resume this phone in the Lusor dashboard" : "",
      canScreenshot: false,
      canKey: false,
      dashboardUrl: DASHBOARD_URL + "/" + encodeURIComponent(id)
    })
  }
  return { ok: true, devices: list }
}

function mergeDevices(localDevices, cloudDevices) {
  var local = Array.isArray(localDevices) ? localDevices : []
  var cloud = Array.isArray(cloudDevices) ? cloudDevices : []
  var all = local.concat(cloud)
  var readyCount = 0
  for (var i = 0; i < all.length; i++) {
    if (all[i] && all[i].ready) readyCount++
  }
  return {
    all: all,
    local: local,
    cloud: cloud,
    readyCount: readyCount,
    totalCount: all.length
  }
}

function barLabel(readyCount, showCount, vertical) {
  var glyph = "󰄜"
  if (vertical || !showCount || readyCount <= 0) return glyph
  return glyph + " " + String(readyCount)
}

function barTooltip(localCount, cloudCount, readyCount, localBackend, cloudState) {
  var total = localCount + cloudCount
  if (total === 0) {
    if (localBackend === "none" && cloudState !== "ok") {
      return "Lusor Phones: install phone-cli or adb, or export LUSOR_API_KEY"
    }
    return "Lusor Phones: 0 connected"
  }
  var parts = [String(readyCount) + " ready"]
  if (localCount > 0) parts.push(String(localCount) + " local")
  if (cloudCount > 0) parts.push(String(cloudCount) + " cloud")
  return "Lusor Phones: " + parts.join(" · ")
}

function buildActionArgv(device, action, screenshotPath) {
  if (!device || !action) return null
  if (action === "open-dashboard") {
    var targetUrl = device.dashboardUrl || DASHBOARD_URL
    if (targetUrl.indexOf("https://") !== 0) return null
    return ["xdg-open", targetUrl]
  }
  var id = cleanId(device.id)
  if (!id) return null
  if (action === "screenshot") {
    if (device.driver !== "phone-cli" || !device.canScreenshot) return null
    var outPath = typeof screenshotPath === "string" ? screenshotPath.trim() : ""
    if (!outPath || outPath.charAt(0) === "-" || hasControlChars(outPath)) return null
    return ["phone", "--device", id, "screenshot", outPath]
  }
  if (action === "home" || action === "back") {
    if (!device.canKey) return null
    if (device.driver === "phone-cli") {
      return ["phone", "--device", id, "press", action]
    }
    if (device.driver === "adb") {
      return ["adb", "-s", id, "shell", "input", "keyevent", action === "home" ? "3" : "4"]
    }
  }
  return null
}

if (typeof module !== "undefined") {
  module.exports = {
    MAX_DEVICES: MAX_DEVICES,
    DEFAULT_API_ORIGIN: DEFAULT_API_ORIGIN,
    DASHBOARD_URL: DASHBOARD_URL,
    CLOUD_CURL_ARGV: CLOUD_CURL_ARGV,
    cleanId: cleanId,
    cleanText: cleanText,
    sanitizeFileSegment: sanitizeFileSegment,
    clampIndex: clampIndex,
    moveIndex: moveIndex,
    validateCloudApiUrl: validateCloudApiUrl,
    buildCloudCurlArgv: buildCloudCurlArgv,
    buildCloudCurlConfig: buildCloudCurlConfig,
    parseCurlHttpOutput: parseCurlHttpOutput,
    formatPlatformOs: formatPlatformOs,
    formatTransport: formatTransport,
    platformIcon: platformIcon,
    deviceStatusLabel: deviceStatusLabel,
    deviceSubtitle: deviceSubtitle,
    parseAdbDevices: parseAdbDevices,
    parsePhoneCliDevices: parsePhoneCliDevices,
    parseCloudDevices: parseCloudDevices,
    mergeDevices: mergeDevices,
    barLabel: barLabel,
    barTooltip: barTooltip,
    buildActionArgv: buildActionArgv
  }
}
