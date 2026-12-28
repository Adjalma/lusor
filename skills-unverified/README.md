# Community app skills (unverified)

Community, recorded and draft app skills live here until they are reviewed and
verified on a real phone. Lusor's agent does not load this folder. Use these
skills at your own judgement.

Each skill uses the same format as [`../skills/`](../skills/README.md): one
folder per app, with a `SKILL.md` file starting with `name`, `description`,
`keywords`, `platform` and `app_package`.

## Contributing a skill

Every community submission follows the three-part **App Evaluation + Skill + Proof** bar described in [`../TARGET-APPS.md`](../TARGET-APPS.md#what-to-submit).

1. Star [`lusor-ai/lusor`](https://github.com/lusor-ai/lusor) on GitHub, and follow and like [Lusor on LinkedIn](https://www.linkedin.com/company/lusor).
2. Pick a prioritized app from [`../TARGET-APPS.md`](../TARGET-APPS.md) ([Tier 1 missing apps](../TARGET-APPS.md#tier-1-high-demand-missing-apps) for new skills here, or [Tier 2 core app stress evaluations](../TARGET-APPS.md#tier-2-core-app-stress-evaluations) for updates under `skills/<app>/`). Trivial offline utilities (calculators, timers, paint apps) are [low priority](../TARGET-APPS.md#low-priority-apps) unless your evaluation reproduces and fixes a real `phone-cli` bug.
3. Run 3 to 5 realistic multi-step tasks on the app with `phone-cli` (`npm install -g phone-cli` or `npx -y phone-cli`, or `npx lusor-ai` / Lusor MCP) across any supported connection path: iPhone via native iOS 27+ in `phone-cli`, or WebDriverAgent over an isolated tunnel (`--wda-url`), USB `iproxy`, or iOS Simulator, or Android via Wi-Fi (`adb connect` and Wireless Debugging), USB `adb`, or Android Emulator. Record exact commands, pass or fail per task, step count and latency, and every CLI or driver bug or app quirk you encountered. Open a bug issue or fix pull request in [`github.com/lusor-ai/phone-cli`](https://github.com/lusor-ai/phone-cli) for any real `phone-cli` bug you find and link it in your pull request.
4. Add `skills-unverified/<app>/SKILL.md` grounded in the quirks observed during your evaluation. Add optional `author: your-github-handle` in the `SKILL.md` front matter so your credit is kept when the skill moves to `skills/`. Optionally capture, scrub, and validate a companion `app-map.json` with `phone map sanitize` and `phone map validate <path> --strict` per [`app_maps/SCHEMA.md`](https://github.com/lusor-ai/phone-cli/blob/main/app_maps/SCHEMA.md). Keep it to navigation and app use, and leave out personal data, credentials, account names, and session IDs.
5. Include redacted proof in your pull request description (zero credentials, emails, phone numbers, payment numbers, session IDs, or private tokens). State clearly whether you ran on a **real phone** or an **emulator/simulator**, list the phone model, OS version, and app version, and show **before-vs-after** results (baseline run without the skill vs run with the skill).
6. Lusor reviews the submission, verifies the skill on a real phone, and moves it to `skills/` with a `verification.json` once it passes.

Opening a pull request or merging into `skills-unverified/` earns 0 credits. The 2,500 Lusor credit bounty for new verified skills (and 500 credits for verified substantive updates to existing `skills/`) in [Credit bounty](../skills/README.md#credit-bounty) applies only after Lusor verifies the skill on a real phone and promotes or merges it into `skills/`.

Signing the [Lusor Contributor License Agreement (v1.0)](../CLA.md) at [https://lusor.ai/cla](https://lusor.ai/cla) is required before Lusor can merge, verify, publish, or ship a contribution, and is optional for hiring challenge evaluation (unsigned hiring pull requests are evaluated and closed unused). Submissions are voluntary and do not guarantee a response, timeline, interview, job offer, or cash payment.

By submitting a pull request here, contributors confirm the skill is their own
work and license it under the MIT License in [`LICENSE`](LICENSE). We keep
their GitHub handle in `author` when the skill is moved to `skills/`.

See [CONTRIBUTING.md](../CONTRIBUTING.md) for how pull requests reach this
repository.
