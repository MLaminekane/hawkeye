import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hiddenTracker, trackerOf, type AskAlias } from '../../trackers.js';
import { Apps, appSignals, readKey, readRequest, readServers } from './apps.js';

/** Names as they were on 31 December 2026, without asking the network. */
const ALIASES: Record<string, string> = {
  's-cdn.anthropic.com': 'b-0.hexagon-cdn.com',
  'data.cline.bot': 'ebe107f1c9dd75aefdc5.proxy-us.posthog.com',
  'cdn.auth0.com': 'dp0wn1kjwhg75.cloudfront.net',
  'chat.openai.com': 'chat.openai.com.cdn.cloudflare.net',
  'one.example.com': 'two.example.com',
  'two.example.com': 'x.eulerian.net',
  'loop.example.com': 'loop.example.com',
};
const coded = (code: string): Error => Object.assign(new Error(code), { code });
const ask: AskAlias = (host) =>
  ALIASES[host] ? Promise.resolve([ALIASES[host]]) : Promise.reject(coded('ENODATA'));
const offline: AskAlias = () => Promise.reject(coded('ETIMEOUT'));

const cacheFile = (key: string): Buffer => {
  const head = Buffer.alloc(24);
  head.writeBigUInt64LE(0xfcfb6d1ba7725c30n, 0);
  head.writeUInt32LE(5, 8);
  head.writeUInt32LE(Buffer.byteLength(key), 12);
  return Buffer.concat([head, Buffer.from(key), Buffer.from('SECRET ANSWER https://x.sift.com/')]);
};

/** Same shape as the published beacon, with an invented title. */
const TITLE = 'Knee pain after running - Claude';
const CHAT = '/chat/0a1b2c3d-1111-2222-3333-444455556666';
const beacon = (values = 75): string => {
  const url = new URL('https://s-cdn.anthropic.com/images/497750.gif');
  url.searchParams.set('t', TITLE);
  url.searchParams.set('p', CHAT);
  for (let i = 2; i < values; i++) url.searchParams.set(`f${i}`, '1');
  return url.href;
};

describe('who is behind a name', () => {
  it('knows a company by its domain, never by a part of a word', () => {
    expect(trackerOf('b-0.hexagon-cdn.com')?.company).toBe('Sift');
    expect(trackerOf('O1.Ingest.us.SENTRY.io.')?.company).toBe('Sentry');
    expect(trackerOf('nothexagon-cdn.com')).toBeNull();
    expect(trackerOf('sentry.io.example.com')).toBeNull();
    expect(trackerOf('com')).toBeNull();
  });

  it('follows the aliases, and leaves an ordinary content network alone', async () => {
    expect(await hiddenTracker('s-cdn.anthropic.com', ask)).toMatchObject({
      company: 'Sift',
      target: 'b-0.hexagon-cdn.com',
    });
    expect((await hiddenTracker('data.cline.bot', ask))?.company).toBe('PostHog');
    expect((await hiddenTracker('one.example.com', ask))?.company).toBe('Eulerian');
    for (const host of ['cdn.auth0.com', 'chat.openai.com', 'loop.example.com', 'api.example.com'])
      expect(await hiddenTracker(host, ask)).toBeNull();
    // Its name already says it: nothing is hidden.
    expect(await hiddenTracker('cdn.sift.com', ask)).toBeNull();
  });

  it('does not take silence for an answer', async () => {
    await expect(hiddenTracker('s-cdn.anthropic.com', offline)).rejects.toThrow('ETIMEOUT');
  });
});

