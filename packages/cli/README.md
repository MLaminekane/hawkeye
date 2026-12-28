# hawkeye-ai

**Guardrails and a flight recorder for AI agents.**

Hawkeye checks what Claude Code, Codex and MCP servers are about to do, before they do it. It answers allow, ask or block, tells why, and keeps a log you can verify. Everything stays on your machine.

The [project README](https://github.com/MLaminekane/hawkeye#readme) explains what each integration really blocks, the measured results and the limits. This page is the command reference.

## Install

Requires Node.js 22.12 or later.

```bash
npm install -g hawkeye-ai
cd your-project
hawkeye init
hawkeye hooks install     # Claude Code and Codex
hawkeye doctor            # checks that the protection really works here
```

Codex runs the hooks only after you trust them with `/hooks`.

## Commands

### Protect

| Command                                 | Purpose                                                                 |
| --------------------------------------- | ----------------------------------------------------------------------- |
| `hawkeye hooks install`                 | Connect the agents. `--target`, `--scope project\|local\|user`          |
| `hawkeye hooks print`                   | The hooks as JSON, for managed settings pushed by an administrator      |
| `hawkeye doctor`                        | Test the protection for real                                            |
| `hawkeye approve [id]`                  | List what waits for you, or allow it. `--session`, `--always`, `--deny` |
| `hawkeye stop [session]`                | Refuse every tool call of a session, or `--all`                         |
| `hawkeye resume [session]`              | Let it go on                                                            |
| `hawkeye policy test -- <command>`      | What would be decided, without running it                               |
| `hawkeye policy trust`                  | Accept the settings of this project that lower the protection           |
| `hawkeye mcp-proxy --name <n> -- <cmd>` | Put Hawkeye between an agent and a local MCP server                     |
| `hawkeye mcp-tools`                     | See the MCP tools held back, and accept them                            |
| `hawkeye shield scan`                   | Look for known malicious packages in the lockfile                       |

### Govern the infrastructure

| Command                                | Purpose                                                              |
| -------------------------------------- | -------------------------------------------------------------------- |
| `hawkeye governor shims install`       | Stand in front of kubectl, terraform, tofu, aws, gcloud, az and helm |
| `hawkeye governor init`, `apply`       | Write `hawkeye.yaml`, put it in force. It observes first             |
| `hawkeye governor lint`, `simulate`    | Check the file, compare it with the commands already seen            |
| `hawkeye governor history`, `rollback` | Older policies                                                       |
| `hawkeye governor keygen`, `sign`      | Policies signed for other machines, with `trust-signer` there        |
| `hawkeye governor slack`               | Ask the approvers on Slack                                           |
| `hawkeye run -- <agent>`               | Start an agent behind the shims. `--agent`, `--intent`, `--passport` |
| `hawkeye run --contain -- <agent>`     | macOS: the kernel also blocks credentials, other folders and hosts   |
| `hawkeye passport issue <agent>`       | A signed mandate: tools, places, budget, end. `delegate`, `revoke`   |
| `hawkeye admission serve`              | Check every change a Kubernetes cluster receives. `cert`, `manifest` |
| `hawkeye team serve`, `invite`         | Answer and set the policy of several machines from another one       |
| `hawkeye team join`, `status`, `leave` | On a machine with agents: follow a team server                       |
| `hawkeye approvers add <name>`         | A person who can approve, with a code                                |
| `hawkeye freeze`, `unfreeze`           | Block every change, let agents read                                  |
| `hawkeye journal`                      | What happened. `incident <n>`, `report`, `export`, `verify`          |
| `hawkeye explain <id>`                 | A model puts a request or an event into words. It decides nothing    |

### Watch

| Command                        | Purpose                                                    |
| ------------------------------ | ---------------------------------------------------------- |
| `hawkeye serve`                | Open the dashboard on <http://localhost:4242>              |
| `hawkeye access link`          | Give someone access, with `--role viewer\|operator\|admin` |
| `hawkeye audit list`           | Latest decisions                                           |
| `hawkeye audit verify`         | Was an entry changed, removed or cut?                      |
| `hawkeye audit export`         | `--format jsonl\|ocsf\|otlp`                               |
| `hawkeye service install`      | Keep the monitor running (macOS, Linux)                    |
| `hawkeye monitor --test-alert` | Send a test to every alert target                          |
| `hawkeye honeytokens plant`    | Fake credentials that stop the session that reads them     |
| `hawkeye inventory`            | What changed on this machine since you accepted it         |
| `hawkeye inspect-app <app>`    | What a macOS application contains, without running it      |

### Sessions

| Command                                     | Purpose                                                      |
| ------------------------------------------- | ------------------------------------------------------------ |
| `hawkeye sessions`, `stats`, `inspect <id>` | What the agents did                                          |
| `hawkeye analyze <id>`                      | What led to a failure                                        |
| `hawkeye replay <id>`, `compare <a> <b>`    | Go through a session again, or put several side by side      |
| `hawkeye revert <id>`                       | Undo file changes, inside the project only                   |
| `hawkeye export <id>`, `otel-export <id>`   | HTML, PDF or JSON, and OpenTelemetry traces                  |
| `hawkeye record -o "goal" -- <command>`     | Record an agent that has no hooks                            |
| `hawkeye ci --pr <n>`                       | Report a session on a pull request                           |
| `hawkeye mcp`                               | Read-only MCP server, so an agent can see its cost and drift |

`hawkeye <command> --help` lists the options. `hawkeye` alone opens the terminal interface.

Commands that lower the protection refuse to run from inside an agent.

## Files

| Path                     | Content                                             |
| ------------------------ | --------------------------------------------------- |
| `.hawkeye/config.json`   | Rules and settings of the project                   |
| `.hawkeye/policies.yml`  | The same rules, if you prefer YAML                  |
| `.hawkeye/traces.db`     | Recorded sessions                                   |
| `~/.hawkeye/policy.json` | Rules, alerts and retention for this user           |
| `~/.hawkeye/guard.db`    | Audit log, approvals, stops, dashboard access       |
| `hawkeye.yaml`           | Infrastructure policy, without effect until applied |
| `~/.hawkeye/shims/`      | The shims                                           |

## Environment

| Variable                                             | Effect                                                      |
| ---------------------------------------------------- | ----------------------------------------------------------- |
| `HAWKEYE_HOME`                                       | Another folder than `~/.hawkeye`                            |
| `HAWKEYE_ORG_POLICY`                                 | Another path for the organisation file                      |
| `HAWKEYE_OSV=off`                                    | Never send package names to OSV.dev                         |
| `HAWKEYE_SLACK_BOT_TOKEN`, `HAWKEYE_SLACK_APP_TOKEN` | For `governor slack`                                        |
| `HAWKEYE_SMTP_URL`                                   | Mail server for e-mail alerts, `smtps://user:password@host` |
| `HAWKEYE_REMOTE_MODEL=1`                             | Allow an Ollama or LM Studio address outside your network   |
| `HAWKEYE_LOG_LEVEL`                                  | `debug`, `info`, `warn` or `error`                          |

## License

MIT
