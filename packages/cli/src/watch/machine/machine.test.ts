import { spawn } from 'node:child_process';
import { appendFileSync, chmodSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GuardStore } from '@mklamine/hawkeye-core/protection';
import { CLI_ENTRY } from '../../guard.js';
import { accept, close, forget, incidents, known, MOST_OPEN, pause, raise } from './incidents.js';
import { beat, watchState } from './index.js';
import {
  identify,
  judge,
  judgeAgent,
  placeOf,
  startedBy,
  type Ancestor,
  type Program,
} from './programs.js';
import { callers, detect, type Seen, type Signal, type Snapshot } from './signals.js';
import {
  processes,
  readLogins,
  readLsof,
  readNames,
  readNetstat,
  readProcesses,
  readPrograms,
  readSs,
  type Connection,
  type Process,
} from './sources.js';
import { readHit, WebLogs, WebWindow } from './web.js';

const START = 'Mon Dec 28 10:00:00 2026';
const proc = (pid: number, ppid: number, path: string, more: Partial<Process> = {}): Process => ({
  pid,
  ppid,
  user: 'lea',
  started: START,
  name: path.replace(/^.*\//, ''),
  path,
  ...more,
});
const to = (pid: number | null, host: string, port: number, from = 50_000): Connection => ({
  pid,
  local: { host: '192.168.1.5', port: from },
  remote: { host, port },
  state: 'ESTABLISHED',
});
const listen = (pid: number, port: number, host = '*'): Connection => ({
  pid,
  local: { host, port },
  remote: null,
  state: 'LISTEN',
});
const isLocal = (host: string): boolean => /^127\.|^::1$|^192\.168\.1\.5$|^\*$/.test(host);
const NEVER: Seen = { ports: null, startup: null };
const run = (change: Partial<Snapshot>, seen: Seen = NEVER) =>
  detect({ processes: [], connections: [], startup: null, logins: null, ...change }, seen, isLocal);
const names = (signals: Signal[]): string[] => signals.map((s) => `${s.severity} ${s.rule}`);

describe('what the system prints', () => {
  it('reads processes, with spaces in a name and a dash before a login shell', () => {
    const text = `    1     0 root             Mon Dec 21 20:23:25 2026     /sbin/launchd
  812   1 lea   Mon Dec 21 20:24:00 2026     /Applications/T3 Code (Beta).app/Contents/MacOS/T3 Code (Beta)
  900   812 lea Mon Dec  7 08:00:01 2026     -zsh\n`;
    expect(readProcesses(text)).toMatchObject([
      { pid: 1, user: 'root', name: 'launchd' },
      { pid: 812, name: 'T3 Code (Beta)' },
      { pid: 900, ppid: 812, name: 'zsh', started: 'Mon Dec 7 08:00:01 2026' },
    ]);
    expect(readNames('  812 T3 Code (Beta)  \n 900 zsh\n').get(812)).toBe('T3 Code (Beta)');
    expect(readPrograms('p9\nftxt\nn/bin/zsh\nftxt\nn/usr/lib/dyld\n').get(9)).toBe('/bin/zsh');
  });

  it('reads the three lists of connections', () => {
    expect(
      readNetstat(
        `tcp4       0      0  10.0.0.2.61582        93.184.216.34.443        ESTABLISHED        70488         1410  373248  146988 Google Chrome He:74883  00102 00000008 0000000000fe4cb7 00000080 04000900      2      0 000000
tcp46      0      0  *.3000                 *.*                    LISTEN                 0            0  131072  131072    node:654    00100 00000006 000000000000170b 00000001 00000800      1      0 000000`,
      ),
    ).toEqual([
      {
        pid: 74883,
        local: { host: '10.0.0.2', port: 61582 },
        remote: { host: '93.184.216.34', port: 443 },
        state: 'ESTABLISHED',
      },
      { pid: 654, local: { host: '*', port: 3000 }, remote: null, state: 'LISTEN' },
    ]);
    expect(
      readLsof('p7\nf3\nn[::1]:4242->[::1]:5000\nTST=CLOSE_WAIT\nTQR=0\nf4\nn*:80\nTST=LISTEN\n'),
    ).toEqual([
      {
        pid: 7,
        local: { host: '::1', port: 4242 },
        remote: { host: '::1', port: 5000 },
        state: 'CLOSE_WAIT',
      },
      { pid: 7, local: { host: '*', port: 80 }, remote: null, state: 'LISTEN' },
    ]);
    const ss = readSs(
      `ESTAB 0 0 10.0.0.2:50000 203.0.113.9:4444 users:(("sh",pid=41,fd=3),("python3",pid=40,fd=3))
LISTEN 0 128 [::]:22 [::]:*`,
    );
    expect(ss.map((c) => [c.pid, c.state, c.local.port])).toEqual([
      [41, 'ESTABLISHED', 50000],
      [40, 'ESTABLISHED', 50000],
      [null, 'LISTEN', 22],
    ]);
  });

  it('reads SSH logins of macOS and Linux', () => {
    const line = JSON.stringify({
      timestamp: '2026-12-28 10:00:00.000000+0100',
      eventMessage: 'Failed password for invalid user admin from 203.0.113.9 port 5022 ssh2',
    });
    expect(
      readLogins(`${line}\nAccepted publickey for lea from 10.0.0.9 port 1 ssh2: ED25519\nnoise`),
    ).toMatchObject([
      { ok: false, user: 'admin', from: '203.0.113.9', time: Date.parse('2026-12-28T09:00:00Z') },
      { ok: true, user: 'lea', from: '10.0.0.9' },
    ]);
  });
});

describe('behaviours', () => {
  const nginx = proc(10, 1, '/opt/homebrew/bin/nginx');

  it('sees a shell opened by a server, and not one opened by a terminal or by node', () => {
    expect(names(run({ processes: [nginx, proc(11, 10, '/bin/sh')] }).signals)).toEqual([
      'high service-shell',
    ]);
    const usual = [
      proc(20, 1, '/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal'),
      proc(21, 20, '/bin/zsh'),
      proc(22, 21, '/opt/homebrew/bin/node'),
      proc(23, 22, '/bin/sh'),
    ];
    expect(run({ processes: usual }).signals).toEqual([]);
  });

  it('sees a shell that holds a connection, or that netcat feeds', () => {
    const shell = proc(30, 1, '/bin/sh');
    const [found] = run({
      processes: [shell],
      connections: [to(30, '203.0.113.9', 4444)],
    }).signals;
    expect(found).toMatchObject({
      rule: 'shell-network',
      severity: 'critical',
      process: { pid: 30 },
    });
    const nc = proc(40, 1, '/usr/bin/nc');
    const connected = { connections: [to(40, '203.0.113.9', 4444)] };
    expect(names(run({ processes: [nc, proc(41, 40, '/bin/sh')], ...connected }).signals)).toEqual([
      'critical shell-network',
    ]);
    // Typed by hand, to test a port.
    expect(run({ processes: [proc(39, 1, '/bin/zsh'), nc], ...connected }).signals).toEqual([]);
    // To this machine itself.
    expect(run({ processes: [shell], connections: [to(30, '127.0.0.1', 80)] }).signals).toEqual([]);
  });

  it('sees a program of a temporary folder that calls out', () => {
    const found = run({
      processes: [proc(50, 1, '/private/tmp/.x/update')],
      connections: [to(50, '203.0.113.9', 443)],
    }).signals;
    expect(names(found)).toEqual(['high temp-network']);
  });

  it('sees a sweep of the local network, and not a browser', () => {
    const many = (hosts: (i: number) => string) =>
      run({
        processes: [proc(60, 1, '/opt/x/tool')],
        connections: Array.from({ length: 40 }, (_, i) => to(60, hosts(i), 445, 50_000 + i)),
      }).signals;
    expect(names(many((i) => `10.0.0.${i + 1}`))).toEqual(['high internal-scan']);
    expect(many((i) => `93.184.216.${i + 1}`)).toEqual([]);
  });

  it('calls a port new only when it looked before', () => {
    const state = { processes: [proc(70, 1, '/opt/x/api')], connections: [listen(70, 3000)] };
    const first = run(state);
    expect(first.signals).toEqual([]);
    expect(run(state, first.seen).signals).toEqual([]);
    const next = {
      ...state,
      connections: [listen(70, 3000), listen(70, 4000), listen(70, 5000, '127.0.0.1')],
    };
    expect(names(run(next, first.seen).signals)).toEqual(['low new-port']);
    // A shell that waits for visitors is strange, also on the first reading.
    expect(
      names(
        run({ processes: [proc(71, 1, '/usr/bin/nc')], connections: [listen(71, 60_123)] }).signals,
      ),
    ).toEqual(['high new-port']);
  });

  it('sees one address that holds many connections to a port of this machine', () => {
    const connections = [
      listen(80, 443),
      ...Array.from({ length: 60 }, (_, i) => to(80, '203.0.113.9', 10_000 + i, 443)),
    ];
    expect(
      names(run({ connections }, { ports: ['unknown program 443'], startup: null }).signals),
    ).toEqual(['medium many-connections']);
  });

  it('sees what starts by itself and who may enter', () => {
    const before = { '/L/a.plist': 'aa', '/h/.ssh/authorized_keys': 'k1' };
    const { signals } = run(
      { startup: { '/L/a.plist': 'aa', '/L/b.plist': 'bb', '/h/.ssh/authorized_keys': 'k2' } },
      { ports: null, startup: before },
    );
    expect(signals.map((s) => `${s.severity} ${s.title}`)).toEqual([
      'medium /L/b.plist is new',
      'high /h/.ssh/authorized_keys was changed',
    ]);
    // A source that failed is not a machine that lost its files.
    expect(run({ startup: null }, { ports: null, startup: before }).seen.startup).toEqual(before);
  });

  it('sees guessed passwords, and the one that worked', () => {
    const tries = (n: number, ok: boolean) =>
      Array.from({ length: n }, (_, i) => ({ time: i, ok, user: 'root', from: '203.0.113.9' }));
    expect(names(run({ logins: tries(12, false) }).signals)).toEqual(['medium login-guess']);
    expect(
      names(run({ logins: [...tries(6, false), { ...tries(1, true)[0]!, time: 9 }] }).signals),
    ).toEqual(['critical login-after-failures']);
    // A typing mistake.
    expect(
      run({ logins: [...tries(2, false), { ...tries(1, true)[0]!, time: 9 }] }).signals,
    ).toEqual([]);
  });

  it('counts who talks outside, without an address', () => {
    const list = callers(
      {
        processes: [proc(90, 1, '/opt/x/app')],
        connections: [
          to(90, '203.0.113.9', 443),
          to(90, '203.0.113.8', 443),
          to(90, '127.0.0.1', 1),
        ],
        startup: null,
        logins: null,
      },
      isLocal,
    );
    expect(list).toEqual([{ name: 'app', path: '/opt/x/app', hosts: 2, ports: [443] }]);
  });
});

describe('website', () => {
  const line = (ip: string, path: string, status = 200, bytes = 1000, second = 0) =>
    `${ip} - - [28/Dec/2026:10:00:${String(second).padStart(2, '0')} +0000] "GET ${path} HTTP/1.1" ${status} ${bytes} "-" "test"`;
  const now = Date.parse('2026-12-28T10:00:30Z');
  const read = (lines: string[]): string[] => {
    const window = new WebWindow();
    for (const l of lines) window.add(readHit(l)!);
    return names(window.signals(now)).sort();
  };

  it('reads the common and combined formats', () => {
    expect(readHit(line('203.0.113.9', '/a?b=1', 404, 12))).toMatchObject({
      ip: '203.0.113.9',
      path: '/a?b=1',
      status: 404,
      bytes: 12,
      agent: 'test',
    });
    expect(
      readHit('10.0.0.1 - lea [28/Dec/2026:10:00:00 +0100] "GET / HTTP/1.0" 200 -')?.bytes,
    ).toBe(0);
    expect(readHit('{"json": true}')).toBeNull();
  });

  it('does not worry about an ordinary visit', () => {
    const visit = Array.from({ length: 30 }, (_, i) => line('203.0.113.1', `/article/${i}`));
    const files = Array.from({ length: 400 }, (_, i) => line('203.0.113.1', `/static/${i}.js`));
    expect(read([...visit, ...files, line('203.0.113.1', '/favicon.ico', 404)])).toEqual([]);
  });

  it('sees a robot, a search for forgotten files, attacks and guesses', () => {
    expect(read(Array.from({ length: 200 }, (_, i) => line('203.0.113.2', `/p/${i}`)))).toEqual([
      'medium web-scraping',
    ]);
    const hunted = ['/.env', '/.git/config', '/wp-login.php', '/phpmyadmin/', '/backup.zip'];
    expect(read(hunted.map((p) => line('203.0.113.3', p, 404)))).toEqual(['medium web-probe']);
    const attacks = [
      '/?id=1%20UNION%20SELECT%20x',
      '/..%2f..%2fetc/passwd',
      '/?q=$%7Bjndi:ldap://x%7D',
    ];
    expect(read(attacks.map((p) => line('203.0.113.4', p, 400)))).toEqual(['medium web-attack']);
    expect(read(Array.from({ length: 25 }, () => line('203.0.113.5', '/login', 401)))).toEqual([
      'medium web-guess',
    ]);
  });

  it('raises an alarm for a private file that was given, not for a site that says yes to all', () => {
    expect(read([line('203.0.113.6', '/.env', 200, 321)])).toEqual(['critical web-leak']);
    expect(
      read([line('203.0.113.6', '/anything', 200, 4000), line('203.0.113.6', '/.env', 200, 4000)]),
    ).toEqual([]);
  });

  it('follows a log that is replaced, and says when it cannot read one', () => {
    const root = mkdtempSync(join(tmpdir(), 'hawkeye-web-'));
    const file = join(root, 'access.log');
    const logs = new WebLogs();
    writeFileSync(file, `${line('203.0.113.6', '/.env', 200, 321)}\n`);
    logs.read([file]);
    expect(logs.window.signals(now)).toEqual([]);
    appendFileSync(file, line('203.0.113.7', '/.env', 200, 321).slice(0, 20));
    logs.read([file]);
    appendFileSync(file, `${line('203.0.113.7', '/.env', 200, 321).slice(20)}\n`);
    expect(logs.read([file]).source.state).toBe('ok');
    expect(logs.window.signals(now).map((s) => s.key)).toEqual(['203.0.113.7']);
    renameSync(file, `${file}.1`);
    writeFileSync(file, `${line('203.0.113.8', '/.git/config', 200, 99)}\n`);
    logs.read([file]);
    expect(logs.window.signals(now).map((s) => s.key)).toContain('203.0.113.8');
    expect(logs.read([join(root, 'gone.log')]).source.state).toBe('failed');
    rmSync(root, { recursive: true });
  });
});

describe('programs', () => {
  const HOME = '/Users/lea';
  const program = (path: string, more: Partial<Program> = {}): Program => ({
    path,
    name: path.replace(/^.*\//, ''),
    maker: 'none',
    by: null,
    place: placeOf(path, HOME),
    startsAlone: false,
    outside: false,
    shown: null,
    rights: [],
    running: null,
    ...more,
  });
  const verdict = (path: string, more?: Partial<Program>) => judge(program(path, more)).verdict;

  it('finds several signs together, and explains each of them', () => {
    const found = judge(program(`${HOME}/.sysupd/helper`, { startsAlone: true, outside: true }));
    expect(found.verdict).toBe('suspicious');
    expect(found.reasons.join(' ')).toMatch(
      /not identified.*hidden folder.*starts by itself.*connected/,
    );
    expect(verdict('/private/tmp/x', { outside: true })).toBe('suspicious');
    expect(verdict(`${HOME}/Downloads/x`, { rights: ['record the screen'] })).toBe('suspicious');
  });

  it('finds a program that borrows the name or the place of the system', () => {
    expect(verdict('/Applications/x/Finder')).toBe('suspicious');
    expect(verdict('/Applications/x/com.apple.update', { maker: 'identified' })).toBe('suspicious');
    expect(verdict('/opt/x/run', { shown: '/usr/sbin/cron' })).toBe('suspicious');
    expect(verdict('/Applications/Safari.app/Contents/MacOS/Safari', { maker: 'apple' })).toBe(
      'fine',
    );
  });

  it('leaves the tools of a developer alone', () => {
    for (const path of [
      '/opt/homebrew/Cellar/node/26/bin/node',
      `${HOME}/.nvm/versions/node/v26/bin/node`,
      `${HOME}/.cargo/bin/rg`,
      `${HOME}/work/shop/node_modules/.bin/esbuild`,
      `${HOME}/work/shop/target/debug/shop`,
    ])
      expect(verdict(path, { outside: true })).toBe('unsigned');
    const place = `${HOME}/Library/Application Support/App/run`;
    expect(verdict(place, { maker: 'identified', outside: true, startsAlone: true })).toBe('fine');
  });

  it('says that it could not look, without trusting a program for it', () => {
    const at = '/Library/PrivilegedHelperTools/com.maker.socket';
    const helper = judge(program(at, { maker: 'unread', startsAlone: true }));
    expect(helper.verdict).toBe('look');
    expect(helper.reasons.join(' ')).toMatch(/could not be checked/);
    expect(helper.reasons.join(' ')).not.toMatch(/nobody signed/);
    // Refusing to be read must not make a program look better.
    expect(verdict(`${HOME}/.sysupd/helper`, { maker: 'unread', outside: true })).toBe(
      'suspicious',
    );
  });

  it.skipIf(process.platform !== 'darwin' || process.getuid?.() === 0)(
    'tells apart a file nobody signed, one it may not read, and itself',
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'hawkeye-maker-'));
      const file = join(root, 'tool');
      writeFileSync(file, '#!/bin/sh\n', { mode: 0o755 });
      expect(await identify(file)).toEqual({ maker: 'none', by: null });
      chmodSync(file, 0o111);
      expect(await identify(file)).toEqual({ maker: 'unread', by: null });
      expect(await identify(CLI_ENTRY)).toEqual({ maker: 'identified', by: 'Hawkeye' });
      rmSync(root, { recursive: true });
    },
  );

  it('finds the script behind a shell in a startup item', () => {
    expect(startedBy({ ProgramArguments: ['/bin/sh', '/etc/hosts'] })).toBe('/etc/hosts');
    expect(startedBy({ ProgramArguments: ['/bin/sh', '-c', 'x'] })).toBe('/bin/sh');
    expect(startedBy({ Program: '/opt/a', ProgramArguments: ['b'] })).toBe('/opt/a');
    expect(startedBy({})).toBeNull();
  });
});

