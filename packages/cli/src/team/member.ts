/** The side of the agents: sends requests and the journal, applies what the team server says. */

import { X509Certificate } from 'node:crypto';
import { request } from 'node:https';
import { isIP } from 'node:net';
import { connect } from 'node:tls';
import type { AuditEntry, GuardStore } from '@mklamine/hawkeye-core/protection';
import { setTeamApprovers, teamApprovers } from '../governor/approvers.js';
import { activate, activePolicy } from '../governor/policy-store.js';
import { forgetSignerKey, openBundle, parsePolicy, trustSignerKey } from '../governor/signed.js';
import { version } from '../guard.js';
import {
  BATCH,
  JOIN,
  SYNC,
  type MemberRequest,
  type Order,
  type SyncReply,
  type SyncRequest,
  type Welcome,
} from './protocol.js';

const SERVER = 'team:server';
const STATE = 'team:state';
const DAY = 24 * 60 * 60_000;
const WHERE = ', on the team server';

export interface TeamServer {
  url: string;
  /** The only certificate accepted, whatever the system trusts. */
  cert: string;
  token: string;
  machine: string;
  name: string;
  key: string;
}

export interface TeamState {
  /** Last entry the server acknowledged. */
  after: number;
  /** Last good exchange. */
  at: string | null;
  problem: string | null;
}

export function teamServer(store: GuardStore): TeamServer | null {
  const saved = store.unseal(SERVER);
  return saved ? (JSON.parse(saved) as TeamServer) : null;
}

export const teamState = (store: GuardStore): TeamState =>
  JSON.parse(store.get(STATE) ?? '{"after":0,"at":null,"problem":null}') as TeamState;

const host = (url: URL): string => url.hostname.replace(/^\[|\]$/g, '');

