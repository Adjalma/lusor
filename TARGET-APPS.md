# Target apps

Lusor prioritizes community submissions that test `phone-cli` against real mobile apps, report reproducible CLI or driver bugs, capture app quirks, and package those findings into an app skill. Pick an app from Tier 1 or Tier 2 below before opening a pull request.

See [`skills/README.md`](skills/README.md) for the skill format, [`skills-unverified/README.md`](skills-unverified/README.md) for community draft intake, and [`challenges/README.md`](challenges/README.md) for the optional engineering hiring challenge.

## What to submit

Every community skill or challenge pull request uses the three-part **App Evaluation + Skill + Proof** format:

1. **App Evaluation (`phone-cli`).** Run 3 to 5 realistic multi-step tasks on a target app using `phone-cli` (`npm install -g phone-cli` or `npx -y phone-cli`, or `npx lusor-ai` / Lusor MCP). Local phone control works across every supported connection path: iPhone via native iOS 27+ in `phone-cli`, or WebDriverAgent over an isolated tunnel (`--wda-url`), USB `iproxy`, or iOS Simulator, and Android via Wi-Fi (`adb connect` and Wireless Debugging), USB `adb`, or Android Emulator. Record the exact commands you ran, pass or fail per task, step count and latency, and every CLI bug, driver failure, or app quirk you hit (such as missing accessibility nodes, WebView, Flutter, or Compose quirks, dropped text input, stale refs, scroll loops, or blocking overlays). If you find a real `phone-cli` bug, open a bug issue or fix pull request in [`github.com/lusor-ai/phone-cli`](https://github.com/lusor-ai/phone-cli) and link it in your pull request description.
2. **Skill (plus optional sanitized App Map).** Submit a battle-tested `skills-unverified/<app>/SKILL.md` in `lusor-ai/lusor`, or a substantive flow or `references/*.md` update under `skills/<app>/` for a Tier 2 verified app, grounded directly in the quirks observed during your evaluation. Follow the front matter, formatting, and safety rules in [`skills/README.md`](skills/README.md). Optionally capture, scrub, and validate a companion `app-map.json` with `phone map sanitize` and `phone map validate <path> --strict` per [`app_maps/SCHEMA.md`](https://github.com/lusor-ai/phone-cli/blob/main/app_maps/SCHEMA.md) and [`phone-cli/CONTRIBUTING.md`](https://github.com/lusor-ai/phone-cli/blob/main/CONTRIBUTING.md), and submit sanitized maps under `app_maps/<app>/app-map.json` in [`github.com/lusor-ai/phone-cli`](https://github.com/lusor-ai/phone-cli).
3. **Redacted Proof.** Include redacted run output, logs, or recordings in your pull request description with zero credentials, emails, phone numbers, payment numbers, session IDs, or private tokens. State clearly whether you ran on a **real phone** or an **emulator/simulator**, list the device model, OS version, and app version, and show **before-vs-after** results comparing a baseline run without the skill against a run with the skill.

## Tier 1: High-demand missing apps

These high-demand apps do not yet have a verified skill in [`skills/`](skills/README.md). Submit new evaluations and skills under `skills-unverified/<app>/SKILL.md`. If an unverified draft already exists in [`skills-unverified/`](skills-unverified/README.md), you may improve it with a deeper evaluation, bug reports, updated steps, and before-vs-after proof.

- **Social and messaging:** Snapchat, Telegram, Facebook and Messenger, WeChat, LINE
- **Dating:** Tinder, Hinge, Bumble
- **Shopping and resale:** Shopify and Shop, Poshmark, Mercari, Depop, Temu, SHEIN
- **Payments and finance:** Venmo, Cash App, PayPal, Robinhood, Coinbase
- **Productivity and Apple built-in apps:** Notion, Google Calendar, Apple Mail, Apple Calendar, Apple Messages, Apple Reminders
- **Local discovery and dining:** Yelp, Resy, OpenTable

For payments, trading, messaging, posting, and booking apps, stop at confirmation screens and keep ask-before-acting permission gates in your `SKILL.md`. Never submit skills that bypass CAPTCHAs, 2FA, SMS verification, or account security controls.

## Tier 2: Core app stress evaluations

The 38 verified skills in [`skills/`](skills/README.md) already cover core navigation. Tier 2 submissions upgrade those apps with deep multi-step `phone-cli` stress evaluations that test hard real-world flows (nested filters, bottom sheets, rich-media feeds, WebViews, iOS and Android parity, and pre-confirmation checkout or booking stops) and expose real CLI or driver bugs.

High-impact Tier 2 focus apps:

- TikTok, Instagram, X, WhatsApp, Threads, YouTube, LinkedIn, Reddit
- Amazon Shopping, Airbnb, Uber, DoorDash, Gmail, Slack, Discord, Spotify
- Google Maps, KakaoTalk, Coupang, Baemin

All 38 verified `skills/` slugs eligible for Tier 2 substantive flow updates and `references/<flow>.md` guides:

- `airbnb`, `amazon-shopping`, `baemin`, `best-buy`, `booking-com`, `catchtable`, `coupang`, `discord`, `doordash`, `ebay`, `etsy`, `expedia`, `gmail`, `google-account`, `google-maps`, `instacart`, `instagram`, `kakaomap`, `kakaotalk`, `linkedin`, `lyft`, `naver`, `naver-map`, `olive-young`, `reddit`, `settings`, `slack`, `spotify`, `target`, `threads`, `tiktok`, `uber`, `uber-eats`, `walmart`, `web-browser`, `whatsapp`, `x`, `youtube`

Submit Tier 2 improvements as substantive flow updates or new `skills/<app>/references/<flow>.md` files paired with your `phone-cli` evaluation, any linked `lusor-ai/phone-cli` bug issues or fix pull requests, and redacted before-vs-after proof. Do not open duplicate new skill folders under `skills-unverified/` for apps already in `skills/`. Typo fixes, formatting-only edits, and link fixes do not qualify.

## Low-priority apps

Trivial offline utilities such as calculators, timers, stopwatches, flashlights, simple clocks, basic note pads, and basic paint apps are low priority.

Submit a low-priority utility only if your evaluation reproduces and fixes a real `phone-cli` CLI or driver bug, and link that fix pull request in [`github.com/lusor-ai/phone-cli`](https://github.com/lusor-ai/phone-cli).

## Verification, CLA, and credits

- **Real-phone verification.** Running your initial evaluation on an emulator or simulator is fine when labeled clearly in your pull request. Earning the verified catalog badge and promoting a skill into `skills/` still requires maintainer review and a passing real-phone run recorded in `verification.json` per [`skills/README.md`](skills/README.md#verified-on-a-real-phone).
- **Credit bounty.** Opening a pull request earns 0 credits. Merging a draft into `skills-unverified/` earns 0 credits. Lusor grants **2,500 Lusor credits** only after Lusor verifies a new app skill on a real phone and promotes it into the main verified `skills/` catalog, and **500 Lusor credits** only after Lusor verifies and merges a substantive flow or `references/*.md` update to an existing skill in `skills/`. Full terms and claim instructions are in [`skills/README.md`](skills/README.md#credit-bounty).
- **Contributor License Agreement.** Signing the [Lusor Contributor License Agreement (v1.0)](CLA.md) at [https://lusor.ai/cla](https://lusor.ai/cla) is required before Lusor can merge, verify, publish, or ship your contribution with zero cash owed. For hiring challenge applicants, signing the CLA is optional for hiring evaluation. If you do not sign, Lusor evaluates your pull request for hiring consideration and closes it without merging or using your submission.
- **Voluntary submissions.** Submitting an evaluation, skill, bug report, or pull request is voluntary and does not guarantee a response, timeline, interview, job offer, or cash payment.
