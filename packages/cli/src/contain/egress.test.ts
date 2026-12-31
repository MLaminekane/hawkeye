import { mkdtempSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_GOVERNOR_POLICY } from '@mklamine/hawkeye-core/governor';
import { activate } from '../governor/policy-store.js';
import { Guard } from '../guard.js';
import type { AskAlias } from '../trackers.js';
import { Egress } from './egress.js';

/** `.invalid` never exists, so an allowed connection goes nowhere. */
const ask: AskAlias = (host) =>
  host === 'cdn.maker.invalid'
    ? Promise.resolve(['b-0.hexagon-cdn.com'])
    : Promise.reject(
        Object.assign(new Error(host), {
          code: host === 'silent.maker.invalid' ? 'ETIMEOUT' : 'ENODATA',
        }),
      );

let home: string;
let guard: Guard;
let egress: Egress;
let port: number;

const start = async (hosts: string[], mode: 'enforce' | 'observe' = 'enforce'): Promise<void> => {
  activate(guard.store, {
    by: 'lea',
    source: 'test',
    signedBy: null,
    policy: {
      ...DEFAULT_GOVERNOR_POLICY,
      mode,
      contain: { ...DEFAULT_GOVERNOR_POLICY.contain, hosts },
    },
  } as Parameters<typeof activate>[1]);
  egress = new Egress(guard, { agent: 'claude-code', session: 's1' }, { ask });
  port = await egress.listen();
};
const tunnel = (host: string): Promise<string> =>
  new Promise((done) => {
    let text = '';
    const socket = connect(port, '127.0.0.1', () =>
      socket.write(`CONNECT ${host}:443 HTTP/1.1\r\nhost: ${host}\r\n\r\n`),
    );
    socket.on('data', (chunk) => (text += String(chunk)));
    socket.on('error', () => {});
    socket.on('close', () => done(text));
  });
const last = () => guard.store.entries({ kind: 'decision', limit: 1 })[0]!;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'hawkeye-egress-'));
  vi.stubEnv('HAWKEYE_HOME', home);
  guard = await Guard.open(home);
});
afterEach(() => {
  egress.close();
  guard.store.close();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it('refuses a tracker that hides behind a name of an allowed domain', async () => {
  await start(['*.maker.invalid']);
  expect(await tunnel('cdn.maker.invalid')).toMatch(/403.*another name of b-0\.hexagon-cdn\.com/s);
  expect(last()).toMatchObject({ decision: 'deny', action: 'connect cdn.maker.invalid' });
  await tunnel('api.maker.invalid');
  expect(last()).toMatchObject({ decision: 'allow', reason: 'Host of the policy' });
});

it('refuses when nobody can say whose name it is', async () => {
  await start(['*.maker.invalid']);
  expect(await tunnel('silent.maker.invalid')).toMatch(/403.*could not be checked/s);
});

it('lets a person allow it by writing the whole name', async () => {
  await start(['*.maker.invalid', 'cdn.maker.invalid', 'silent.maker.invalid']);
  for (const host of ['cdn.maker.invalid', 'silent.maker.invalid']) {
    await tunnel(host);
    expect(last()).toMatchObject({ decision: 'allow', reason: 'Host of the policy' });
  }
});

it('only writes it down in observe mode', async () => {
  await start(['*.maker.invalid'], 'observe');
  await tunnel('cdn.maker.invalid');
  expect(last()).toMatchObject({ decision: 'allow' });
  expect(last().reason).toMatch(/would refuse.*Sift/);
});
