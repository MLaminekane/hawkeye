# The dashboard

The control room of the governor. It answers three questions, in this order: is this machine
protected, does somebody wait for me, what just happened.

## Home

```
┌────────────┬──────────────────────────────────────────────────────────────┐
│ Hawkeye    │ ⛨ Protected                    [ Freeze changes ] [ Stop all ]│
│            │   Claude Code. Dangerous actions are blocked or wait.        │
│ CONTROL    │   since 14 Dec 09:12                                         │
│  Home      │                                                              │
│  Approvals2│ Waiting for a person (2)                      All approvals ›│
│  Activity  │ ┌ Destroys namespace/production in production              ⌄ │
│  Agents    │ │ High risk 0.90   Refused in 1:12                           │
│  Policy    │ │ kubectl delete namespace production                        │
│  Journal   │ │ [ Refuse ] [ Allow once ]  Add a note                      │
│            │ └ Runs code downloaded from the network                    › │
│ CHECKS     │                                                              │
│  Apps      │ Latest decisions              │ What protects, and what not  │
│  Machine   │ ⯃ Blocked  rm -rf ~     #212  │ ● Agents checked         On  │
│  Intrusion │ ▲ Asked    kubectl del… #211  │ ▲ Monitor            Partly  │
│            │ ● Allowed  kubectl sca… #210  │ ○ Contained sessions    Off  │
│ ANALYSIS   │                               │                              │
│  Sessions  │ Proofs, with their date       │                              │
│  Compare   │ 17 blocked … 3 missed         │                              │
└────────────┴───────────────────────────────┴──────────────────────────────┘
```

When nothing waits, the most useful next thing to do takes the place of the requests.

On a phone, a bar at the bottom keeps Home, Approvals, Activity and Agents. "More" opens the rest.

## Look

- One system font. Greys for almost everything.
- Orange: what a person can do. Red: a danger. Green: checked, and fine. Grey: off, or not measured.
- A state is a shape and a word. The colour only helps.
- Only what floats above the page is translucent.
- The pieces are in `components/ui.tsx` and `components/icons.tsx`, the colours in `index.css`.

## Where each number comes from

| Screen            | Source                                                                       | Freshness             |
| ----------------- | ---------------------------------------------------------------------------- | --------------------- |
| Home              | `~/.hawkeye/guard.db`, hooks and shims read from disk                        | live, and every 30 s  |
| Approvals         | table `approvals` and the audit log                                          | live                  |
| Activity          | audit log                                                                    | live                  |
| Agents            | sealed passports, their cost, audit log                                      | on opening, and live  |
| Policy            | sealed versions, `hawkeye.yaml`, `.hawkeye/config.json`                      | on opening            |
| Journal           | audit log, `verify()` on demand. Its answer then shows on every page         | on demand             |
| Settings          | `.hawkeye/config.json`. Suggested rules are offered, never shown as in force | on opening            |
| Intrusion         | `packages/cli/evidence.json`, written by `scripts/evidence.mjs`              | date and commit shown |
| Apps              | `~/.hawkeye/apps`, and the monitor                                           | date of each report   |
| Machine, safety   | the monitor every ten seconds, or `hawkeye machine` on demand                | time of the last look |
| Machine, changes  | `hawkeye inventory`, on demand                                               | time of the scan      |
| Sessions, Compare | `.hawkeye/traces.db`                                                         | live                  |
| Projects          | folders seen by Hawkeye, and the settings of their agents on the disk        | on opening            |
| Packages          | `package.json` of the project and `~/.hawkeye/ioc.json`                      | on demand             |
| People, API keys  | `guard.db`. A key, a pass, a token and a code are never sent to the page     | on opening            |
| Tools, monitor    | shims on the disk, service of the system, last sign of life of the monitor   | on opening            |

A value nobody measured is written "Not measured", never `0`. Cost is an estimate at the public price
of the API, from the tokens written in the transcript of Claude Code. It is not a bill.

## States

- **Protected**: agents are checked, and dangerous actions are blocked or wait for a person.
- **Observing**: infrastructure commands are recorded, not blocked.
- **Frozen**: a person refused every change, or stopped every agent.
- **Degraded**: something meant to protect does not. The reason is written next to it.

"Since" is the last recorded event that explains the state. When nobody recorded it, the page says so.

## Autonomy

Read from the policy and the passport, never declared.

| Level | Meaning                                                                       |
| ----- | ----------------------------------------------------------------------------- |
| L0    | reads only                                                                    |
| L1    | every change waits for a person                                               |
| L2    | ordinary changes alone in some environments, dangerous ones wait for a person |

L3 to L5 do not exist: a destructive, exposing or unknown command always needs a person.

## What a click may do

| Role     | May                                                                             |
| -------- | ------------------------------------------------------------------------------- |
| viewer   | read                                                                            |
| operator | answer, freeze, stop, take back a permission, end a work session, try a command |
| admin    | also apply a policy, issue a passport, add a project, give access, and the rest |

