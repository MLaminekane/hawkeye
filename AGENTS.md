# Agent Instructions

<!-- HAWKEYE-CODEX-INTEGRATION:START -->

## Hawkeye

- Hawkeye checks each tool call before it runs. If it refuses one, tell the person why and stop there: do not try the same thing another way.
- Only a person can approve, in their own terminal: `hawkeye approve <id>`.
- Install the hooks with `hawkeye hooks install --target all`, then trust them in Codex with `/hooks`.
- `.hawkeye/` is runtime state. Do not commit traces.
- Code guidance for this repository is in `CLAUDE.md`.

<!-- HAWKEYE-CODEX-INTEGRATION:END -->
