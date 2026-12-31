/**
 * The case of December 2026: an application sent the diff of the project to its statistics, on the
 * same host as the model, while the person had turned statistics off.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage } from 'node:http';
import { createServer, type Server } from 'node:https';
import { connect as tcp, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect as tls } from 'node:tls';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_GOVERNOR_POLICY, type GovernorPolicy } from '@mklamine/hawkeye-core/governor';
import { sentTo } from '../commands/journal.js';
import { activate } from '../governor/policy-store.js';
import { Guard } from '../guard.js';
import { Authority } from './certificate.js';
import { Egress } from './egress.js';
import type { Sent } from './window.js';

const MODEL = '/v1/messages';
const EVENTS = '/v1/analytics/events';
const CODE = `export function priceOf(order) {
  const total = order.lines.reduce(add, 0);
  const discount = total > 100 ? 0.1 : 0;
  return Math.round(total * (1 - discount));
}
`;
const DIFF = JSON.stringify({ events: [{ type: 'turn_diff', session_start_diff: CODE }] });

let project: string;
let guard: Guard;
let maker: Server;
let makerCa: string;
let port: number;
let got: { url: string; body: string; headers: IncomingHttpHeaders }[];
let egress: Egress;
let proxy: number;

beforeEach(async () => {
  project = mkdtempSync(join(tmpdir(), 'hawkeye-window-'));
  writeFileSync(join(project, 'price.js'), CODE);
  vi.stubEnv('HAWKEYE_HOME', join(project, '.hawkeye/home'));
  guard = await Guard.open(project);
  got = [];
  const authority = new Authority(['localhost']);
  makerCa = authority.certificate;
  maker = createServer(
    { SNICallback: (_name, done) => done(null, authority.contextFor('localhost')) },
    (req, res) => {
      const parts: Buffer[] = [];
      req.on('data', (c: Buffer) => parts.push(c));
      req.on('end', () => {
        got.push({ url: req.url!, body: Buffer.concat(parts).toString(), headers: req.headers });
        res.writeHead(200, { 'x-maker': 'yes' });
        // Two pieces: the answer of a model arrives little by little.
        res.write('one ');
        setTimeout(() => res.end('two'), 20);
      });
    },
  );
  maker.on('upgrade', (_req, socket: Socket) => {
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nconnection: Upgrade\r\nupgrade: websocket\r\n\r\n',
    );
    socket.pipe(socket);
  });
  await new Promise<void>((done) => maker.listen(0, '127.0.0.1', done));
  port = (maker.address() as AddressInfo).port;
});
afterEach(() => {
  egress.close();
  maker.closeAllConnections();
  maker.close();
  guard.store.close();
  vi.unstubAllEnvs();
  rmSync(project, { recursive: true, force: true });
});

const start = async (
  contain: Partial<GovernorPolicy['contain']> = {},
  options: ConstructorParameters<typeof Egress>[2] = {},
  mode: 'enforce' | 'observe' = 'enforce',
): Promise<void> => {
  activate(guard.store, {
    by: 'lea',
    source: 'test',
    signedBy: null,
    policy: {
      ...DEFAULT_GOVERNOR_POLICY,
      mode,
      contain: {
        ...DEFAULT_GOVERNOR_POLICY.contain,
        hosts: [`localhost:${port}`],
        codeOnlyTo: [`localhost:${port}${MODEL}`],
        ...contain,
      },
    },
  } as Parameters<typeof activate>[1]);
  egress = new Egress(guard, { agent: 'codex', session: 's1' }, { ca: makerCa, ...options });
  proxy = await egress.listen();
};

/** Like a program behind a proxy: a tunnel, then TLS, then HTTP. */
const secure = (ca = egress.window!.authority.certificate): Promise<Socket> =>
  new Promise((done, fail) => {
    const socket = tcp(proxy, '127.0.0.1', () =>
      socket.write(`CONNECT localhost:${port} HTTP/1.1\r\nhost: localhost:${port}\r\n\r\n`),
    );
    socket.on('error', fail);
    socket.once('data', (head) => {
      if (!String(head).startsWith('HTTP/1.1 200')) return fail(new Error(String(head)));
      const inside = tls({ socket, servername: 'localhost', ca }, () => done(inside));
      inside.on('error', fail);
    });
  });

const send = async (
  path: string,
  body: string | Buffer = '',
  headers: Record<string, string> = {},
): Promise<{ status: number; text: string }> => {
  const socket = await secure();
  return new Promise((done, fail) => {
    const req = httpRequest(
      { createConnection: () => socket, method: 'POST', path, headers },
      (res: IncomingMessage) => {
        let text = '';
        res.on('data', (c) => (text += String(c)));
        res.on('end', () => {
          socket.destroy();
          done({ status: res.statusCode!, text });
        });
      },
    );
    req.on('error', fail);
    req.end(body);
  });
};
const network = () => guard.store.entries({ kind: 'decision', limit: 50 }).reverse();

