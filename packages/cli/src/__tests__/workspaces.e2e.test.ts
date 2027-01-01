import { existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { Storage } from '@mklamine/hawkeye-core';
import { GuardStore } from '@mklamine/hawkeye-core/protection';
import { expect, it, vi } from 'vitest';
import { installHooks, uninstallHooks } from '../hook-config.js';
import { inspect } from '../monitor.js';
import { automaticProject, discover, saveCoverage, type Coverage } from '../workspaces.js';
import { sandbox } from './harness.js';

it('checks new repositories before a scan, with separate records and canonical exclusions', () => {
  const box = sandbox();
  try {
    const root = box.project;
    const privatePath = join(root, 'private');
    const scope: Coverage = { mode: 'folder', root, excluded: [privatePath] };
    const store = new GuardStore(box.env.HAWKEYE_HOME);
    saveCoverage(store, scope);
    store.close();
    const run = (cwd: string) =>
      box.cli(
        ['hook-handler', '--source', 'codex', '--event', 'PreToolUse', '--automatic'],
        JSON.stringify({
          session_id: 'test',
          cwd,
          tool_name: 'Bash',
          tool_input: { command: 'rm -rf ~' },
        }),
      );
    for (const name of ['first', 'second', 'private', 'private-copy']) {
      const dir = join(root, name);
      mkdirSync(join(dir, '.git'), { recursive: true });
      mkdirSync(join(dir, 'src'));
      const result = run(join(dir, 'src'));
      if (name === 'private') {
        expect(result.code).toBe(0);
        expect(existsSync(join(dir, '.hawkeye'))).toBe(false);
      } else {
        expect(result.code, result.stderr).toBe(2);
        expect(existsSync(join(dir, '.hawkeye/traces.db'))).toBe(true);
        expect(existsSync(join(dir, 'src/.hawkeye'))).toBe(false);
      }
    }
    symlinkSync(privatePath, join(root, 'alias'));
    expect(run(join(root, 'alias')).code).toBe(0);
    expect(discover(scope).paths).toEqual(
      ['first', 'private-copy', 'second'].map((name) => join(root, name)),
    );
    const outside = join(box.home, 'unrelated');
    mkdirSync(outside);
    expect(run(outside).code).toBe(0);
    const next = new GuardStore(box.env.HAWKEYE_HOME);
    saveCoverage(next, { mode: 'account', root: null, excluded: [privatePath] });
    next.close();
    expect(run(outside).code).toBe(2);
    expect(run(privatePath).code).toBe(0);
  } finally {
    box.remove();
  }
});

/** Enables the checks for the folder of the sandbox, except `private`. */
function covered() {
  const box = sandbox();
  const [shop, hidden] = ['shop', 'private'].map((name) => join(box.project, name)) as [
    string,
    string,
  ];
  for (const dir of [shop, hidden]) mkdirSync(join(dir, '.git'), { recursive: true });
  const open = () => new GuardStore(box.env.HAWKEYE_HOME);
  const store = open();
  saveCoverage(store, { mode: 'folder', root: box.project, excluded: [hidden] });
  store.close();
  /** Claude Code names the folder where the session started, and the one where it is now. */
  const claude = (
    cwd: string,
    {
      from = shop,
      automatic = true,
      id = 'call-1',
      event = 'PreToolUse',
      command = 'rm -rf ~',
    } = {},
  ) => {
    box.env.CLAUDE_PROJECT_DIR = from;
    return box.cli(
      [
        'hook-handler',
        '--source',
        'claude',
        '--event',
        event,
        ...(automatic ? ['--automatic'] : []),
      ],
      JSON.stringify({
        session_id: 'one',
        cwd,
        tool_use_id: id,
        tool_name: 'Bash',
        tool_input: { command },
        permission_mode: 'bypassPermissions',
      }),
    );
  };
  return { box, shop, hidden, open, claude };
}

it('keeps checking a session that moves to an excluded folder, or to one that is gone', () => {
  const { box, shop, hidden, open, claude } = covered();
  try {
    expect(claude(hidden, { from: hidden }).code).toBe(0);
    for (const cwd of [hidden, box.home, join(shop, 'deleted')])
      expect(claude(cwd).code, cwd).toBe(2);
    // The other way round: the private session works in a project that is checked.
    expect(claude(shop, { from: hidden }).code).toBe(2);
    // Without the settings nothing is known to be excluded, and harmless work goes on.
    const store = open();
    saveCoverage(store, null);
    store.close();
    expect(claude(hidden, { from: hidden }).code).toBe(2);
    expect(claude(hidden, { from: hidden, command: 'ls' }).code).toBe(0);
  } finally {
    box.remove();
  }
});

it('counts an action once when the project has its own hooks too', () => {
  const { box, shop, open, claude } = covered();
  try {
    const both = (id: string, event = 'PreToolUse') =>
      [true, false].map((automatic) => claude(shop, { automatic, id, event }).code);
    mkdirSync(join(shop, '.hawkeye'));
    expect(both('first')).toEqual([2, 2]);
    const store = open();
    const entries = () => store.entries({ limit: 50 }).filter((e) => e.kind === 'decision').length;
    expect(entries()).toBe(1);
    expect(store.session('one').denials).toHaveLength(1);
    store.decide(store.approvals('pending')[0]!.id, true, 'once', 'lea');
    expect(both('second')).toEqual([0, 0]);
    expect(entries()).toBe(2);
    // One yes is for one run: the next one asks again.
    expect(both('third')).toEqual([2, 2]);
    store.close();

    both('second', 'PostToolUse');
    const traces = new Storage(join(shop, '.hawkeye', 'traces.db'));
    const session = traces.listSessions();
    const events = session.ok ? traces.getEvents(session.value[0]!.id) : session;
    traces.close();
    expect(events.ok && events.value.filter((e) => e.type === 'command')).toHaveLength(1);
  } finally {
    box.remove();
  }
});

it('still says when a folder left out loses the hooks it had of its own', async () => {
  const { box, shop, hidden, open } = covered();
  for (const name of ['HOME', 'HAWKEYE_HOME', 'HAWKEYE_ORG_POLICY'])
    vi.stubEnv(name, box.env[name]);
  const store = open();
  try {
    installHooks('codex', 'user', { automatic: true });
    const plain = join(box.project, 'private', 'plain');
    for (const dir of [shop, hidden, plain]) {
      mkdirSync(join(dir, '.hawkeye'), { recursive: true });
      store.seen(dir);
    }
    installHooks('claude', 'local', { project: hidden });
    expect(await inspect(store)).toEqual([]);
    uninstallHooks('claude', 'local', hidden);
    expect(await inspect(store)).toEqual([`${hidden}: No agent hook is installed any more`]);
  } finally {
    store.close();
    vi.unstubAllEnvs();
    box.remove();
  }
});

it('takes the rules of the closest prepared folder, never those of the whole collection', () => {
  const { box, shop } = covered();
  vi.stubEnv('HAWKEYE_HOME', box.env.HAWKEYE_HOME);
  try {
    for (const dir of ['shop/api/.hawkeye', 'shop/api/src', 'shop/web', 'loose/deep'])
      mkdirSync(join(box.project, dir), { recursive: true });
    const of = (dir: string) => automaticProject([join(box.project, dir)]);
    expect(of('shop/api/src')).toBe(join(shop, 'api'));
    expect(of('shop/web')).toBe(shop);
    // The sandbox itself has a `.hawkeye`, as a folder of projects can.
    expect(of('loose/deep')).toBe(join(box.project, 'loose'));
  } finally {
    vi.unstubAllEnvs();
    box.remove();
  }
});