describe('agents', () => {
  const above = (name: string, more: Partial<Ancestor> = {}): Ancestor => ({
    name,
    path: `/Applications/${name}`,
    maker: 'identified',
    installs: false,
    ...more,
  });
  const use = { name: 'claude', neverAsks: false, checked: true };

  it('accepts a terminal, an editor and a tool of an identified maker', () => {
    const shell = above('zsh', { path: '/bin/zsh', maker: 'system' });
    expect(judgeAgent(use, [shell, above('Terminal')]).verdict).toBe('fine');
    expect(judgeAgent({ ...use, neverAsks: true }, [above('T3 Code')]).verdict).toBe('fine');
    // Tools that a developer built are not in an unusual place.
    const own = above('node', { path: '/opt/homebrew/bin/node', maker: 'none' });
    expect(judgeAgent(use, [own, shell]).verdict).toBe('fine');
  });

  it('finds an agent used by the installation of a package, or by a hidden program', () => {
    const npm = above('node', { path: '/opt/homebrew/bin/node', maker: 'none', installs: true });
    expect(judgeAgent({ ...use, neverAsks: true }, [npm, above('Terminal')])).toMatchObject({
      verdict: 'suspicious',
      reasons: [expect.stringContaining('installation of a package'), expect.any(String)],
    });
    const hidden = above('upd', { path: '/private/tmp/upd', maker: 'none' });
    expect(judgeAgent(use, [hidden]).verdict).toBe('suspicious');
    expect(judgeAgent({ ...use, neverAsks: true }, []).verdict).toBe('look');
  });
});

