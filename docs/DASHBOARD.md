# The dashboard

Six pages. It answers three questions, in this order: is this project protected, does somebody wait
for me, what just happened.

| Page      | What it is for                                                                                |
| --------- | --------------------------------------------------------------------------------------------- |
| Home      | the state and why, freeze and stop, what waits, the latest decisions, what does not protect   |
| Approvals | the exact command, why Hawkeye hesitates, the time left to say yes, older answers             |
| Activity  | every decision with its rule. From there: stop the session, make a rule, rebuild the incident |
| Sessions  | who works now and a way to stop it, older sessions, replay, files, cost and drift             |
| Journal   | one incident, is the log intact, signed export, report of the week                            |
| Settings  | what is checked, your rules, MCP tools, approvals, alerts, local model, access, data          |

An action that needs a person is refused at once. After a yes, the agent tries again: nothing waits in
the background.

On a phone, a bar at the bottom keeps the first pages. "More" opens the rest.

## Look

- One system font. Greys for almost everything.
- Orange: what a person can do. Red: a danger. Green: checked, and fine. Grey: off, or not measured.
- A state is a shape and a word. The colour only helps.
- Only what floats above the page is translucent.
- The pieces are in `components/ui.tsx` and `components/icons.tsx`, the colours in `index.css`.

## Where each number comes from

| Screen    | Source                                                                       | Freshness            |
| --------- | ---------------------------------------------------------------------------- | -------------------- |
| Home      | `~/.hawkeye/guard.db`, hooks read from disk                                  | live, and every 30 s |
| Approvals | table `approvals` and the audit log                                          | live                 |
| Activity  | audit log                                                                    | live                 |
| Sessions  | `.hawkeye/traces.db`                                                         | live                 |
| Journal   | audit log, `verify()` on demand. Its answer then shows on every page         | on demand            |
| Settings  | `.hawkeye/config.json`. Suggested rules are offered, never shown as in force | on opening           |

A value nobody measured is written "Not measured", never `0`. Cost is an estimate at the public price
of the API, from the tokens written in the transcript of Claude Code. It is not a bill.

## States

- **Protected**: the agents of this machine are checked, and dangerous actions are blocked or wait for a person.
- **Partly protected**: one agent is checked, another one used on this machine is not.
- **Frozen**: a person refused every change, or stopped every agent.
- **Degraded**: something meant to protect does not. The reason is written next to it.

"Since" is the last recorded event that explains the state. When nobody recorded it, the page says so.

## What a click may do

| Role     | May                                           |
| -------- | --------------------------------------------- |
| viewer   | read                                          |
| operator | answer, freeze, stop, ask a model for words   |
| admin    | also change the settings and accept MCP tools |

Once approvers exist, only they can say yes or lift a freeze, whatever their role. The page never starts
an agent.

## Look at it

```bash
pnpm build
node scripts/dashboard/shots.mjs shots      # every page, light, dark and phone
node scripts/dashboard/journeys.mjs         # approve, refuse, freeze, stop, verify…
```

Both use a real server and a real Chrome, on a simulated machine in a temporary folder. The journeys check
what happened outside of the page: the answer the agent gets, the cluster, the log.
