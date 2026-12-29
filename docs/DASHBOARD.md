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
| operator | answer, freeze, stop, revoke a passport, ask a local model for words            |
| admin    | also apply a policy, issue a passport, accept an inventory, change the settings |

- Once approvers exist, applying a policy and issuing a passport also need the personal code of the
  person who signed in.
- A machine that only accepts signed policies refuses an unsigned text here too.
- Applying a policy never writes `hawkeye.yaml`, and the page says when both differ.
- The page never starts an agent. It creates the passport and shows the command to type.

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
