# Lusor Phones for Omarchy

Native Omarchy 4.5 / 4.6+ bar widget and keyboard-driven panel for monitoring and controlling real iPhones, Android devices, and optional Lusor Cloud Phones directly from your Wayland bar.

![Lusor Phones Omarchy plugin preview](preview.png)

## Features

- **Local iPhone and Android discovery**: Detects connected local iPhones (iOS 27+ over Wi-Fi, Tailscale, or USB) and Android devices (Wireless Debugging over Wi-Fi, USB `adb`, or emulators) through [`phone-cli`](https://github.com/lusor-ai/phone-cli), with automatic fallback to `adb devices -l` (including two-word `no permissions` status hints).
- **Optional Lusor Cloud Phones**: Automatically lists your managed Lusor Cloud devices when `LUSOR_API_KEY` is exported in your environment, without storing any credentials on disk.
- **Native Omarchy 4.5 / 4.6+ bar integration**: Supports horizontal and vertical bars, transparent bars, all Omarchy themes, keyboard navigation, and `omarchy-shell` IPC.
- **Quick actions**: Capture a PNG screenshot to `~/Pictures/`, send Home or Back keys to ready local phones, or open Lusor Cloud Live View in your browser.

## Installation

Install directly through Omarchy's plugin manager:

```bash
omarchy plugin add https://github.com/lusor-ai/omarchy-lusor-phones.git --enable
```

## External dependencies

All external tools are optional. The plugin gracefully adapts to whichever tools are available in your `PATH` and environment:

- **Local iPhones and Android devices (recommended)**: Put [`phone-cli`](https://github.com/lusor-ai/phone-cli) (`phone` binary) on your `PATH` following the [phone-cli setup docs](https://github.com/lusor-ai/phone-cli#quick-start).
- **Android fallback**: Standard `adb` (`android-tools` on Arch Linux) works automatically when `phone-cli` is not on your `PATH`.
- **Optional Lusor Cloud Phones**: Export `LUSOR_API_KEY` (created at [app.lusor.ai](https://app.lusor.ai)) in your desktop session environment. To target a custom HTTPS endpoint or loopback test server, set `LUSOR_API_URL` or the `apiUrl` widget setting. Plaintext non-loopback HTTP URLs are refused.

## Usage

- Click the **Lusor Phones** widget in the bar (or toggle it with IPC) to open the device panel:
  ```bash
  omarchy-shell ipc call io.github.lusor-ai.lusor-phones toggle
  ```
- **Keyboard shortcuts inside the panel**:
  - `Up` / `Down` (or `k` / `j`): Move between devices
  - `Enter`: Capture a screenshot (ready local device via `phone-cli`), send Home (`adb` fallback), or open Live View (Cloud device)
  - `r`: Refresh local and cloud devices
  - `Tab` / `Shift+Tab`: Switch to adjacent bar panels
  - `Esc`: Close the panel

## Configuration

Configure the widget in `~/.config/omarchy/shell.json` under `io.github.lusor-ai.lusor-phones`:

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `pollSeconds` | integer (`5`-`300`) | `15` | Refresh interval in seconds while the panel is open and active. |
| `showCount` | boolean | `true` | Show the ready phone count next to the bar icon on horizontal bars. |
| `includeCloud` | boolean | `true` | Query Lusor Cloud devices when `LUSOR_API_KEY` is present in the environment. |
| `apiUrl` | string | `https://api.lusor.ai` | Lusor Cloud API origin (HTTPS or loopback HTTP only). |

## Removal

Remove the plugin cleanly with Omarchy's plugin manager:

```bash
omarchy plugin remove io.github.lusor-ai.lusor-phones
```

## License

MIT. See [LICENSE](LICENSE).
