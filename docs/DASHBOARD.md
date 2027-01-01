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
| Apps              | reports kept in `~/.hawkeye/apps`                                            | date of each report   |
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

## The Mac application

`packages/cli/app/Hawkeye.swift`: one window, one web view, no decision. `hawkeye app install` compiles it and
puts it in `~/Applications`, with the paths of Node and of Hawkeye written in it. When one of them changes,
Settings offers the update.

- It starts `hawkeye serve --app` on a free port, and reads the sign-in link in a pipe. The cookie stays in
  memory. This access ends when the application quits, and at its next start after a crash.
- The server reads the other end of that pipe: it stops with the application, also when it is killed.
- Another site opens in the browser of the person, never in the window.
- An agent with the hooks may not change `Hawkeye.app`: a false window would collect the code of the person.
- It is signed for this machine only. To give a ready application to somebody else, an Apple developer
  account is needed.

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
