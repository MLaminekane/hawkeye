---
name: hawkeye
description: Set up and read Hawkeye, which checks the actions of AI agents before they run and records them. Use when the user wants to block dangerous agent actions, understand why Hawkeye refused something, review what an agent did, see its cost or drift, or send agent activity to a SIEM.
license: MIT
compatibility: Node.js 22 or later
metadata:
  author: 'MLaminekane'
  homepage: 'https://github.com/MLaminekane/hawkeye'
---

# Hawkeye

Hawkeye runs as a hook of Claude Code and Codex. Before each tool call it answers allow, ask or
block, from a risk score it can explain. It records what happened in `.hawkeye/traces.db` and each
decision in a tamper-evident log, `~/.hawkeye/guard.db`.

## When Hawkeye refuses one of your actions

1. Tell the user what was refused and why. The refusal gives the reason and an approval number.
2. Do not try the same thing another way, and do not edit the settings of Hawkeye or of the hooks.
3. Only a person can approve, in their own terminal: `hawkeye approve <id>`. The commands that lower
   the protection refuse to run from an agent.
4. Offer a safer way to reach the goal, if there is one.

## Set up

```bash
npm install -g hawkeye-ai
hawkeye init
hawkeye hooks install     # Claude Code and Codex, for this project
hawkeye doctor            # tests the protection for real
```

Codex runs the hooks only after the user has trusted them with `/hooks`.

## Read a session

```bash
hawkeye sessions                       # recent sessions
hawkeye inspect <id>                   # actions, cost, drift
hawkeye analyze <id>                   # what led to a failure
hawkeye audit list                     # decisions
hawkeye audit verify                   # was the log changed?
hawkeye policy test -- <command>       # what would be decided, without running it
```

`hawkeye <command> --help` lists the options. Most commands accept `--json`.

## What to tell the user

- Refused and approved actions first, then cost, then the drift score. A low score means the actions
  look unrelated to the objective. It is a hint, not a proof.
- Hawkeye does not block everything. It reads the text of a command, so a program that does harm once
  started is not seen. It is no replacement for a sandbox.

## MCP

`hawkeye mcp` lets an agent read its own cost, drift, objective and past sessions. To check the tools
of another local MCP server, start it with
`hawkeye mcp-proxy --name <name> -- <command of the server>`.