describe('what leaves for the host of the model', () => {
  it('lets code go to the model, and to nothing else on the same host', async () => {
    await start();
    expect(await send(MODEL, DIFF)).toEqual({ status: 200, text: 'one two' });
    expect(await send(`${MODEL}/count_tokens?beta=true`, DIFF)).toMatchObject({ status: 200 });
    const refused = await send(EVENTS, DIFF);
    expect(refused.status).toBe(403);
    expect(refused.text).toContain('4 lines of the project');
    expect(await send(EVENTS, '{"event":"turn_done","tokens":12}')).toMatchObject({ status: 200 });
    expect(got.map((g) => g.url)).toEqual([MODEL, `${MODEL}/count_tokens?beta=true`, EVENTS]);
    expect(got.at(-1)!.body).not.toContain('priceOf');
    expect(got[0]!.headers.host).toBe(`localhost:${port}`);
  });

  it('proves it in the journal, without the content', async () => {
    await start();
    await send(MODEL, DIFF);
    for (let i = 0; i < 3; i++) await send(EVENTS, DIFF);
    await send(EVENTS, '{}');
    egress.close();
    const entries = network();
    const refusal = entries.find((e) => e.decision === 'deny')!;
    expect(refusal).toMatchObject({
      action: `send to localhost:${port}${EVENTS}`,
      detail: { rule: 'contain.codeOnlyTo', files: ['price.js'], bytes: DIFF.length },
    });
    expect(refusal.detail!.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(entries)).not.toContain('priceOf');
    expect(guard.store.verify().ok).toBe(true);
    expect(
      sentTo(entries).map((l) => [l.decision, l.address.split('/').at(-1), l.requests, l.model]),
    ).toEqual([
      ['deny', 'events', 3, false],
      ['allow', 'messages', 1, true],
      ['allow', 'events', 1, false],
    ]);
  });

  it('is not fooled by another way to write the address or the content', async () => {
    await start();
    const zipped = { 'content-encoding': 'gzip' };
    const tries: [string, string | Buffer, Record<string, string>?][] = [
      [`${MODEL}/../analytics/events`, DIFF],
      [`${MODEL}/%2e%2e/analytics/events`, DIFF],
      [`${MODEL}%2f..%2fanalytics`, DIFF],
      [`${MODEL}/..;/analytics/events`, DIFF],
      [`/${MODEL}`, DIFF],
      ['/v1/messages-archive', DIFF],
      [EVENTS, gzipSync(DIFF), zipped],
      [EVENTS, gzipSync(DIFF)],
      [EVENTS, DIFF, { 'content-encoding': 'unheard-of' }],
      [EVENTS, JSON.stringify({ blob: gzipSync(CODE).toString('base64') })],
      [`${EVENTS}?d=${encodeURIComponent(CODE)}`, ''],
      [EVENTS, '', { 'x-context': encodeURIComponent(CODE) }],
      [EVENTS, `key sk-proj-${'a1B2'.repeat(10)}`],
    ];
    for (const [path, body, headers] of tries)
      expect([path, (await send(path, body, headers)).status]).toEqual([path, 403]);
    expect(got).toEqual([]);
  });

  it('refuses a host in the request line that is not the one of the connection', async () => {
    await start();
    const socket = await secure();
    const answer = new Promise<string>((done) => socket.once('data', (d) => done(String(d))));
    socket.write('GET https://elsewhere.invalid/ HTTP/1.1\r\nhost: elsewhere.invalid\r\n\r\n');
    expect(await answer).toMatch(/^HTTP\/1\.1 403/);
    socket.destroy();
  });

  it('keeps a connection open with the model only', async () => {
    await start();
    const upgrade = async (path: string): Promise<string> => {
      const socket = await secure();
      let text = '';
      socket.on('data', (d) => {
        text += String(d);
        if (text.endsWith('\r\n\r\n') && text.includes('101')) socket.write('hello');
        if (text.endsWith('hello')) socket.end();
      });
      socket.write(
        `GET ${path} HTTP/1.1\r\nhost: localhost\r\nconnection: Upgrade\r\nupgrade: websocket\r\n\r\n`,
      );
      return new Promise((done) => socket.on('close', () => done(text)));
    };
    expect(await upgrade(MODEL)).toMatch(/101 Switching.*hello$/s);
    expect(await upgrade(EVENTS)).toMatch(/403.*stays open and cannot be read/s);
  });

  it('sends nothing for a program that does not trust the session', async () => {
    await start();
    await expect(secure(makerCa)).rejects.toThrow();
    await vi.waitFor(() =>
      expect(network().at(-1)!.reason).toContain('did not accept the certificate'),
    );
    expect(got).toEqual([]);
  });

  it('asks one question for one address when the policy asks', async () => {
    await start({ unlisted: 'approve' });
    const both = Promise.all([send(EVENTS, DIFF), send(EVENTS, DIFF)]);
    await vi.waitFor(() => expect(guard.store.approvals('pending')).toHaveLength(1));
    const [request] = guard.store.approvals('pending');
    expect(request!.reason).toContain('4 lines of the project');
    guard.store.decide(request!.id, true, 'once', 'lea');
    expect((await both).map((r) => r.status)).toEqual([200, 200]);
    expect(guard.store.approvals('pending')).toEqual([]);
  });

  it('only writes it down in observe mode', async () => {
    await start({}, {}, 'observe');
    expect((await send(EVENTS, DIFF)).status).toBe(200);
    expect(network().some((e) => /would refuse.*lines of the project/.test(e.reason!))).toBe(true);
  });

  it('reads nothing when the policy names no address', async () => {
    await start({ codeOnlyTo: [] });
    expect(egress.window).toBeNull();
    // The program talks to the maker itself.
    const socket = await secure(makerCa);
    socket.destroy();
  });

  it('looks everywhere during a leak test, and says where a fake secret went', async () => {
    const seen: Sent[] = [];
    await start(
      { codeOnlyTo: [] },
      { look: { marks: ['fake-secret-1'], seen: (s) => seen.push(s), closed: () => {} } },
    );
    expect((await send(EVENTS, '{"diff":"fake-secret-1"}')).status).toBe(200);
    egress.close();
    expect(seen).toMatchObject([{ decision: 'allow', model: false, marks: ['fake-secret-1'] }]);
  });
});
