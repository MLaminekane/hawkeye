/** hawkeye hooks install | status | uninstall | print */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import chalk from 'chalk';
import { Command, Option } from 'commander';
import {
  buildHookConfig,
  hookFile,
  hookProgram,
  hookStates,
  installHooks,
  readSettings,
  removeHooks,
  writeSettings,
  type HookScope,
  type HookTarget,
} from '../hook-config.js';

interface Options {
  target: 'claude' | 'codex' | 'all';
  scope: HookScope;
  local?: boolean;
  guardrailsOnly?: boolean;
}

const targetOption = (): Option =>
  new Option('--target <target>', 'agent to configure')
    .choices(['claude', 'codex', 'all'])
    .default('all');
const scopeOption = (): Option =>
  new Option('--scope <scope>', 'project (shared through git), local, or user (every project)')
    .choices(['project', 'local', 'user'])
    .default('project');

const targets = ({ target }: Options): HookTarget[] =>
  target === 'all' ? ['claude', 'codex'] : [target];

function attempt(action: () => void): void {
  try {
    action();
  } catch (error) {
    console.error(chalk.red(`  ${(error as Error).message}`));
    process.exitCode = 1;
  }
}

/** Older versions wrote a block in `.codex/config.toml` that names tools that no longer exist. */
function removeOldCodexBlock(): string | null {
  const file = join(process.cwd(), '.codex', 'config.toml');
  if (!existsSync(file)) return null;
  const content = readFileSync(file, 'utf8');
  const next = content.replace(
    /\n?# >>> hawkeye codex integration >>>[\s\S]*?# <<< hawkeye codex integration <<<\n?/,
    '\n',
  );
  if (next === content) return null;
  writeFileSync(file, next.trim() ? `${next.trim()}\n` : '');
  return file;
}

const install = new Command('install')
  .description('check every tool call before it runs, and record it')
  .addOption(targetOption())
  .addOption(scopeOption())
  .option('--local', 'same as --scope local')
  .option('--guardrails-only', 'check tool calls without recording sessions')
  .action((options: Options) =>
    attempt(() => {
      const scope = options.local ? 'local' : options.scope;
      console.log('');
      for (const target of targets(options)) {
        const file = installHooks(target, scope, options);
        console.log(`  ${chalk.green('●')} ${target}: ${chalk.cyan(file)}`);
      }
      const cleaned = options.target !== 'claude' ? removeOldCodexBlock() : null;
      if (cleaned) {
        console.log(chalk.dim(`  Old Hawkeye block removed from ${cleaned}.`));
        console.log(chalk.dim('  For the MCP tools: codex mcp add hawkeye -- hawkeye mcp'));
      }
      console.log('');
      console.log('  Restart the agent, then check with `hawkeye doctor`.');
      if (options.target !== 'claude')
        console.log(
          chalk.yellow('  Codex runs a hook only after you trust it: type /hooks in Codex.'),
        );
      console.log('');
    }),
  );

const uninstall = new Command('uninstall')
  .description('remove the hooks of Hawkeye and keep the others')
  .addOption(targetOption())
  .addOption(scopeOption())
  .option('--local', 'same as --scope local')
  .action((options: Options) =>
    attempt(() => {
      for (const target of targets(options)) {
        const file = hookFile(target, options.local ? 'local' : options.scope);
        if (!existsSync(file)) continue;
        const settings = readSettings(file);
        const removed = removeHooks(settings);
        if (removed > 0) writeSettings(file, settings);
        console.log(`  ${target}: ${removed} hooks removed from ${chalk.cyan(file)}`);
      }
      if (options.target !== 'claude') removeOldCodexBlock();
    }),
  );

const status = new Command('status')
  .description('show which hooks are installed for this project')
  .option('--json', 'print JSON')
  .action(({ json }: { json?: boolean }) => {
    const states = hookStates();
    if (json) {
      console.log(JSON.stringify(states, null, 2));
      return;
    }
    console.log('');
    for (const target of ['claude', 'codex'] as const) {
      const active = states.filter((s) => s.target === target && (s.guards || s.problem));
      if (active.length === 0) console.log(`  ${chalk.dim('○')} ${target}: not installed`);
      for (const state of active) {
        const details = [
          state.guards ? 'checks before' : null,
          state.records ? 'records after' : null,
          state.guards && target === 'claude' && !state.failsClosed
            ? chalk.yellow('tools run if the hook fails, reinstall')
            : null,
          state.problem ? chalk.red(state.problem) : null,
        ].filter(Boolean);
        const dot = state.problem ? chalk.red('●') : chalk.green('●');
        console.log(`  ${dot} ${target} (${state.scope}): ${details.join(', ')}`);
      }
    }
    console.log('');
  });

const print = new Command('print')
  .description('print the hooks as JSON, for managed settings pushed by an administrator')
  .addOption(targetOption().default('claude').choices(['claude', 'codex']))
  .option('--program <command>', 'how to start hawkeye on the target machines', undefined)
  .action(({ target, program }: { target: HookTarget; program?: string }) => {
    const hooks = buildHookConfig(target, program ?? hookProgram('project'));
    console.log(JSON.stringify({ hooks }, null, 2));
  });

export const hooksCommand = new Command('hooks')
  .description('connect Hawkeye to Claude Code and Codex')
  .addCommand(install)
  .addCommand(print)
  .addCommand(status)
  .addCommand(uninstall);
