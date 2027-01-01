import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GuardStore } from '@mklamine/hawkeye-core/protection';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AskAlias } from '../../trackers.js';
import { compareApps, inspectApp, type AppReport } from '../app.js';
import { appSignals } from './apps.js';
import { close, incidents, raise } from './incidents.js';
import {
  appCodes,
  codeSource,
  judgeUpdate,
  namedIn,
  Updates,
  type UpdatesOptions,
} from './updates.js';

const coded = (code: string): Error => Object.assign(new Error(code), { code });
const ask: AskAlias = (host) =>
  host === 's-cdn.maker.example'
    ? Promise.resolve(['b-0.hexagon-cdn.com'])
    : Promise.reject(coded('ENODATA'));

const report = (over: Partial<AppReport> = {}): AppReport =>
  ({
    name: 'Notes',
    id: 'com.maker.notes',
    version: '1.0',
    signature: { valid: true, team: 'T', hardened: true },
    entitlements: [],
    usages: [],
    hosts: [],
    identifiers: [],
    looked: ['serial number'],
    files: [],
    ...over,
  }) as AppReport;

describe('companies named in the code', () => {
  const named = (hosts: string[], id = 'com.maker.notes') => namedIn({ hosts, id });

  it('keeps the servers of a company, not its website or its documentation', () => {
    const { plain } = named(['o1.ingest.sentry.io', 'sentry.io', 'docs.sentry.io', 'cdn.sift.com']);
    expect(plain.map((n) => n.company)).toEqual(['Sentry', 'Sift']);
  });

  it('does not accuse every application that contains Chromium', () => {
    const list = ['c.googlesyndication.com', 'ad.doubleclick.net', 'api.mixpanel.com'];
    expect(named(list).plain.map((n) => n.company)).toEqual(['Mixpanel']);
    expect(named(['ad.doubleclick.net']).plain).toHaveLength(1);
  });

  it('asks only about the names of the maker and those that say they collect', () => {
    const list = ['telemetry.other.io', 's-cdn.maker.com', 'maker.com', 'fonts.other.io'];
    expect(named(list).ask).toEqual(['s-cdn.maker.com', 'telemetry.other.io']);
    expect(named(Array.from({ length: 500 }, (_, i) => `a${i}.maker.com`)).ask).toHaveLength(100);
  });
});

describe('what an update added', () => {
  const judge = (over: Partial<AppReport>, companies: Parameters<typeof judgeUpdate>[1] = []) =>
    judgeUpdate(compareApps(report(), report({ version: '2.0', ...over })), companies);
  const sift = {
    host: 's-cdn.maker.example',
    company: 'Sift',
    purpose: 'fraud',
    target: 'b-0.hexagon-cdn.com',
  } as const;

  it('says nothing of an ordinary update', () => {
    expect(judge({ hosts: ['api.maker.com'] })).toBeNull();
  });

  it('weighs what it found', () => {
    expect(judge({ usages: ['camera'] })?.severity).toBe('low');
    expect(judge({ identifiers: ['serial number'] })?.severity).toBe('medium');
    expect(judge({ identifiers: ['serial number'] }, [sift])?.severity).toBe('high');
    const hidden = judge({
      files: [{ path: 'a.bin', size: 9000, hash: 'x', kind: 'opaque' }] as AppReport['files'],
    });
    expect(hidden?.severity).toBe('high');
    expect(hidden?.added[0]).toMatch(/cannot be read.*a\.bin/);
  });

  it('does not blame the application for what a new Hawkeye looks for', () => {
    const more = { identifiers: ['clipboard'], looked: ['serial number', 'clipboard'] };
    expect(judge(more)).toBeNull();
  });

  it('removes what could change the text on a screen', () => {
    expect(judge({ usages: ['cam\u001b[2Jera\u202e'] })?.added[0]).not.toMatch(
      // eslint-disable-next-line no-control-regex
      /[\u001b\u202e]/,
    );
  });

  it('recognises a file renamed by its build', () => {
    const file = (path: string, hash: string) =>
      ({ path, hash, size: 9000, kind: 'opaque' }) as AppReport['files'][number];
    const [change] = compareApps(
      report({ files: [file('lib/model-3f9a0c2e71.bin', 'a')] }),
      report({ files: [file('lib/model-b81d44e0f2.bin', 'b')] }),
    );
    expect(change?.kind).toBe('opaque-changed');
  });
});

