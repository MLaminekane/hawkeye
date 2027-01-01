# CLAUDE.md

Guidance for Claude Code when working in this repository.

## Project

Hawkeye checks what AI agents are about to do, blocks the dangerous part and records the rest.

- protection engine: allow, ask or deny, before a tool call runs
- governor: shims in front of kubectl, terraform, aws and others, with preview, approval and freeze
- around it: contained sessions (macOS), admission control (Kubernetes), agent passports, team server
- tamper-evident audit log, approvals, emergency stop
- session recording, replay, drift, cost, root cause
- MCP proxy, CI report, alerts, OCSF and OpenTelemetry export
- dashboard, with sign-in and roles

Hawkeye does not launch agents. Arena, swarm, tasks and the daemon were removed on purpose: see `DECISIONS.md` before you bring something similar back.

## Repo Map

- `packages/core`: protection engine and state (`src/protection`), recorder, interceptors, drift, SQLite
- `packages/cli`: commands, hook, MCP proxy and server, monitor, dashboard server
- `packages/dashboard`: React and Vite, served by `hawkeye serve`
- `site`: landing page and demo video. Nothing publishes them
- `scripts/intrusion`: attack scenarios on a simulated machine, `lab.mjs` builds it. `scripts/demo`: records and films the demo
- `scripts/attack-sim`: simulated attacks sent to the real hook. `scripts/load-test.mjs`: many agents at once
- `scripts/dashboard`: `journeys.mjs` uses the dashboard in a real Chrome, `shots.mjs` takes the captures. `scripts/evidence.mjs`: writes the numbers the dashboard shows
- `scripts/machine-watch/lab.mjs`: the watch in front of a harmless shell, or of this machine as it is. Rules and limits: `docs/MACHINE.md`
- `scripts/real-tools`: a real Kubernetes API server and OpenTofu. `scripts/homebrew-formula.mjs`: formula of a published version

## Most Important Files

- `packages/core/src/protection/engine.ts`: `evaluate()`, the only function that decides
- `packages/core/src/protection/signals.ts`: every risk, its weight and its OWASP or MITRE reference
- `packages/core/src/protection/shell.ts`, `commands.ts`: read a command like a shell, then judge it
- `packages/core/src/protection/deletion.ts`: proves what a short Node script deletes, or nothing. It lists what it knows and refuses the rest: never add a case that recognises a trick. `plain-python.ts` follows the same rule for scripts that only edit text. `packages/cli/src/named-deletion.ts` checks the links on the disk
- `packages/core/src/protection/policy.ts`: merges organisation, user and project rules
- `packages/core/src/protection/store.ts`: `~/.hawkeye/guard.db`: log, approvals, stops, session state
- `packages/cli/src/guard.ts`: the engine with its state, used by the hook, the MCP proxy and the API
- `packages/cli/src/commands/hook-handler.ts`, `packages/cli/src/hook/`: what agents call
- `packages/cli/src/hook-config.ts`: the hooks written in the settings of the agents
- `packages/cli/src/workspaces.ts`: which projects the hooks of the account check, and which project a call belongs to
- `packages/cli/src/server/`: dashboard API, access and roles, live updates. `control-room.ts` says in words what protects and what does not, `control-api.ts` acts (approvals, freeze, policy, passports), `proof-api.ts` reads (journal, evidence, applications, inventory), `manage-api.ts` does what the other commands do. `prove.ts` asks for the personal code: put in `NEEDS_CODE` what lowers the protection
- `packages/cli/src/server/parity.ts`: where each command is in the dashboard, or why it is not. A new command needs a line there, and a command and its page call the same function
- `packages/cli/src/mac-app.ts`, `packages/cli/app/Hawkeye.swift`: the Mac application, compiled where it is used. It uses private pipes to `hawkeye serve --native`. `Native.swift` verifies the runtime and authenticates writes. `mac-app.e2e.test.ts` opens the real window
- `packages/cli/src/program.ts`: every command. `main.ts` only starts it
- `packages/core/src/governor/classify.ts`, `policy.ts`: what an infrastructure command does, and what `hawkeye.yaml` says about it
- `packages/cli/src/governor/shim.ts`: what runs in place of the tool. `place.ts` finds the cluster or account, `look.ts` makes the preview
- `packages/cli/src/contain/`: `run --contain`. `profile.ts` is what the macOS kernel allows, `egress.ts` the gateway, `window.ts` reads what goes to the hosts of `codeOnlyTo` and `content.ts` recognises code in it, `broker.ts` what runs outside for the session
- `packages/cli/src/governor/admission.ts`, `packages/core/src/governor/admission.ts`: what a cluster asks before a change
- `packages/core/src/governor/passport.ts`: signed mandates. A delegation can only be narrower
- `packages/cli/src/team/`: `protocol.ts` reads what a machine says, `server.ts` believes none of it, `member.ts` obeys the pinned server
- `packages/cli/src/commands/explain.ts`: text of a model, for a person only
- `packages/core/src/governor/journal.ts`: signed export. `scripts/verify-journal.mjs` checks it without our code: change both
- `packages/cli/src/watch/machine/`: the machine itself. `sources.ts` reads and says when it cannot, `signals.ts`, `web.ts` and `programs.ts` judge, `apps.ts` finds who applications talk to and never keeps a value, `updates.ts` reads each application again when it changes and says what was added, `incidents.ts` keeps what a person answers, `index.ts` repeats and writes the holes
- `packages/cli/src/grants.ts`: what a person allows beyond one exact action: a harmless text, a host, a work session. `key-door.ts`: an API key used and never seen
- `packages/cli/src/trackers.ts`: known trackers and the names they hide behind, for the watch and the gateway
- `packages/cli/src/monitor.ts`, `alerts.ts`: background work. `mac-notice.ts` and `app/Notice.swift`: notifications of the Mac, shown by our application
- `packages/cli/src/config.ts`: project settings
- `packages/cli/src/interactive.ts`: terminal interface
- `packages/core/src/llm/models.ts`, `cost-registry.ts`: model names, defaults and prices. Update both
- `packages/core/src/storage/sqlite.ts`: recorded sessions

