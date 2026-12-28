# CLAUDE.md

Guidance for Claude Code when working in this repository.

## Project

Hawkeye checks what AI agents are about to do, blocks the dangerous part and records the rest.

- protection engine: allow, ask or deny, before a tool call runs
- tamper-evident audit log, approvals, emergency stop
- session recording, replay, drift, cost, root cause
- MCP proxy, CI report, alerts, OCSF and OpenTelemetry export
- dashboard, with sign-in and roles

Hawkeye does not launch agents. Arena, swarm, tasks and the daemon were removed on purpose: see `DECISIONS.md` before you bring something similar back.

## Repo Map

- `packages/core`: protection engine and state (`src/protection`), recorder, interceptors, drift, SQLite
- `packages/cli`: commands, hook, MCP proxy and server, monitor, dashboard server
- `packages/dashboard`: React and Vite, served by `hawkeye serve`
- `scripts/attack-sim`: simulated attacks sent to the real hook. `scripts/load-test.mjs`: many agents at once

## Most Important Files

- `packages/core/src/protection/engine.ts`: `evaluate()`, the only function that decides
- `packages/core/src/protection/signals.ts`: every risk, its weight and its OWASP or MITRE reference
- `packages/core/src/protection/shell.ts`, `commands.ts`: read a command like a shell, then judge it
- `packages/core/src/protection/policy.ts`: merges organisation, user and project rules
- `packages/core/src/protection/store.ts`: `~/.hawkeye/guard.db`: log, approvals, stops, session state
- `packages/cli/src/guard.ts`: the engine with its state, used by the hook, the MCP proxy and the API
- `packages/cli/src/commands/hook-handler.ts`, `packages/cli/src/hook/`: what agents call
- `packages/cli/src/hook-config.ts`: the hooks written in the settings of the agents
- `packages/cli/src/server/`: dashboard API, access and roles, live updates
- `packages/cli/src/monitor.ts`, `alerts.ts`: background work
- `packages/cli/src/config.ts`: project settings
- `packages/cli/src/interactive.ts`: terminal interface
- `packages/core/src/llm/models.ts`, `cost-registry.ts`: model names, defaults and prices. Update both
- `packages/core/src/storage/sqlite.ts`: recorded sessions

## How It Fits Together

1. The agent calls `hawkeye hook-handler` before a tool runs.
2. `Guard` loads the policy and the state of the session, then asks `evaluate()`.
3. The answer goes back to the agent. Anything but a plain allow goes into the audit log.
4. After the tool, the event is stored in `.hawkeye/traces.db` and the result is scanned for injections.
5. `hawkeye serve` and `hawkeye monitor` read both databases.

Two databases, two purposes: `.hawkeye/traces.db` belongs to the project, `~/.hawkeye/guard.db` holds what a project or an agent must not control.

## Rules That Protect The Users

- Every path that lets an action run goes through `Guard`. Do not add a second way to decide.
- An error must not let an action through: see `failureVerdict` in `guard.ts`.
- A project file can make the policy stricter, never weaker, unless a person trusted it.
- Text from an agent, a tool or a project is hostile. No shell with a value in it: use `execFile` with a list of arguments.
- A command that lowers the protection uses the people-only check, so an agent cannot run it.
- Redact secrets before storing or sending text.
- Say what is only detected. Never write that Hawkeye blocks everything.

After a change to the engine, run both lists and report both numbers:

```bash
pnpm build
node scripts/attack-sim/run.mjs
node scripts/attack-sim/run.mjs --corpus scripts/attack-sim/heldout.mjs
```

Do not correct a list to make it pass. A new kind of attack goes into the list with the fix.

## Commands

```bash
pnpm install
pnpm build            # core, then cli, then dashboard
pnpm test
pnpm lint
pnpm format:check
pnpm --filter hawkeye-ai test
```

Use another `HAWKEYE_HOME` and a temporary project for manual tests, so that you do not touch the real log or send real alerts.

`hawkeye serve` does not rebuild or restart by itself. Restart it after a CLI build. Dashboard files are read from disk on each request.

If the hooks of this machine point to this checkout, a broken build blocks the agent that works on it. Build in another worktree when you change the hook.

## Runtime Details

- `NODE_OPTIONS` preload does not work with Claude Code. Hawkeye relies on hooks.
- The Stop hook does not mean that the session is over.
- Claude Code: `onFailure: "block"` makes the hook fail closed. Codex has no equivalent and no "ask".
- Hook latency matters: the hook is one short process per tool call. Import heavy modules only when needed.

## Working Rules

- Prefer small, focused fixes over wide rewrites.
- Preserve user changes in the worktree; do not reset unrelated edits.
- Use existing helpers before adding new ones. No new dependency without a strong reason.
- Add tests for changes to decisions, rules, access, or status logic.
- Dashboard: keep logic out of the components, support both themes, handle empty, loading and error states.
