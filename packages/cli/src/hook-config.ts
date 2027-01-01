/** Where agents keep their hooks, and the entries Hawkeye adds there. */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { GuardStore } from '@mklamine/hawkeye-core/protection';
import { coverage, covers, saveCoverage, type Coverage } from './workspaces.js';
import { CLI_ENTRY } from './guard.js';
import { refusesAttack } from './hook-check.js';

export type HookTarget = 'claude' | 'codex';
/** `project` is shared through git, `local` is this project on this machine, `user` is every project. */
export type HookScope = 'project' | 'local' | 'user';

interface HookCommand {
  type: 'command';
  command: string;
  timeout?: number;
  onFailure?: 'block';
}
interface HookEntry {
  matcher?: string;
  hooks: HookCommand[];
}
export type HookConfig = Record<string, HookEntry[]>;

const CLAUDE_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionDenied',
  'ConfigChange',
  'SubagentStart',
  'SubagentStop',
  'Stop',
  'StopFailure',
  'SessionEnd',
];
const CODEX_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'SubagentStart',
];

export function hookFile(target: HookTarget, scope: HookScope, project = process.cwd()): string {
  if (target === 'codex')
    return scope === 'user'
      ? join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'hooks.json')
      : join(project, '.codex', 'hooks.json');
  if (scope === 'user')
    return join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'settings.json');
  return join(project, '.claude', scope === 'local' ? 'settings.local.json' : 'settings.json');
}

/**
 * Homebrew keeps Node in a versioned folder that disappears on upgrade, which would break every
 * installed hook. Prefer the unversioned link next to it.
 */
export function getStableNodePath(
  execPath: string = process.execPath,
  exists: (path: string) => boolean = existsSync,
): string {
  const match = execPath.match(/^(.*)\/Cellar\/(node(?:@\d+)?)\/[^/]+\/bin\/node$/);
  if (!match) return execPath;
  const stablePath = `${match[1]}/opt/${match[2]}/bin/node`;
  return exists(stablePath) ? stablePath : execPath;
}

function shellQuote(value: string): string {
  return /^[A-Za-z0-9_./:-]+$/.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * The absolute path cannot be replaced by another program placed earlier in PATH. A file shared
 * through git needs the plain name, because other machines have other paths. The name is only used
 * if it protects: an older Hawkeye in PATH would check much less.
 */
export function hookProgram(scope: HookScope): string {
  return scope === 'project' && refusesAttack('hawkeye')
    ? 'hawkeye'
    : `${shellQuote(getStableNodePath())} ${shellQuote(CLI_ENTRY)}`;
}

export function buildHookConfig(
  target: HookTarget,
  program: string,
  options: { automatic?: boolean; guardrailsOnly?: boolean } = {},
): HookConfig {
  const events = options.guardrailsOnly
    ? ['PreToolUse', ...(target === 'claude' ? ['ConfigChange'] : [])]
    : target === 'claude'
      ? CLAUDE_EVENTS
      : CODEX_EVENTS;
  return Object.fromEntries(
    events.map((event) => [
      event,
      [
        {
          hooks: [
            {
              type: 'command',
              command: `${program} hook-handler --source ${target} --event ${event}${options.automatic ? ' --automatic' : ''}`,
              ...(event === 'PreToolUse' ? { timeout: 30 } : {}),
              // Without this, Claude Code runs the tool when the hook cannot start or times out.
              // Codex has no equivalent.
              ...(event === 'PreToolUse' && target === 'claude' ? { onFailure: 'block' } : {}),
            },
          ],
        } satisfies HookEntry,
      ],
    ]),
  );
}

type Settings = Record<string, unknown> & { hooks?: Record<string, HookEntry[]> };

/** Refuses a damaged file: writing it back would delete the settings of the user. */
export function readSettings(file: string): Settings {
  if (!existsSync(file)) return {};
  const text = readFileSync(file, 'utf8');
  if (!text.trim()) return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`${file} is not valid JSON, fix it first (${(error as Error).message})`, {
      cause: error,
    });
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error(`${file} does not hold a JSON object`);
  return value as Settings;
}

