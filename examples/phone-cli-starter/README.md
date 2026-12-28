# phone-cli starter kit

Zero-account, zero-dependency starter kit for driving real iPhones, Android phones, emulators, simulators, local `vphone-cli` 3.x virtual Apple devices, and optional Lusor Cloud Phones with `phone-cli@0.6.0`.

No `npm install` is required. Clone or fork this folder and run the verification script directly with Node 18 or later.

## Copy this prompt into Claude Code, Cursor, Codex, Gemini CLI, or Pi

```text
Run `node scripts/verify-no-phone.mjs` in this repo to confirm `phone-cli@0.6.0` works locally with no phone, account, or model key. Then install the 4-file agent skill bundle with `npx -y phone-cli@0.6.0 skill install` (auto-detects installed agent directories, or pass `--agent <claude|codex|cursor|gemini|openclaw|hermes|pi> --scope project`), run `npx -y phone-cli@0.6.0 doctor`, and walk me through connecting my iPhone (built-in zero-Xcode iOS 27+ over USB, Wi-Fi, or Tailscale; `phone wda` on macOS for pre-iOS 27 and Xcode Simulators; local `vphone-cli` 3.x VMs; or `--wda-url`) or Android phone (Wi-Fi `adb connect`, USB, or emulator). Once connected, read the screen with `snapshot -i --json` and use `tap <ref> --seq <seq>` with fresh snapshot reselection on `stale_ref`.
```

## 15-second zero-hardware verification

Run this command with no phone, no Lusor account, and no model API key:

```bash
node scripts/verify-no-phone.mjs
```

You can also run `npm run verify`. The script runs three checks against `npx -y phone-cli@0.6.0`:

1. `skill show` prints the built-in `phone` skill markdown.
2. `mcp` completes the JSON-RPC 2.0 `initialize`, `notifications/initialized`, and `tools/list` handshake over stdio and asserts all 15 listed tools are present (`phone_devices`, `phone_doctor`, `phone_snapshot`, `phone_read`, `phone_tap`, `phone_type`, `phone_swipe`, `phone_scroll`, `phone_press`, `phone_open`, `phone_screenshot`, `phone_browser`, `phone_map_show`, `phone_map_route`, `phone_map_validate`).
3. `doctor --json` returns valid readiness JSON even when no phone is connected.

Prebuilt `phone-cli@0.6.0` binaries cover macOS arm64, macOS x64, and Linux x64. Windows and Linux arm64 build from source with Rust. Set `PHONE_CLI_CMD="phone"` if you already installed `phone-cli` globally.

## Global install versus npx

Install globally when you want the short `phone` command on your `PATH`:

```bash
npm install -g phone-cli@0.6.0
phone devices
```

Without a global install, `phone` is not on your `PATH`. Prefix each command with `npx -y phone-cli@0.6.0`:

```bash
npx -y phone-cli@0.6.0 devices
```

## Install the 4-file agent skill bundle

Running `phone skill install` with no `--agent` or `--dir` flag auto-detects installed agent directories (`.claude`, `.codex`, `.cursor`, `.gemini`, `.openclaw`, `.hermes`, `.pi/agent` or `.pi`, and `.agents`) and installs all 4 bundled files (`SKILL.md`, `onboarding.md`, `install.md`, and `setup-prompt.md`) into every detected directory. If none exist yet, it falls back to `.agents/skills/phone/`.

```bash
phone skill install
phone skill install --agent claude --scope user
phone skill install --agent codex --scope user
phone skill install --agent cursor --scope user
phone skill install --agent gemini --scope user
phone skill install --agent openclaw --scope user
phone skill install --agent hermes --scope user
phone skill install --agent pi --scope user
phone skill install --dir ./custom-skills-dir
```

Pass `--scope project` to install inside the current repository instead of your home directory. Without a global install, replace `phone` with `npx -y phone-cli@0.6.0`.

## Local MCP server setup

Add `phone mcp` to any stdio MCP client for 16 MCP tool names (15 tools listed in `tools/list` plus the backwards-compatible `phone_cdp` alias for `phone_browser`) with no account:

```json
{
  "mcpServers": {
    "phone": {
      "command": "npx",
      "args": ["-y", "phone-cli@0.6.0", "mcp"]
    }
  }
}
```