function call(
  server: Pick<TeamServer, 'url' | 'cert' | 'token'>,
  path: string,
  body: unknown,
): Promise<unknown> {
  const url = new URL(path, server.url);
  const pinned = new X509Certificate(server.cert).fingerprint256;
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: 'POST',
        ca: server.cert,
        // The name may differ behind an address or a tunnel. The certificate may not.
        checkServerIdentity: (_name, peer) =>
          peer.fingerprint256 === pinned
            ? undefined
            : new Error('this is not the server that was joined'),
        minVersion: 'TLSv1.2',
        headers: { authorization: `Bearer ${server.token}`, 'content-type': 'application/json' },
        timeout: 15_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => {
          let reply: unknown;
          try {
            reply = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch {
            return reject(new Error(`unreadable answer (${res.statusCode})`));
          }
          if (res.statusCode === 200) resolve(reply);
          else reject(new Error((reply as { error?: string }).error ?? `answer ${res.statusCode}`));
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('no answer in 15 seconds')));
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

/** Reads the certificate without sending anything: the code is a secret. */
function readServerCertificate(url: URL): Promise<X509Certificate> {
  return new Promise((resolve, reject) => {
    const socket = connect({
      host: host(url),
      port: Number(url.port || 443),
      ...(isIP(host(url)) ? {} : { servername: host(url) }),
      rejectUnauthorized: false,
      timeout: 10_000,
    });
    socket.once('secureConnect', () => {
      const cert = socket.getPeerX509Certificate();
      socket.destroy();
      if (cert) resolve(cert);
      else reject(new Error('the server has no certificate'));
    });
    socket.once('timeout', () => socket.destroy(new Error('the server does not answer')));
    socket.once('error', reject);
  });
}

export const fingerprintOf = (cert: string): string =>
  new X509Certificate(cert).fingerprint256.replace(/:/g, '').toLowerCase();

/** `code` is the one-time secret and the fingerprint of the certificate, from `team invite`. */
export async function join(
  store: GuardStore,
  address: string,
  code: string,
  by: string,
): Promise<TeamServer> {
  if (teamServer(store)) throw new Error('This machine already joined a team: hawkeye team leave');
  if (store.list('team:machine:').length > 0)
    throw new Error('This machine is a team server: it cannot join another one');
  const url = new URL(address);
  if (url.protocol !== 'https:') throw new Error('The address starts with https://');
  const [secret, fingerprint] = code.split('.');
  if (!secret || !/^[0-9a-f]{64}$/.test(fingerprint ?? '')) throw new Error('This code is damaged');
  const cert = (await readServerCertificate(url)).toString();
  if (fingerprintOf(cert) !== fingerprint)
    throw new Error('Another program answers at this address: nothing was sent');
  const target = { url: url.origin, cert, token: secret };
  const hello = (await call(target, JOIN, {})) as Welcome;
  const server: TeamServer = {
    ...target,
    token: hello.token,
    machine: hello.machine,
    name: hello.server,
    key: hello.key,
  };
  trustSignerKey(store, `the team server ${server.name}`, server.key, by);
  store.seal(SERVER, JSON.stringify(server));
  store.forget(STATE);
  store.append({
    kind: 'access',
    actor: by,
    tool: 'team',
    reason: `Joined the team server ${server.name} (${server.url}) as ${server.machine}`,
  });
  return server;
}

/** The policy received last stays in force. Later ones can be local again. */
export function leave(store: GuardStore, by: string): boolean {
  const server = teamServer(store);
  if (!server) return false;
  forgetSignerKey(store, server.key, by);
  for (const key of [SERVER, STATE, 'team:frozen', 'team:stopped']) store.forget(key);
  setTeamApprovers(store, null);
  store.append({
    kind: 'access',
    actor: by,
    tool: 'team',
    reason: `Left the team server ${server.name}`,
  });
  return true;
}

function describe(store: GuardStore): MemberRequest[] {
  const recent = Date.now() - DAY;
  return store.approvals(undefined, 200).flatMap((item): MemberRequest[] => {
    if (item.status !== 'pending')
      return item.decidedAt && Date.parse(item.decidedAt) > recent
        ? [
            {
              id: item.id,
              status: item.status === 'refused' ? 'refused' : 'approved',
              by: item.decidedBy,
              ask: null,
            },
          ]
        : [];
    const { project, session, agent, tool, action, reason, score, created, detail } = item;
    return [
      {
        id: item.id,
        status: 'pending',
        by: null,
        ask: { project, session, agent, tool, action, reason, score, created, detail },
      },
    ];
  });
}

const describeEntry = ({ signals: _signals, ...entry }: AuditEntry): Omit<AuditEntry, 'signals'> =>
  entry;

function message(store: GuardStore, after: number): SyncRequest {
  const { policy, version: applied } = activePolicy(store);
  const [last] = after > 0 ? store.entries({ after: after - 1, ascending: true, limit: 1 }) : [];
  return {
    version,
    mode: policy.mode,
    policy: applied?.hash ?? null,
    proof: { seq: after, hash: last?.seq === after ? last.hash : null },
    entries: store.entries({ after, ascending: true, limit: BATCH }).map(describeEntry),
    requests: describe(store),
  };
}

/** Repeats an order of the server here, and ends it only when it came from there. */
function follow(
  store: GuardStore,
  server: TeamServer,
  mark: string,
  order: Order | null,
  here: {
    current(): Order | null;
    start(reason: string, by: string): void;
    end(by: string): boolean;
  },
): void {
  if (order && !here.current()) {
    store.set(mark, '1');
    here.start(order.reason, `${order.by}${WHERE}`);
  } else if (!order && store.get(mark)) {
    store.forget(mark);
    // Somebody here may have given the same order since, for another reason.
    if (here.current()?.by.endsWith(WHERE)) here.end(server.name);
  }
}

async function obey(store: GuardStore, server: TeamServer, reply: SyncReply): Promise<void> {
  for (const answer of reply.answers) {
    const mine = store.approval(answer.id);
    if (mine?.status !== 'pending') continue;
    if (answer.refusedBy) store.decide(answer.id, false, 'once', answer.refusedBy, WHERE);
    else
      for (const name of answer.agreedBy)
        if (!mine.votes.some((v) => v.by === name))
          store.decide(answer.id, true, answer.scope, name, WHERE);
  }

  follow(store, server, 'team:frozen', reply.frozen, {
    current: () => store.frozen(),
    start: (reason, by) => store.freeze(reason, by),
    end: (by) => store.unfreeze(by),
  });
  follow(store, server, 'team:stopped', reply.stopped, {
    current: () => store.stops().find((s) => s.target === '*') ?? null,
    start: (reason, by) => store.stop('*', reason, by),
    end: (by) => store.resume('*', by),
  });

  if (JSON.stringify(teamApprovers(store)) !== JSON.stringify(reply.approvers))
    setTeamApprovers(store, reply.approvers);

  if (reply.policy) {
    const { source, signedBy } = openBundle(store, reply.policy);
    const { policy } = await parsePolicy(source);
    activate(store, { by: signedBy, source, policy, signedBy });
  }
}

/** One exchange. Returns whether more must be sent, or somebody waits for an answer. */
export async function sync(store: GuardStore): Promise<{ busy: boolean } | null> {
  const server = teamServer(store);
  if (!server) return null;
  const state = teamState(store);
  try {
    const reply = (await call(server, SYNC, message(store, state.after))) as SyncReply;
    await obey(store, server, reply);
    const next: TeamState = { after: reply.after, at: new Date().toISOString(), problem: null };
    store.set(STATE, JSON.stringify(next));
    return {
      busy:
        store.approvals('pending', 1).length > 0 ||
        store.entries({ after: reply.after, limit: 1 }).length > 0,
    };
  } catch (error) {
    const problem = error instanceof Error ? error.message : String(error);
    store.set(STATE, JSON.stringify({ ...state, problem }));
    throw new Error(`Team server ${server.name}: ${problem}`, { cause: error });
  }
}
