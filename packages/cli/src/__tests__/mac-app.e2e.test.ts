/** The Mac application: the server it starts on every system, and the real window on a Mac. */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GuardStore } from '@mklamine/hawkeye-core/protection';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listAccess } from '../server/access.js';
import { CLI, sandbox, type Sandbox } from './harness.js';

// The built one: the application starts the file next to it.
const { appState, infoPlist, installApp, removeApp } = (await import(
  join(import.meta.dirname, '../../dist/mac-app.js')
)) as typeof import('../mac-app.js');

let box: Sandbox;
let child: ChildProcess | null = null;
beforeEach(() => {
  box = sandbox();
});
afterEach(() => {
  child?.kill('SIGKILL');
  child = null;
  box.remove();
});

const access = () => {
  const store = new GuardStore(box.env.HAWKEYE_HOME);
  const list = listAccess(store);
  store.close();
  return list;
};

/** What the application does, without its window. */
async function serve(env: NodeJS.ProcessEnv = {}, cwd = box.project) {
  const started = spawn(process.execPath, [CLI, 'serve', '--app'], {
    cwd,
    env: { ...box.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child = started;
  const ended = once(started, 'exit');
  let text = '';
  for await (const chunk of started.stdout) {
    text += chunk;
    if (text.includes('\n')) break;
  }
  return { started, ended, text };
}

describe('serve --app', () => {
  it('gives its link to the one who started it, and stops with it', async () => {
    const { started, ended, text } = await serve();
    const { url } = JSON.parse(text) as { url: string };
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/login\?code=/);
    const answer = await fetch(url, { redirect: 'manual' });
    const cookie = answer.headers.get('set-cookie')!.split(';')[0]!;
    const me = await fetch(new URL('/api/me', url), { headers: { cookie } });
    expect(await me.json()).toMatchObject({ role: 'admin' });
    expect(access()).toMatchObject([{ kind: 'browser', app: true }]);

    started.stdin!.end();
    expect((await ended)[0]).toBe(0);
    expect(access()).toEqual([]);
  });

  it('ends what a crash left behind, and nothing else', async () => {
    const first = await serve();
    const { url } = JSON.parse(first.text) as { url: string };
    await fetch(url, { redirect: 'manual' });
    first.started.kill('SIGKILL');
    await first.ended;
    box.cli(['access', 'token', '--name', 'ci']);
    expect(access()).toHaveLength(2);
    const second = await serve();
    expect(access()).toMatchObject([{ name: 'ci' }]);
    second.started.stdin!.end();
    await second.ended;
  });

  it('asks for a project when there is none, and answers no agent', async () => {
    rmSync(join(box.project, '.hawkeye'), { recursive: true });
    const { ended, text } = await serve({ CLAUDE_PROJECT_DIR: undefined }, box.home);
    expect(JSON.parse(text)).toEqual({ noProject: true });
    await ended;
    const agent = await serve({ CLAUDECODE: '1' });
    expect(agent.text).toBe('');
    expect((await agent.ended)[0]).toBe(1);
  });
});

describe('the settings of the application', () => {
  it('keeps only whole folders of PATH, and writes them safely', () => {
    const text = infoPlist('1.0.0', { PATH: '/usr/bin::.:/a&b:/p/node_modules/.bin:/opt/x' });
    expect(text).toContain('<key>HawkeyePath</key><string>/usr/bin:/a&amp;b:/opt/x</string>');
    expect(text).not.toContain('HawkeyeHome');
  });
});

describe.skipIf(!appState().compiler)('the window', () => {
  it('is made, shows the dashboard, and leaves nothing running', async () => {
    const folder = join(box.root, 'Applications');
    const before = process.env.HAWKEYE_HOME;
    process.env.HAWKEYE_HOME = box.env.HAWKEYE_HOME;
    try {
      await installApp(folder, ['-D', 'SELFTEST']);
    } finally {
      if (before === undefined) delete process.env.HAWKEYE_HOME;
      else process.env.HAWKEYE_HOME = before;
    }
    expect(readdirSync(folder)).toEqual(['Hawkeye.app']);
    expect(appState(folder)).toMatchObject({ installed: true, outdated: false });
    expect(spawnSync('codesign', ['--verify', join(folder, 'Hawkeye.app')]).status).toBe(0);

    // The last project is the one it opens: it starts from the home folder.
    const store = new GuardStore(box.env.HAWKEYE_HOME);
    store.seen(box.project);
    store.close();
    // The system reads a setting given this way as one that was kept the last time.
    const remembered = ['-hawkeye-theme', 'light'];
    const run = spawn(join(folder, 'Hawkeye.app/Contents/MacOS/Hawkeye'), remembered, {
      env: { ...box.env, CFFIXED_USER_HOME: box.home },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    child = run;
    let text = '';
    run.stdout.on('data', (chunk) => (text += chunk));
    expect((await once(run, 'exit'))[0], text).toBe(0);
    const [path, title, cookie, theme, page] = JSON.parse(text) as string[];
    expect({ path, title, cookie, theme }).toEqual({
      path: '/',
      title: 'Hawkeye',
      cookie: '',
      theme: 'light',
    });
    expect(page).toContain('Freeze changes');
    await expect.poll(access, { timeout: 5000 }).toEqual([]);
  }, 120_000);

  it('never replaces or removes another application with the same name', async () => {
    const contents = join(box.root, 'Hawkeye.app/Contents');
    mkdirSync(contents, { recursive: true });
    writeFileSync(join(contents, 'Info.plist'), '<string>com.example.other</string>');
    await expect(installApp(box.root)).rejects.toThrow('another application');
    expect(removeApp(box.root)).toBe(false);
    expect(readFileSync(join(contents, 'Info.plist'), 'utf8')).toContain('com.example.other');
    expect(existsSync(contents)).toBe(true);
  });
});
