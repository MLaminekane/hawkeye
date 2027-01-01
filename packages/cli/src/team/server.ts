/**
 * The team server: a dashboard on another machine than the agents.
 *
 * Machines send their requests and their journal, and receive the answers of the approvers, the
 * freeze and the policy. A machine can lie about itself. It cannot answer a request, read what
 * others sent, or change what it already sent without being noticed.
 */

import { createHash, createPublicKey, randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { hostname } from 'node:os';
import { publicKeyText } from '@mklamine/hawkeye-core/governor';
import type { AuditKind, GuardStore, StopOrder } from '@mklamine/hawkeye-core/protection';
import { approverNames } from '../governor/approvers.js';
import { machineKey } from '../governor/machine-key.js';
import { activePolicy, hashOf } from '../governor/policy-store.js';
import { signSource } from '../governor/signed.js';
import { loadMachineConfig } from '../guard.js';
import { queueAll } from '../monitor.js';
import {
  JOIN,
  MAX_BODY,
  readSync,
  SYNC,
  type Order,
  type SyncReply,
  type SyncRequest,
  type Welcome,
} from './protocol.js';

const INVITATION = 'team:invitation:';
const MACHINE = 'team:machine:';
const REQUEST = 'team:request:';
const HOUR = 60 * 60_000;

export interface Machine {
  name: string;
  joined: string;
  /** Last contact. */
  seen: string;
  version: string;
  mode: string;
  /** Last entry of its log kept here, and the hash it had. */
  seq: number;
  hash: string | null;
  /** Its log no longer matches what it sent before. */
  broken: string | null;
  /** Messages in a row that did not start from the last entry kept here. */
  lost: number;
}

const digest = (secret: string): string => createHash('sha256').update(secret).digest('hex');
const readMachine = (store: GuardStore, key: string): Machine | null => {
  const saved = store.unseal(key);
  return saved ? (JSON.parse(saved) as Machine) : null;
};

export const machines = (store: GuardStore): Machine[] =>
  store
    .list(MACHINE)
    .map(({ key }) => readMachine(store, key)!)
    .sort((a, b) => a.name.localeCompare(b.name));

/** A code that works once, within an hour. */
export function invite(store: GuardStore, name: string, by: string): string {
  if (!/^[\w.-]{1,40}$/.test(name))
    throw new Error('A machine name has letters, digits, and . _ - only');
  if (machines(store).some((m) => m.name === name))
    throw new Error(`${name} already joined: hawkeye team remove ${name}`);
  // Typed as an argument: it must not start with a dash.
  const code = randomBytes(32).toString('hex');
  store.seal(`${INVITATION}${digest(code)}`, JSON.stringify({ name, until: Date.now() + HOUR }));
  store.append({ kind: 'access', actor: by, tool: 'team', reason: `Machine ${name} invited` });
  return code;
}

const URL_KEY = 'team:url';

/** Where the other machines find this server, and the certificate they pin. */
export const announce = (store: GuardStore, url: string, fingerprint: string): void =>
  store.set(URL_KEY, JSON.stringify({ url, fingerprint }));

/** `hawkeye team serve` ran with this state. */
export const serves = (store: GuardStore): boolean => store.get(URL_KEY) !== null;

/** What `hawkeye team join` needs on the other machine. */
export function invitation(
  store: GuardStore,
  name: string,
  by: string,
): { url: string; code: string } {
  const saved = store.get(URL_KEY);
  if (!saved) throw new Error('Start the server first: hawkeye team serve --name <host>');
  const { url, fingerprint } = JSON.parse(saved) as { url: string; fingerprint: string };
  return { url, code: `${invite(store, name, by)}.${fingerprint}` };
}

export function removeMachine(store: GuardStore, name: string, by: string): boolean {
  const found = store.list(MACHINE).filter(({ key }) => readMachine(store, key)?.name === name);
  for (const { key } of found) store.forget(key);
  for (const { key, value } of store.list(`${REQUEST}${name}:`)) {
    store.settle(value, 'refused', by);
    store.forget(key);
  }
  if (found.length > 0)
    store.append({ kind: 'access', actor: by, tool: 'team', reason: `Machine ${name} removed` });
  return found.length > 0;
}

export function welcome(store: GuardStore, code: string): Welcome | null {
  const key = `${INVITATION}${digest(code)}`;
  const saved = store.unseal(key);
  if (!saved) return null;
  store.forget(key);
  const { name, until } = JSON.parse(saved) as { name: string; until: number };
  if (until < Date.now() || machines(store).some((m) => m.name === name)) return null;
  const token = randomBytes(32).toString('base64url');
  const now = new Date().toISOString();
  const machine: Machine = {
    name,
    joined: now,
    seen: now,
    version: '',
    mode: '',
    seq: 0,
    hash: null,
    broken: null,
    lost: 0,
  };
  store.seal(`${MACHINE}${digest(token)}`, JSON.stringify(machine));
  store.append({ kind: 'access', actor: name, tool: 'team', reason: `Machine ${name} joined` });
  return {
    token,
    machine: name,
    server: hostname(),
    key: publicKeyText(createPublicKey(machineKey(store.home))),
  };
}

/** What is wrong with the log of this machine, compared with what it sent before. */
function logProblem(machine: Machine, sync: SyncRequest): string | null {
  const { proof, entries } = sync;
  if (machine.lost > 0)
    return machine.lost > 2 ? 'it does not say what follows the last entry it sent' : null;
  if (machine.seq === 0) return null;
  if (proof.hash && proof.hash !== machine.hash)
    return `entry ${machine.seq} is not the one it sent before`;
  // Retention can remove the entry itself, but it always writes a new one.
  if (!proof.hash && entries.length === 0)
    return `entry ${machine.seq} is gone, and nothing follows`;
  let expected = machine.seq + 1;
  for (const { seq } of entries) {
    if (seq !== expected) return `entries ${expected} to ${seq - 1} are missing`;
    expected = seq + 1;
  }
  return null;
}

function keepEntries(store: GuardStore, machine: Machine, sync: SyncRequest): void {
  // One of the two went back in time, after a restore for example: the reply says where to start.
  machine.lost = sync.proof.seq === machine.seq ? 0 : machine.lost + 1;
  const problem = logProblem(machine, sync);
  if (problem && machine.broken !== problem) {
    const reason = `The log of ${machine.name} was changed: ${problem}`;
    store.append({ kind: 'error', actor: 'hawkeye', tool: 'team', reason });
    queueAll(store, loadMachineConfig(store.home).alerts, { event: 'audit_broken', reason });
  }
  // It stays marked: a clean message later does not repair the past.
  machine.broken = problem ?? machine.broken;
  if (machine.lost > 0) return;
  for (const entry of sync.entries) {
    if (entry.seq <= machine.seq) continue;
    store.append({
      // Never as our own kind: a machine must not write the history of this one.
      kind: 'team' satisfies AuditKind,
      actor: entry.actor,
      project: `${machine.name}:${entry.project ?? ''}`,
      session: entry.session && `${machine.name}:${entry.session}`,
      agent: entry.agent,
      tool: entry.tool,
      action: entry.action,
      decision: entry.decision,
      score: entry.score,
      reason: entry.reason,
      detail: {
        machine: machine.name,
        seq: entry.seq,
        time: entry.time,
        hash: entry.hash,
        kind: entry.kind,
        ...(entry.detail ? { detail: entry.detail } : {}),
      },
    });
    machine.seq = entry.seq;
    machine.hash = entry.hash;
  }
  // Once reported, a machine that rewrote its log is followed again.
  if (problem && sync.entries.length === 0) {
    machine.hash = sync.proof.hash;
    if (!sync.proof.hash) machine.seq = 0;
  }
}

function exchangeRequests(
  store: GuardStore,
  machine: Machine,
  { requests }: SyncRequest,
): SyncReply['answers'] {
  const prefix = `${REQUEST}${machine.name}:`;
  const answers: SyncReply['answers'] = [];
  for (const { id, status, by, ask } of requests) {
    const known = store.get(prefix + id);
    if (status !== 'pending') {
      if (known)
        store.settle(
          known,
          status === 'approved' ? 'used' : 'refused',
          `${by ?? 'somebody'} on ${machine.name}`,
        );
      store.forget(prefix + id);
      continue;
    }
    const mine = known ? store.approval(known) : null;
    if (!mine) {
      if (!ask) continue;
      const { created: _created, detail, ...rest } = ask;
      const asked = store.requestApproval({
        ...rest,
        fingerprint: `team:${machine.name}:${id}`,
        project: `${machine.name}:${ask.project}`,
        session: `${machine.name}:${ask.session}`,
        ...(detail
          ? { detail: { ...detail, facts: { machine: machine.name, ...detail.facts } } }
          : {}),
      });
      store.set(prefix + id, asked);
      queueAll(store, loadMachineConfig(store.home).alerts, {
        event: 'approval_needed',
        project: `${machine.name}:${ask.project}`,
        agent: ask.agent,
        tool: ask.tool,
        action: ask.action,
        reason: ask.reason,
        approvalId: asked,
      });
      continue;
    }
    const votes = mine.votes.map((v) => v.by);
    const refused = mine.status === 'refused';
    const agreedBy =
      mine.status === 'approved' && votes.length === 0 && mine.decidedBy ? [mine.decidedBy] : votes;
    if (refused || agreedBy.length > 0)
      answers.push({
        id,
        refusedBy: refused ? (mine.decidedBy ?? 'a person') : null,
        agreedBy: refused ? [] : agreedBy,
        scope: mine.scope ?? 'once',
      });
  }
  // The machine no longer waits for these.
  const listed = new Set(requests.map((r) => prefix + r.id));
  for (const { key, value } of store.list(prefix))
    if (!listed.has(key)) {
      store.settle(value, 'refused', `nobody: ${machine.name} no longer asks`);
      store.forget(key);
    }
  return answers;
}

const order = (stop: StopOrder | null | undefined): Order | null =>
  stop ? { by: stop.by, reason: stop.reason } : null;

/** `null` when the token is not the one of a machine. */
export function answerSync(store: GuardStore, token: string, body: unknown): SyncReply | null {
  const key = `${MACHINE}${digest(token)}`;
  const machine = readMachine(store, key);
  if (!machine) return null;
  const sync = readSync(body);
  keepEntries(store, machine, sync);
  const answers = exchangeRequests(store, machine, sync);
  Object.assign(machine, {
    seen: new Date().toISOString(),
    version: sync.version,
    mode: sync.mode,
  });
  store.seal(key, JSON.stringify(machine));

  const { policy, version } = activePolicy(store);
  return {
    after: machine.seq,
    answers,
    frozen: order(store.frozen()),
    stopped: order(store.stops().find((s) => s.target === '*')),
    approvers: approverNames(store, policy),
    policy:
      version && hashOf(version.source) !== sync.policy
        ? signSource(version.source, machineKey(store.home))
        : null,
  };
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error('Message too long');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

/** Answers machines. Gives false for any other address, which belongs to the dashboard. */
export async function teamRoute(
  store: GuardStore,
  req: IncomingMessage,
  res: ServerResponse,
  log: (text: string) => void,
): Promise<boolean> {
  if (req.url !== JOIN && req.url !== SYNC) return false;
  const send = (status: number, body: unknown): boolean => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
    return true;
  };
  if (req.method !== 'POST') return send(405, { error: 'Not allowed' });
  const token = /^Bearer ([\w-]{20,100})$/.exec(req.headers.authorization ?? '')?.[1];
  if (!token) return send(401, { error: 'Unknown machine' });
  let body: unknown;
  try {
    if (req.url === JOIN) {
      const done = welcome(store, token);
      if (!done) return send(401, { error: 'This invitation was used or has expired' });
      log(`${done.machine} joined`);
      return send(200, done);
    }
    // Known before its message is read.
    if (!readMachine(store, `${MACHINE}${digest(token)}`))
      return send(401, { error: 'Unknown machine' });
    body = await readBody(req);
    readSync(body);
  } catch (error) {
    return send(400, { error: error instanceof Error ? error.message : 'Damaged message' });
  }
  const reply = answerSync(store, token, body);
  return reply ? send(200, reply) : send(401, { error: 'Unknown machine' });
}