describe.runIf(process.platform === 'darwin')('the applications, one by one', () => {
  let root: string;
  let store: GuardStore;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'hawkeye-updates-'));
    store = new GuardStore(join(root, 'home'));
  });
  afterEach(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  });

  const folder = (): string => join(root, 'Applications');
  const build = (name: string, version: string, files: Record<string, string | Buffer>): void => {
    const contents = join(folder(), `${name}.app/Contents`);
    mkdirSync(join(contents, 'Resources'), { recursive: true });
    writeFileSync(
      join(contents, 'Info.plist'),
      `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.maker.${name.toLowerCase()}</string><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>`,
    );
    for (const [file, content] of Object.entries(files))
      writeFileSync(join(contents, 'Resources', file), content);
  };
  const make = (over: UpdatesOptions = {}): Updates =>
    new Updates({
      folders: [folder()],
      read: async (path) => inspectApp(path),
      ask,
      first: 0,
      pause: 0,
      ...over,
    });
  const alerts: Record<string, unknown>[] = [];
  beforeEach(() => void alerts.splice(0));
  /** As the monitor does, until nothing is left to read. */
  const run = async (updates: Updates, later = 0): Promise<void> => {
    for (let i = 0; i < 6; i++) {
      raise(store, updates.step(store, Date.now() + later), (a) => alerts.push(a));
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
  };

  it('learns the first version in silence, then reports what the next one hides', async () => {
    const code = 'fetch("https://api.maker.example/v1");';
    build('Notes', '1.0', { 'main.js': code });
    build('Calm', '1.0', { 'main.js': code });
    const updates = make();
    await run(updates);
    expect(incidents(store)).toEqual([]);
    expect(appCodes(store).map((a) => [a.app, a.version])).toEqual([
      ['Calm', '1.0'],
      ['Notes', '1.0'],
    ]);

    build('Notes', '1.1', {
      'main.js': `${code} IOPlatformUUID; fetch("https://s-cdn.maker.example/i.gif")`,
      'module.bin': randomBytes(100_000),
    });
    build('Calm', '1.1', { 'main.js': `${code} // faster` });
    await run(updates);
    const found = incidents(store);
    expect(found.map((i) => [i.rule, i.severity])).toEqual([
      ['app-update', 'high'],
      ['hidden-tracker', 'medium'],
    ]);
    expect(found[0]!.why).toMatch(/From version 1\.0 to 1\.1: .*serial number.*module\.bin.*Sift/);
    expect(alerts).toHaveLength(1);
    expect(appCodes(store)[1]!.update).toMatchObject({ from: '1.0', to: '1.1' });
    expect(appCodes(store)[0]!.update).toBeNull();

    // A new start of the monitor reads nothing again and repeats nothing.
    const read = vi.fn();
    await run(make({ read }));
    expect(read).not.toHaveBeenCalled();
    expect(incidents(store)).toHaveLength(2);
  });

  it('reports again a closed tracker when it is really contacted', async () => {
    build('Notes', '1.0', { 'main.js': 'fetch("https://s-cdn.maker.example/i.gif")' });
    await run(make());
    const [first] = incidents(store);
    expect(first!.why).toMatch(/does not prove that it was called/);
    close(store, first!.id, 'person');
    const contacted = appSignals([
      {
        app: 'Notes',
        trackers: [
          {
            host: 's-cdn.maker.example',
            company: 'Sift',
            purpose: 'fraud',
            target: 'b-0.hexagon-cdn.com',
            requests: 1,
            values: 75,
            sent: [],
          },
        ],
      },
    ] as unknown as Parameters<typeof appSignals>[0]);
    raise(store, contacted);
    expect(incidents(store).filter((i) => i.status === 'open')).toHaveLength(1);
  });

  it('asks the names again when there was no network, without reading the files again', async () => {
    build('Notes', '1.0', { 'main.js': 'fetch("https://s-cdn.maker.example/i.gif")' });
    await run(make({ ask: () => Promise.reject(coded('ETIMEOUT')) }));
    expect(appCodes(store)[0]).toMatchObject({ unanswered: 1, named: [] });
    const read = vi.fn();
    await run(make({ read }), 2 * 60 * 60_000);
    expect(read).not.toHaveBeenCalled();
    expect(appCodes(store)[0]).toMatchObject({ unanswered: 0, named: [{ company: 'Sift' }] });
    expect(incidents(store)).toHaveLength(1);
  });

  it('says that an application could not be read, and keeps the version to compare with', async () => {
    build('Notes', '1.0', { 'main.js': 'one' });
    mkdirSync(join(folder(), 'Empty.app'));
    await run(make());
    expect(appCodes(store)[0]).toMatchObject({ app: 'Empty', version: null });
    expect(appCodes(store)[0]!.problem).toBeTruthy();
    expect(codeSource(store).detail).toMatch(/1 could not be read/);

    build('Notes', '1.1', { 'main.js': 'two', 'module.bin': randomBytes(100_000) });
    await run(make({ read: () => Promise.reject(new Error('Too slow')) }));
    expect(appCodes(store)[1]).toMatchObject({ version: '1.0', problem: 'Too slow' });
    await run(make(), 25 * 60 * 60_000);
    expect(appCodes(store)[1]).toMatchObject({ version: '1.1', problem: null });
    expect(incidents(store)[0]?.rule).toBe('app-update');
  });

  it('throws away a reading made during an update', async () => {
    build('Notes', '1.0', { 'main.js': 'one' });
    let times = 0;
    const read = async (path: string): Promise<AppReport> => {
      const found = inspectApp(path);
      if (times++ === 0) build('Notes', '1.10', { 'main.js': 'two' });
      return found;
    };
    await run(make({ read }));
    expect(appCodes(store)[0]!.version).toBe('1.10');
    expect(times).toBe(2);
  });

  it('forgets an application that was removed', async () => {
    build('Notes', '1.0', { 'main.js': 'one' });
    const updates = make();
    await run(updates);
    const last = join(store.home, 'apps/last');
    expect(readdirSync(last)).toHaveLength(1);
    rmSync(join(folder(), 'Notes.app'), { recursive: true });
    await run(updates);
    expect(appCodes(store)).toEqual([]);
    expect(existsSync(last) && readdirSync(last)).toEqual([]);
  });

  it('waits before the first one, and says so', () => {
    build('Notes', '1.0', { 'main.js': 'one' });
    expect(new Updates({ folders: [folder()] }).step(store)).toEqual([]);
    expect(appCodes(store)).toEqual([]);
    expect(codeSource(store).state).toBe('off');
  });
});
