#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isNativeSqliteBindingError,
  printNativeSqliteHelp,
  warnIfUntestedNodeVersion,
} from './node-version.js';

function readCliVersion(): string {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const packageJson = JSON.parse(readFileSync(join(currentDir, '..', 'package.json'), 'utf8')) as {
    version?: string;
  };
  return packageJson.version ?? '0.3.0';
}

function printBootstrapHelp(): void {
  console.log(`Usage: hawkeye [options] [command]

Guardrails and a flight recorder for AI agents

Options:
  -V, --version     output the version number
  -h, --help        display help for command

Protect:
  init              set up Hawkeye in this project
  hooks             install, check or remove the agent hooks
  doctor            check that the protection works here
  approve           decide on the actions waiting for you
  work              a time without questions in one project, with a report
  key               let an agent use an API key without seeing it
  stop, resume      emergency stop, for one session or everything
  policy            test, trust and edit the rules
  mcp-proxy         put Hawkeye between an agent and an MCP server
  mcp-tools         review the tools of the MCP servers behind the proxy
  shield            scan the installed packages

Govern the infrastructure:
  governor          what agents may do with kubectl, terraform, aws…
  run               start an agent behind the governor
  freeze, unfreeze  block every change, let agents read
  approvers         people who can say yes, each with a code
  passport          a mandate for an agent: owner, rights, budget, end
  admission         check every change a Kubernetes cluster receives
  journal           read, export and verify what happened
  explain           let a model put a request or an event into words
  team              answer and set the policy of several machines from another one

Watch:
  serve             open the dashboard
  access            decide who can use the dashboard
  audit             read, verify and export the audit log
  monitor           watch, retry alerts and feed a SIEM
  machine           suspicious programs, connections and agents
  honeytokens       fake credentials that stop whoever reads them
  inventory         what changed on this machine
  inspect-app       what an application contains, and what an update adds
  leak-test         give a program fake secrets and see what leaves
  service           keep the monitor running in the background

Sessions:
  record            run an agent under Hawkeye
  sessions, stats, inspect, replay, compare, analyze, report
  end, restart, revert, export, otel-export
  ci                report a session on a pull request
  mcp               let an agent query Hawkeye

Run hawkeye <command> --help for command-specific options.`);
}

const userArgs = process.argv.slice(2);
const BROKERED = { 'hook-handler': 'hook', shim: 'shim', passport: 'passport' } as const;
if (process.env.HAWKEYE_BROKER && Object.hasOwn(BROKERED, userArgs[0] ?? '')) {
  // In a contained session, Hawkeye itself is out of reach: ask the part that runs outside.
  const { askBroker } = await import('./contain/client.js');
  const kind = BROKERED[userArgs[0] as keyof typeof BROKERED];
  // Containment always checks against the broker's pinned project, regardless of account filters.
  const args = userArgs.slice(1);
  if (kind === 'hook' && args.at(-1) === '--automatic') args.pop();
  process.exit(await askBroker(kind, args, kind === 'hook' ? 2 : 77));
}
if (userArgs[0] === 'hook-handler') {
  // Runs before every tool call: load nothing else.
  const { startHook } = await import('./hook/start.js');
  await startHook(userArgs.slice(1));
}
if (userArgs[0] === 'shim') {
  // Before anything else: the arguments belong to the governed tool, `--version` included.
  const { startShim } = await import('./governor/start.js');
  await startShim(userArgs.slice(1));
}
if (userArgs.includes('--version') || userArgs.includes('-V')) {
  console.log(readCliVersion());
  process.exit(0);
}

if (userArgs[0] === '--help' || userArgs[0] === '-h') {
  printBootstrapHelp();
  process.exit(0);
}

warnIfUntestedNodeVersion();

try {
  await import('./main.js');
} catch (error) {
  if (isNativeSqliteBindingError(error)) {
    printNativeSqliteHelp();
    process.exit(1);
  }

  throw error;
}
