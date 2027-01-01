/** The Mac application: the server it starts on every system, and the real window on a Mac. */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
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
  const started = spawn(process.execPath, [CLI, 'serve', '--native'], {
    cwd,
    env: { ...box.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child = started;
  const ended = once(started, 'exit');
  const lines = createInterface({ input: started.stdout })[Symbol.asyncIterator]();
  const text = (await lines.next()).value ?? '';
  return { started, ended, text, lines };
}

describe('serve --native', () => {
  it('serves the API on pipes without exposing a sign-in URL, and stops on EOF', async () => {
    const { started, ended, text, lines } = await serve();
    expect(JSON.parse(text)).toEqual({ ready: true, project: box.project });
    started.stdin!.write(
      JSON.stringify({ id: 1, method: 'GET', path: '/api/me', body: '', project: '' }) + '\n',
    );
    const frame = JSON.parse((await lines.next()).value);
    expect(frame).toMatchObject({ id: 1, status: 200 });
    expect(JSON.parse(Buffer.from(frame.data, 'base64').toString())).toMatchObject({
      role: 'admin',
    });
    expect(access()).toMatchObject([{ kind: 'browser', app: true }]);
    started.stdin!.end();
    expect((await ended)[0]).toBe(0);
    expect(access()).toEqual([]);
  });

  it('remembers a folder without agent activity and cleans up after a crash', async () => {
    const first = await serve();
    first.started.kill('SIGKILL');
    await first.ended;
    box.cli(['access', 'token', '--name', 'ci']);
    expect(access()).toHaveLength(2);
    const second = await serve({}, box.home);
    expect(JSON.parse(second.text)).toEqual({ ready: true, project: box.project });
    expect(access().filter((a) => !a.app)).toMatchObject([{ name: 'ci' }]);
    second.started.stdin!.end();
    await second.ended;
  });

  it('uses an explicit new folder and forgets it when deleted', async () => {
    const store = new GuardStore(box.env.HAWKEYE_HOME);
    store.seen(box.project);
    store.close();
    const other = join(box.root, 'other');
    mkdirSync(other);
    const first = await serve({}, other);
    expect(JSON.parse(first.text).project).toBe(other);
    first.started.stdin!.end();
    await first.ended;
    rmSync(other, { recursive: true });
    const again = await serve({}, box.home);
    expect(JSON.parse(again.text).project).toBe(box.project);
    again.started.stdin!.end();
    await again.ended;
    expect(existsSync(other)).toBe(false);
  });

  it('opens without a project and answers no agent', async () => {
    rmSync(join(box.project, '.hawkeye'), { recursive: true });
    const { started, ended, text, lines } = await serve(
      { CLAUDE_PROJECT_DIR: undefined },
      box.home,
    );
    expect(JSON.parse(text)).toEqual({ ready: true, project: null });
    started.stdin!.write(
      JSON.stringify({ id: 2, method: 'GET', path: '/api/projects', project: '', body: '' }) + '\n',
    );
    const frame = JSON.parse((await lines.next()).value);
    expect(JSON.parse(Buffer.from(frame.data, 'base64').toString())).toMatchObject({
      machine: true,
      projects: [],
    });
    started.stdin!.end();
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
    expect(text).toContain('<key>HawkeyeNotices</key>');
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

    // From a folder that the system does not know, no notification can be shown: it says why, and
    // opens no window.
    const refused = spawnSync(join(folder, 'Hawkeye.app/Contents/MacOS/Hawkeye'), ['--notify'], {
      input: JSON.stringify({ id: 'x', title: 'Test', body: 'Test', page: '/' }),
      env: { ...box.env, CFFIXED_USER_HOME: box.home },
      timeout: 10000,
      encoding: 'utf8',
    });
    expect(refused.status).toBe(1);
    expect(refused.stderr).toMatch(/Open the Hawkeye application once|Refused|not allowed/);
    expect(refused.stdout).toBe('');

    const fresh = spawnSync(join(folder, 'Hawkeye.app/Contents/MacOS/Hawkeye'), [], {
      env: { ...box.env, CFFIXED_USER_HOME: box.home },
      timeout: 20000,
      encoding: 'utf8',
    });
    expect(fresh.status, fresh.stderr).toBe(0);
    const firstScreen = JSON.parse(fresh.stdout);
    expect(firstScreen[0]).toBe('/projects');
    expect(firstScreen[4]).toContain('Automatic protection');
    expect(firstScreen[4]).toContain('Choose folder');
    expect(existsSync(join(box.home, '.gitignore'))).toBe(false);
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

    // Change only the test bundle's expected digest and re-sign it. Even a valid
    // bundle signature must not let a different runtime start.
    const bundle = join(folder, 'Hawkeye.app');
    const manifest = join(bundle, 'Contents/Resources/Integrity.json');
    const files = JSON.parse(readFileSync(manifest, 'utf8'));
    expect(files[CLI]).toMatch(/^[0-9a-f]{64}$/);
    files[CLI] = '0'.repeat(64);
    writeFileSync(manifest, JSON.stringify(files));
    expect(spawnSync('/usr/bin/codesign', ['--force', '--sign', '-', bundle]).status).toBe(0);
    const blocked = spawnSync(join(bundle, 'Contents/MacOS/Hawkeye'), [], {
      env: { ...box.env, CFFIXED_USER_HOME: box.home },
      timeout: 10000,
      encoding: 'utf8',
    });
    expect(blocked.status).toBe(1);
    expect(blocked.stdout).toContain('Integrity check failed');
    expect(access()).toEqual([]);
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