export function writeSettings(file: string, settings: Settings): void {
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.hawkeye-tmp`;
  writeFileSync(temporary, `${JSON.stringify(settings, null, 2)}\n`);
  renameSync(temporary, file);
}

const isOurs = (hook: { command?: unknown }): boolean =>
  /\bhook-handler --source (claude|codex) --event\b/.test(String(hook.command ?? ''));

/** Takes out the hooks of Hawkeye and leaves the others, even inside the same group. */
export function removeHooks(settings: Settings): number {
  let removed = 0;
  for (const [event, entries] of Object.entries(settings.hooks ?? {})) {
    const kept = entries.flatMap((entry) => {
      const others = (entry.hooks ?? []).filter((hook) => !isOurs(hook));
      const mine = (entry.hooks ?? []).length - others.length;
      removed += mine;
      return mine > 0 && others.length === 0 ? [] : [{ ...entry, hooks: others }];
    });
    if (kept.length > 0) settings.hooks![event] = kept;
    else delete settings.hooks![event];
  }
  if (settings.hooks && Object.keys(settings.hooks).length === 0) delete settings.hooks;
  return removed;
}

export function installHooks(
  target: HookTarget,
  scope: HookScope,
  options: { automatic?: boolean; guardrailsOnly?: boolean; project?: string } = {},
): string {
  const file = hookFile(target, scope, options.project);
  const settings = readSettings(file);
  removeHooks(settings);
  const hooks = (settings.hooks ??= {});
  const added = buildHookConfig(target, hookProgram(scope), options);
  for (const [event, entries] of Object.entries(added))
    hooks[event] = [...(hooks[event] ?? []), ...entries];
  writeSettings(file, settings);
  return file;
}

/** `null` when there is no such file. The hooks of others stay. */
export function uninstallHooks(
  target: HookTarget,
  scope: HookScope,
  project?: string,
): { file: string; removed: number } | null {
  const file = hookFile(target, scope, project);
  if (!existsSync(file)) return null;
  const settings = readSettings(file);
  const removed = removeHooks(settings);
  if (removed > 0) writeSettings(file, settings);
  return { file, removed };
}

/** Older versions wrote a block in `.codex/config.toml` that names tools that no longer exist. */
export function removeOldCodexBlock(project = process.cwd()): string | null {
  const file = join(project, '.codex', 'config.toml');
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

export interface HookState {
  target: HookTarget;
  scope: HookScope;
  file: string;
  /** Checked before tools run. */
  guards: boolean;
  /** The agent refuses the tool when the hook itself fails. */
  failsClosed: boolean;
  records: boolean;
  /** The program that will run, to check that it exists. */
  command: string;
  problem: string | null;
}

/** Every hook file that exists for this project, with what it really covers. */
export function hookStates(project = process.cwd(), raw = false): HookState[] {
  const states: HookState[] = [];
  for (const [target, scope] of [
    ['claude', 'user'],
    ['claude', 'project'],
    ['claude', 'local'],
    ['codex', 'user'],
    ['codex', 'project'],
  ] as const) {
    const file = hookFile(target, scope, project);
    if (!existsSync(file)) continue;
    const state: HookState = {
      target,
      scope,
      file,
      guards: false,
      failsClosed: false,
      records: false,
      command: '',
      problem: null,
    };
    try {
      const settings = readSettings(file);
      const find = (event: string): HookCommand | undefined =>
        settings.hooks?.[event]?.flatMap((entry) => entry.hooks ?? []).find(isOurs);
      const before = find('PreToolUse');
      state.guards = before !== undefined;
      state.failsClosed = before?.onFailure === 'block';
      state.records = find('PostToolUse') !== undefined;
      state.command = before?.command ?? '';
      if (!raw && scope === 'user' && state.command.endsWith(' --automatic')) {
        const store = new GuardStore();
        try {
          const chosen = coverage(store);
          if (chosen && !covers(chosen, project)) continue;
          if (!chosen)
            state.problem =
              'The choice of folders is missing, so every project is checked. Choose again in Projects';
        } finally {
          store.close();
        }
      }
      if (settings.disableAllHooks === true) state.problem = 'disableAllHooks is on';
    } catch (error) {
      state.problem = (error as Error).message;
    }
    states.push(state);
  }
  return states;
}

// Validate both destinations before writing. Restore only Hawkeye's changes if a later step fails.
export function configureAutomatic(
  store: GuardStore,
  project: string,
  next: Coverage | null,
): void {
  const account = hookStates(project, true).filter((state) => state.scope === 'user');
  const issue = account.find((state) => state.problem);
  if (issue) throw new Error(issue.problem!);
  const changed: { file: string; before: Settings }[] = [];
  try {
    for (const target of ['claude', 'codex'] as const) {
      const file = hookFile(target, 'user');
      const automatic = account.find((s) => s.target === target)?.command.endsWith(' --automatic');
      if (!next && !automatic) continue;
      const before = readSettings(file);
      if (next) installHooks(target, 'user', { automatic: true });
      else uninstallHooks(target, 'user');
      changed.push({ file, before });
    }
    saveCoverage(store, next);
  } catch (error) {
    for (const { file, before } of changed.reverse()) writeSettings(file, before);
    throw error;
  }
}
