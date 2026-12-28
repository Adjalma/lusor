# Contributing

Thanks for helping improve Lusor. Issues and pull requests are welcome. Please read our [Code of Conduct](CODE_OF_CONDUCT.md) before participating.

## How changes reach this repository

This repository is published from Lusor's internal repository as snapshots.

- **Code, docs, and verified skill pull requests:** Accepted changes are applied internally on single-change pull requests with your `Co-authored-by:` attribution and published onto `main` here as per-contributor commits carrying `Co-authored-by:` trailers. That gives you real git authorship on the [GitHub Contributors](https://github.com/lusor-ai/lusor/graphs/contributors) page while keeping release snapshot commits free of unrelated co-authors. Your pull request is then closed with a link to your public commit, and your handle is credited on the matching bullet in [CHANGELOG.md](CHANGELOG.md) and [CONTRIBUTORS.md](CONTRIBUTORS.md).
- **Community app skill drafts (`skills-unverified/`):** Routine pull requests that stay inside `skills-unverified/<app>/` and pass review, CLA checks, and CI can be merged directly here.
- **Automated triage:** Pull request triage replies, review checklists, and closeout links are posted by `lusor-bot[bot]`.

## Pull requests

- Keep each pull request to one clear change, and explain what it fixes or adds and how you tested it.
- Run the checks, typechecks, and tests of every package you touch (matching [`.github/workflows/ci.yml`](.github/workflows/ci.yml), for example `npm ci`, `npm run typecheck`, and `npm run build` in `packages/sdk`).
- Avoid em dashes and en dashes in documentation, changelogs, and user-facing copy.
- Sign off every commit (`git commit -s`) to certify the [Developer Certificate of Origin](https://developercertificate.org/): that you wrote the change or otherwise have the right to submit it under this repository's licence.
- If you use coding agents, see [`AGENTS.md`](AGENTS.md) and [`CLAUDE.md`](CLAUDE.md) for quick repository guidelines.

## AI-assisted pull requests

AI coding tools are welcome when you understand, review, and test every line you submit. Disclose AI assistance honestly in the pull request description, run the relevant package checks or device tasks yourself, and avoid submitting unverified AI-guessed skills or speculative refactors.

## Contributor License Agreement

Signing the [Lusor Contributor License Agreement (v1.0)](CLA.md) at [https://lusor.ai/cla](https://lusor.ai/cla) is required before Lusor can merge or publish your contribution. After signing, comment `@cla-bot check` on your pull request if the check does not update automatically.

Signing the CLA is optional for hiring challenge evaluation. Unsigned challenge pull requests are evaluated for hiring consideration and closed without merging or using the submission.

## Scope

App skills should help an agent navigate an app. Skills or code whose purpose is to get around an app's security controls, rate limits, or terms are not accepted. Never include secrets, credentials, or personal data.

## App evaluations and skills

New community skills go in `skills-unverified/<app>/SKILL.md`. Lusor's agent does not load that folder. Each skill is reviewed, verified on a real phone, and then moved to `skills/`, which Lusor's agent loads on every run.

Follow the **App Evaluation + Skill + Proof** bar in [TARGET-APPS.md](TARGET-APPS.md#what-to-submit) and the skill format in [skills/README.md](skills/README.md):

1. **Evaluation:** Run 3 to 5 realistic multi-step `phone-cli` tasks on the app, recording the commands run, pass/fail outcomes, step counts and latency, and any `phone-cli` bugs or app quirks found. File an issue or fix pull request for any real `phone-cli` bug you hit.
2. **Skill and optional map:** Provide a battle-tested `skills-unverified/<app>/SKILL.md` with valid frontmatter, ask-before-acting permission gates, and zero em dashes, en dashes, or double hyphens (`--`). If you include an `app-map.json`, clean it with `phone map sanitize` and verify it with `phone map validate <path> --strict`.
3. **Proof:** Include redacted before-versus-after proof that clearly distinguishes a real phone from an emulator or simulator (Android over Wi-Fi `adb connect` and Wireless Debugging, USB `adb`, or Android Emulator; iPhone over isolated tunnel WebDriverAgent `--wda-url`, USB `iproxy`, or iOS Simulator).

Prioritize [Tier 1 high-demand missing apps](TARGET-APPS.md#tier-1-high-demand-missing-apps) and [Tier 2 core-app stress evaluations](TARGET-APPS.md#tier-2-core-app-stress-evaluations). [Low-priority offline utilities](TARGET-APPS.md#low-priority-apps) (such as calculators, timers, and paint apps) are deprioritized unless the pull request reproduces and fixes a real `phone-cli` bug.

Lusor grants 2,500 Lusor credits only after Lusor verifies a new app skill on a real phone and promotes it into the main verified `skills/` catalog, and 500 credits only for a merged substantive verified flow or reference in `skills/`. Opening a pull request or merging a draft into `skills-unverified/` earns 0 credits. Full terms, verification rules, and claim instructions are in [TARGET-APPS.md#verification-cla-and-credits](TARGET-APPS.md#verification-cla-and-credits) and [skills/README.md#credit-bounty](skills/README.md#credit-bounty).

## Security issues

Do not open a public issue for a vulnerability; see [SECURITY.md](SECURITY.md).