## How It Fits Together

1. The agent calls `hawkeye hook-handler` before a tool runs.
2. `Guard` loads the policy and the state of the session, then asks `evaluate()`.
3. The answer goes back to the agent. Anything but a plain allow goes into the audit log.
4. After the tool, the event is stored in `.hawkeye/traces.db` and the result is scanned for injections.
5. A governed tool runs through its shim: classify, find the place, apply the policy, preview, ask, run, record. The hook leaves the decision to the shim only when it has seen that shim in this session and the policy enforces.
6. `hawkeye serve` and `hawkeye monitor` read both databases.

Two databases, two purposes: `.hawkeye/traces.db` belongs to the project, `~/.hawkeye/guard.db` holds what a project or an agent must not control.

## Rules That Protect The Users

- Every path that lets an action run goes through `Guard`. Do not add a second way to decide.
- An error must not let an action through: see `failureVerdict` in `guard.ts`.
- A project file can make the policy stricter, never weaker, unless a person trusted it.
- Text from an agent, a tool or a project is hostile. No shell with a value in it: use `execFile` with a list of arguments.
- A command that lowers the protection uses the people-only check, so an agent cannot run it.
- A destructive, exposing or unknown infrastructure command can never be allowed by a policy without a person.
- Text of a language model never reaches a decision, a policy or an approval.
- An entry of another machine is stored with the kind `team`, never as one of ours.
- The machine watch only reads. It never pauses, ends or changes anything without a person, and an empty answer of a source is a failure, not a clean result.
- A lasting yes covers one cause, shown whole to the person, in one project, with an end. It never covers what comes next to it.
- Redact secrets before storing or sending text.
- Say what is only detected. Never write that Hawkeye blocks everything.

After a change to the engine, run the three lists and report every number:

```bash
pnpm build
node scripts/attack-sim/run.mjs
node scripts/attack-sim/run.mjs --corpus scripts/attack-sim/heldout.mjs
node scripts/attack-sim/run.mjs --corpus scripts/attack-sim/deletion.mjs --max-asked 0
node scripts/intrusion/run.mjs --report docs/INTRUSION.md
```

After a change to the shims or the admission control, run `node scripts/real-tools/run.mjs` too. It needs `KUBE_ASSETS`, `KUBECTL` and `TOFU`: see the job `real-tools` of the CI.

`expected` in a scenario is what this version does. A missed one stays in the report with its reason.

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

`hawkeye serve` does not rebuild or restart by itself. Restart it after a CLI build. It keeps the dashboard files it started with, and its pages say when the build changed.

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
- Dashboard: a value nobody measured is `null` and reads "Not measured". Never show a zero, a suggestion or an old answer as a fact. Run `node scripts/dashboard/journeys.mjs` after a change to a screen or its API.
- Dashboard: keep logic out of the components, support both themes, handle empty, loading and error states.