Local stdio MCP (`npx -y phone-cli@0.6.0 mcp`) runs on your machine and stays separate from hosted remote MCP at `https://mcp.lusor.ai/mcp`.

## Connected-phone workflow

Connect any supported local device with no Lusor account and no model API key:

- **iPhone (iOS 27+).** Connects over USB, Wi-Fi, or Tailscale with zero Xcode and zero WebDriverAgent.
- **Pre-iOS 27 iPhone and Xcode Simulator.** On macOS with Xcode, run `phone wda setup` and `phone wda start` (or `phone wda start --simulator`, `status`, `stop`) for automatic WebDriverAgent build, signing, launch, and pure-Rust in-process `usbmuxd` forwarding with no `iproxy` dependency, or pass `--wda-url <url>` to an isolated tunnel.
- **Local `vphone-cli` 3.x virtual Apple device.** Auto-discovered on Apple Silicon Macs from `~/.vphone/machines/*/vphone.sock` with Full SIP enabled and zero Xcode, or targeted with `--vphone-sock <path>` or loopback `--vphone-url http://127.0.0.1:<port>`.
- **Android phones, tablets, TVs, and Wear OS.** Connects over Wi-Fi (`adb connect` or Wireless Debugging), USB `adb`, or an Android Emulator.

Read interactive elements, capture a combined snapshot and PNG, act with a `--seq` guard, open browser Live View, or validate an App Map:

```bash
phone devices
phone snapshot -i
phone snapshot -i --screenshot ./screen.png
phone tap e0 --seq 1
phone scroll down --amount 0.6
phone live --open
phone map validate ./app-map.json --strict
```

`phone snapshot --screenshot` (and `phone read --screenshot`) returns the UI tree and captures a PNG in one call. `phone live` serves a local `127.0.0.1` Live View with browser-only tap rings, directional swipe trails, a top action banner, and a one-click `Stop` button while keeping device screenshots clean.

Always read refs from your own `phone snapshot -i` output before tapping. After any action or screen transition, take a fresh snapshot so `seq` and `e0..eN` match the current screen.

## Safe tap with stale_ref recovery

Run the included recovery example on a connected phone:

```bash
# Read devices and snapshot without tapping
node scripts/safe-tap-with-recovery.mjs --dry-run

# Tap a specific visible control by label
node scripts/safe-tap-with-recovery.mjs --target-text "Settings"
```

When the screen changes between `snapshot -i --json` and `tap <ref> --seq <seq> --json`, `phone-cli` refuses the tap with `code: "stale_ref"` and returns a fresh screen. `scripts/safe-tap-with-recovery.mjs` reads that fresh screen, requires an exact unambiguous match on the original control's identifying fields (`text`, `desc`, `res`, plus structural `role` and `class` when present), and retries only the refused tap instead of acting on an outdated or ambiguous ref.

## Optional Lusor Cloud Phone CI template

Local mode needs no account. When you want unattended or scheduled checks on hosted Lusor Cloud iPhones or Cloud Androids, pass `--cloud` with `LUSOR_API_KEY`:

```bash
LUSOR_API_KEY="lusor_..." node scripts/safe-tap-with-recovery.mjs --cloud --dry-run
```

This starter includes `.github/workflows/phone-smoke.yml`, a manual `workflow_dispatch` template pinned to `phone-cli@0.6.0`. In a forked standalone repository, keep that file at `.github/workflows/phone-smoke.yml` in the repo root, add `LUSOR_API_KEY` under repository secrets, and trigger the workflow with `run_cloud_smoke` enabled.

## Contribute an App Map or App Skill

Submit sanitized `app-map.json` files (`app_maps/<slug>/app-map.json`) validated with `phone map validate <path> --strict` to [github.com/lusor-ai/phone-cli](https://github.com/lusor-ai/phone-cli). Browse interactive App Maps and copyable commands at [browseapps.sh](https://browseapps.sh).

Until the app skills catalog cutover completes, submit new App Skills under `skills-unverified/<app>/SKILL.md` in [github.com/lusor-ai/lusor](https://github.com/lusor-ai/lusor) following [CONTRIBUTING.md](https://github.com/lusor-ai/lusor/blob/main/CONTRIBUTING.md#app-skills).

## License

MIT. See [LICENSE](LICENSE).