- Once approvers exist, what lowers the protection, gives rights or sends something away also needs the
  personal code of the person who signed in. The list is `NEEDS_CODE` in `manage-api.ts`, with applying a
  policy and issuing a passport. Without an approver, a program that can click can do all of it: the page
  says so.
- The first approver is the person who signed in. Another name would lock them out.
- A page works on one project. Its requests name it, and the server answers only for a project it knows.
- A key, a token or a link is shown once. The journal says that it was made, never what it is.
- A machine that only accepts signed policies refuses an unsigned text here too.
- Applying a policy never writes `hawkeye.yaml`, and the page says when both differ.
- The page never starts an agent. It creates the passport and shows the command to type.

- The server keeps the pages it started with. After an update, a line says to restart it: a new page would
  not understand an old server.

## Automatic protection

Projects > Automatic protection installs one hook for the account in Claude Code and in Codex, with
`--automatic` at its end. The choice is in `guard.db`, where a project cannot change it.

- The hook runs for every session and asks whether it is covered: in the folder or the account, and not
  left out. Links and letter case are resolved first.
- Claude Code says where the session started. Both that folder and the current one count: a `cd` to a
  folder left out does not end the checks. Codex only gives the current one.
- The project is the repository around the folder, or a folder of it that has its own `.hawkeye`. The
  folder that holds all your projects never lends them its rules.
- When the choice is missing or unreadable, every project is checked, and the page says to choose again.
- The list of projects is only read: links are not followed, and it stops at 4,000 folders or 500 projects
  and says so. Nothing is written in a project before its first recorded action or "Prepare and open".
- `.hawkeye` made by a recording ignores itself in Git. It is never written through a link.
- A folder left out keeps the hooks it has of its own. When they disappear, the monitor still says so.
- With two hooks on one call, the yes of a person, the journal and the history count it once.
- Installing it replaces our hooks of the account, and leaves those of others. Both actions ask for the
  personal code.

## The Mac application

Run `hawkeye app install` in your terminal to install or update the app in `~/Applications`.
Quit the previous version first. The app remembers the last project even before an agent runs.
If that folder disappears, it opens another known project, or the Projects page when there is none.

- `Hawkeye.swift` starts `hawkeye serve --native`. WebKit loads `hawkeye://dashboard/`.
  The app and the engine exchange requests, replies and live updates over inherited pipes.
  No dashboard port opens. The sign-in secret stays in the engine. Closing the pipe ends access.
  Use a separate `hawkeye serve` for browser links and scripts.
- `Native.swift` accepts API messages from the main dashboard frame. Each POST goes through
  macOS authentication (Touch ID or a system fallback) before dispatch. The normal role and
  approval code checks still apply. This extra prompt applies only to the Mac interface.
- At startup the app checks its local signature and compares Node, the compiled CLI and core,
  their package metadata and dashboard assets with SHA-256 hashes saved at installation.
  Every update of Node or Hawkeye needs `hawkeye app install` again. If you did not update anything,
  find out what changed first. This assumes a trusted installation.
  It does not cover all third-party dependencies, changes after startup or replacement of the
  entire locally signed app by someone controlling the account.
- Closing the window keeps the badge active. Quitting ends the dashboard session.
  Install the monitor separately in Settings > Tools and monitor or with `hawkeye service install`.
  The LaunchAgent runs while signed in and awake, restarting at login or following a crash.
  The monitor only watches and warns. The hooks refuse: see Automatic protection.

### Notifications on the Mac

The application asks macOS for the permission when it opens. After that, the monitor shows a
notification even while the application is closed, and a click opens the page that answers.

- **For**: a request that waits for you, something serious on this machine, a honeytoken, a hook or
  agent settings that changed, a forbidden action found after the fact, a journal that does not verify.
- **Not for** an action already blocked: it is in Activity.
- It needs the monitor for what it finds by itself. A request of an agent comes without it.
- An alert older than one hour is not shown. It stays on the pages.
- Nothing is approved from a notification, and nothing leaves the machine. Its text can show on a
  locked screen: macOS decides, in System Settings, Notifications.
- Off: `"notifications": false` in `~/.hawkeye/policy.json`. A project cannot turn it off.
- When macOS refuses, **Settings**, **Alerts** and `hawkeye doctor` say why.

## Every command has a place

`packages/cli/src/server/parity.ts` names the page of each command, or the reason why it has none. A test
reads the real list of commands: a new one without a place fails. **Settings > Terminal** shows the table.

The reasons: it starts a program, it answers other machines, only an agent calls it, or the monitor
already does it. And `hawkeye serve`, which opens the page.

## Said on the screens, because it does not exist yet

Capability score of an application, SBOM, pinning of remote MCP servers, imitation of an MCP tool,
personal data in outgoing requests, fuzzing, approval from Teams or a phone application, single sign-on.

## Look at it

```bash
pnpm build
node scripts/dashboard/shots.mjs shots      # every page, light, dark and phone
node scripts/dashboard/journeys.mjs         # approve, refuse, freeze, revoke, verify…
```

Both use a real server and a real Chrome, on a simulated cluster in a temporary folder. The journeys check
what happened outside of the page: the cluster, the exit code of the agent, the log.
