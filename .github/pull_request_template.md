## Summary

- What changed and why:

## Verification and tests

- Device, emulator, simulator, or OS version tested (Android over Wi-Fi, USB `adb`, or Android Emulator; iPhone over isolated tunnel WDA, USB `iproxy`, or iOS Simulator; or package-only check):
- Package checks, typechecks, and tests run:

## AI assistance disclosure

- Did you use AI tools to help write this pull request? (Yes / No, and how):
- [ ] I reviewed, understood, and tested every line in this pull request

## Checklist

- [ ] Scoped to one clear change
- [ ] Every commit includes a DCO sign-off (`git commit -s`)
- [ ] Signed the [Lusor CLA v1.0](https://lusor.ai/cla) (comment `@cla-bot check` if the check does not refresh)
- [ ] No secrets, credentials, personal data, or security bypasses included
- [ ] No em dashes or en dashes in documentation or user-facing copy

## App evaluations and skills (if applicable)

If this pull request adds or updates a skill under `skills-unverified/` or `skills/`, follow [TARGET-APPS.md](https://github.com/lusor-ai/lusor/blob/main/TARGET-APPS.md#what-to-submit) and [skills/README.md](https://github.com/lusor-ai/lusor/blob/main/skills/README.md):

- [ ] Target app is a Tier 1 missing app or Tier 2 stress evaluation (or reproduces and fixes a real `phone-cli` bug)
- [ ] Included 3 to 5 realistic multi-step `phone-cli` evaluation tasks with commands, pass/fail outcomes, steps, latency, and any bugs or app quirks found
- [ ] Included redacted before-versus-after proof stating real phone versus emulator or simulator
- [ ] Verified `SKILL.md` has valid frontmatter, ask-before-acting permission gates, and zero em dashes, en dashes, or double hyphens (`--`)
- [ ] If an `app-map.json` is included, ran `phone map sanitize` and `phone map validate <path> --strict`