describe('what a request says', () => {
  it('recognises a title, a conversation and an e-mail, and keeps none of them', () => {
    const found = readRequest(beacon());
    expect(found).toEqual({ values: 75, sent: ['title', 'address'] });
    expect(readRequest('https://a.example/x?u=lea%40example.com').sent).toEqual(['email']);
  });

  it('does not take codes for titles', () => {
    for (const query of ['t=1735600000', 't=pageview', 'title=Home', 'v=a b', 'q=/chat/new'])
      expect(readRequest(`https://a.example/x?${query}`).sent).toEqual([]);
    expect(readRequest('not an address')).toEqual({ values: 0, sent: [] });
  });

  it('reads the key of a cache file, never the answer', () => {
    expect(readKey(cacheFile('1/0/https://a.example/x'))).toBe('https://a.example/x');
    expect(
      readKey(cacheFile('1/0/_dk_https://claude.ai https://claude.ai https://b.example/y')),
    ).toBe('https://b.example/y');
    expect(readKey(Buffer.from('something else that is long enough'))).toBeNull();
    expect(readKey(Buffer.alloc(3))).toBeNull();
  });

  it('keeps names of servers only', () => {
    const servers = ['https://a.example:443', 'http://127.0.0.1:80', 'file:///etc', 7, '$(id)'];
    const text = JSON.stringify({
      net: { http_server_properties: { servers: servers.map((server) => ({ server })) } },
    });
    expect(readServers(text)).toEqual(['a.example']);
    expect(readServers('{}')).toEqual([]);
  });
});

describe.skipIf(process.platform === 'win32')('applications of a machine', () => {
  let home: string;
  beforeEach(() => (home = mkdtempSync(join(tmpdir(), 'hawkeye-apps-'))));
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  const base = process.platform === 'darwin' ? 'Library/Application Support' : '.config';
  const app = (name: string, hosts: string[], requests: string[] = []): void => {
    const cache = join(home, base, name, 'Cache/Cache_Data');
    mkdirSync(cache, { recursive: true });
    writeFileSync(
      join(home, base, name, 'Network Persistent State'),
      JSON.stringify({
        net: {
          http_server_properties: { servers: hosts.map((h) => ({ server: `https://${h}` })) },
        },
      }),
    );
    requests.forEach((url, i) => writeFileSync(join(cache, `${i}_0`), cacheFile(`1/0/${url}`)));
  };

  it('finds the tracker that Claude hides, and what it received', async () => {
    app('Claude', ['claude.ai', 's-cdn.anthropic.com'], [beacon(), beacon(10)]);
    app('Codex/Default', ['chatgpt.com', 'chat.openai.com']);
    const { source, data } = await new Apps(home, ask).read();
    expect(source.state).toBe('limited');
    expect(data).toMatchObject([
      {
        app: 'Claude',
        hosts: 2,
        trackers: [{ host: 's-cdn.anthropic.com', company: 'Sift', target: 'b-0.hexagon-cdn.com' }],
      },
      { app: 'Codex', hosts: 2, trackers: [] },
    ]);
    expect(data![0]!.trackers[0]).toMatchObject({
      requests: 2,
      values: 75,
      sent: ['title', 'address'],
    });
    const signals = appSignals(data!);
    expect(signals.map((s) => `${s.severity} ${s.rule}`)).toEqual([
      'medium hidden-tracker',
      'high tracker-data',
    ]);
    // What Hawkeye stores must not become a second leak.
    const written = JSON.stringify([source, data, signals]);
    for (const secret of ['Knee', '0a1b2c3d', 'SECRET']) expect(written).not.toContain(secret);
  });

  it('lists a tracker that says its name, without an alarm', async () => {
    app('Notes', ['o1.ingest.us.sentry.io', 'cdn.auth0.com']);
    const { data } = await new Apps(home, ask).read();
    expect(data![0]!.trackers).toMatchObject([{ company: 'Sentry', target: null, sent: [] }]);
    expect(appSignals(data!)).toEqual([]);
  });

  it('leaves out browsers and the sites opened inside an application', async () => {
    app('Vivaldi', ['s-cdn.anthropic.com']);
    app('Postman/Partitions/tab', ['s-cdn.anthropic.com']);
    expect((await new Apps(home, ask).read()).source.state).toBe('off');
  });

  it('says when it could not ask or read, and asks again next time', async () => {
    app('Claude', ['s-cdn.anthropic.com']);
    let answer = offline;
    const apps = new Apps(home, (host) => answer(host));
    const first = await apps.read();
    expect(first.source.state).toBe('failed');
    expect(first.source.detail).toContain('1 of 1 servers could not be asked');
    answer = ask;
    expect((await apps.read()).data![0]!.trackers).toHaveLength(1);
    writeFileSync(join(home, base, 'Claude/Network Persistent State'), '{ broken');
    expect((await apps.read()).source.detail).toContain('1 files could not be read');
  });
});