describe('incidents', () => {
  let root: string;
  let store: GuardStore;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'hawkeye-incidents-'));
    store = new GuardStore(root);
  });
  afterEach(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const signal = (change: Partial<Signal> = {}): Signal => ({
    rule: 'shell-network',
    severity: 'critical',
    key: 'sh>203.0.113.9',
    instance: '30 a',
    title: 'sh is connected',
    why: 'Why.',
    normal: 'Normal.',
    facts: {},
    steps: [],
    process: null,
    ...change,
  });

  it('are written once, alert once, and count each new occurrence', () => {
    const alerts: unknown[] = [];
    const send = (payload: unknown) => void alerts.push(payload);
    raise(store, [signal()], send);
    raise(store, [signal()], send);
    raise(store, [signal({ instance: '31 b' })], send);
    expect(incidents(store)).toMatchObject([{ times: 2, status: 'open' }]);
    expect(alerts).toHaveLength(1);
    raise(store, [signal({ rule: 'new-port', severity: 'low', key: 'x' })], send);
    expect(alerts).toHaveLength(1);
    expect(store.entries({ kind: 'machine' })).toHaveLength(2);
    expect(store.verify().ok).toBe(true);
  });

  it('come back for a new occurrence, not for the one a person closed', () => {
    raise(store, [signal()]);
    close(store, incidents(store)[0]!.id, 'lea', 'my test');
    expect(raise(store, [signal()])).toEqual([]);
    expect(raise(store, [signal({ instance: '99 z' })])).toHaveLength(1);
  });

  it('hides exactly what a person knows, for a time', () => {
    raise(store, [signal()]);
    accept(store, incidents(store)[0]!.id, 'lea', 'my script', 30);
    expect(raise(store, [signal({ instance: '99 z' })])).toEqual([]);
    expect(raise(store, [signal({ key: 'sh>198.51.100.1' })])).toHaveLength(1);
    const later = Date.now() + 31 * 24 * 3600_000;
    expect(known(store, later)).toEqual([]);
    expect(raise(store, [signal({ instance: '77 y' })], undefined, later)).toHaveLength(1);
    expect(store.entries({ kind: 'policy' })[0]).toMatchObject({ actor: 'lea' });
    forget(store, 'shell-network', 'sh>203.0.113.9', 'lea');
    expect(known(store)).toEqual([]);
  });

  it('hides nothing because of an exception written by somebody else', () => {
    store.set(
      'machine:known',
      JSON.stringify({
        value: JSON.stringify([
          { rule: 'shell-network', key: 'sh>203.0.113.9', until: '2099-01-01' },
        ]),
        seal: 'x',
      }),
    );
    expect(raise(store, [signal()])).toHaveLength(1);
  });

  it('do not fill the list during a flood', () => {
    const flood = Array.from({ length: 500 }, (_, i) =>
      signal({ rule: 'web-probe', severity: 'medium', key: `ip${i}`, instance: `ip${i}` }),
    );
    raise(store, flood);
    const list = incidents(store);
    expect(list).toHaveLength(MOST_OPEN + 1);
    expect(list.find((i) => i.key === '*')?.times).toBe(500 - MOST_OPEN);
  });

  it.skipIf(process.platform === 'win32')('pause the right program, and only it', async () => {
    const child = spawn('/bin/sleep', ['30'], { stdio: 'ignore' });
    const state = () => processes().then(({ data }) => data!.find((p) => p.pid === child.pid));
    try {
      const running = (await state())!;
      raise(store, [
        signal({ process: { pid: running.pid, started: running.started, path: running.path } }),
        signal({ key: 'other', process: { pid: running.pid, started: 'another day', path: 'x' } }),
        signal({ key: 'self', process: { pid: process.pid, started: 'x', path: 'x' } }),
      ]);
      const id = (key: string) => incidents(store).find((i) => i.key === key)!.id;
      await pause(store, id('sh>203.0.113.9'), 'lea');
      expect(incidents(store).find((i) => i.paused)?.paused?.by).toBe('lea');
      expect(() => close(store, id('sh>203.0.113.9'), 'lea')).toThrow('paused');
      await pause(store, id('sh>203.0.113.9'), 'lea', 'SIGCONT');
      await expect(pause(store, id('other'), 'lea')).rejects.toThrow('already ended');
      await expect(pause(store, id('self'), 'lea')).rejects.toThrow('Hawkeye itself');
      expect(await state()).toBeDefined();
    } finally {
      child.kill('SIGKILL');
    }
  });

  it('say when nobody watched, and do not blame a computer that slept', () => {
    const t = Date.parse('2026-12-28T10:00:00Z');
    const hour = 3600_000;
    expect(watchState(store, t)).toMatchObject({ running: false, watched: null });
    beat(store, t, 1);
    for (let i = 1; i <= 60; i++) beat(store, t + i * 60_000, 1);
    expect(watchState(store, t + hour)).toMatchObject({ running: true, watched: 1, holes: [] });
    expect(beat(store, t + 3 * hour, 1)).toMatchObject({ why: 'asleep' });
    expect(store.entries({ kind: 'machine' })).toEqual([]);
    expect(beat(store, t + 4 * hour, 2)).toMatchObject({ why: 'off' });
    expect(store.entries({ kind: 'machine' })[0]?.reason).toContain('not known');
    // One hour watched, two asleep, one missed.
    expect(watchState(store, t + 4 * hour).watched).toBeCloseTo(0.5, 2);
    expect(watchState(store, t + 6 * hour)).toMatchObject({ running: false });
  });
});
