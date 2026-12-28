/**
 * What a machine and its team server say to each other. The machine always calls.
 *
 * The server believes nothing of a machine: every text is cut, and kept as the word of that
 * machine. The machine believes its server: a person joined it, and pinned its certificate.
 */

import type { ApprovalScope, GovernedApproval, StopOrder } from '@mklamine/hawkeye-core/protection';
import type { Bundle } from '../governor/signed.js';

export const JOIN = '/team/join';
export const SYNC = '/team/sync';
export const MAX_BODY = 8 * 1024 * 1024;
export const BATCH = 200;

export interface Welcome {
  token: string;
  machine: string;
  /** Name of the server, for people. */
  server: string;
  /** Key that signs the policies it sends. */
  key: string;
}

/** A request of an agent, or how it ended on its machine. */
export interface MemberRequest {
  id: string;
  status: 'pending' | 'approved' | 'refused';
  by: string | null;
  ask: {
    project: string;
    session: string;
    agent: string;
    tool: string;
    action: string;
    reason: string;
    score: number;
    created: string;
    detail: GovernedApproval | null;
  } | null;
}

export interface MemberEntry {
  seq: number;
  time: string;
  hash: string;
  kind: string;
  actor: string;
  project: string | null;
  session: string | null;
  agent: string | null;
  tool: string | null;
  action: string | null;
  decision: 'allow' | 'ask' | 'deny' | null;
  score: number | null;
  reason: string | null;
  detail: Record<string, unknown> | null;
}

export interface SyncRequest {
  version: string;
  mode: string;
  /** Policy in force, to receive the text only when it differs. */
  policy: string | null;
  /** Hash its log has now for the last entry the server acknowledged. */
  proof: { seq: number; hash: string | null };
  entries: MemberEntry[];
  requests: MemberRequest[];
}

export interface Answer {
  id: string;
  refusedBy: string | null;
  agreedBy: string[];
  scope: ApprovalScope;
}

export type Order = Pick<StopOrder, 'by' | 'reason'>;

export interface SyncReply {
  /** Last entry of this machine that the server keeps. */
  after: number;
  answers: Answer[];
  /** Nothing may change. */
  frozen: Order | null;
  /** Every agent is stopped. */
  stopped: Order | null;
  approvers: string[];
  policy: Bundle | null;
}

// ── Reading what a machine sent ──

const isMap = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.slice(0, max) : '';
const maybe = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value ? value.slice(0, max) : null;
const texts = (value: unknown, max: number, count: number): string[] =>
  Array.isArray(value) ? value.slice(0, count).map((v) => text(v, max)) : [];

function readDetail(value: unknown): GovernedApproval | null {
  if (!isMap(value)) return null;
  const confirm = maybe(value.confirm, 300);
  return {
    effect: text(value.effect, 40),
    environment: text(value.environment, 100),
    facts: Object.fromEntries(
      Object.entries(isMap(value.facts) ? value.facts : {})
        .slice(0, 20)
        .map(([name, fact]) => [name.slice(0, 40), text(fact, 300)]),
    ),
    resources: texts(value.resources, 300, 50),
    preview: text(value.preview, 4000),
    intent: maybe(value.intent, 1000),
    people: value.people === 2 ? 2 : 1,
    onceOnly: value.onceOnly !== false,
    confirm,
  };
}

/** Throws when it is not a message of a machine. */
export function readSync(value: unknown): SyncRequest {
  if (!isMap(value) || !isMap(value.proof)) throw new Error('Not a message of a machine');
  const entries = (Array.isArray(value.entries) ? value.entries : [])
    .slice(0, BATCH)
    .map((entry: unknown): MemberEntry => {
      if (!isMap(entry) || !Number.isSafeInteger(entry.seq)) throw new Error('Damaged entry');
      const decision = entry.decision;
      return {
        seq: entry.seq as number,
        time: text(entry.time, 40),
        hash: text(entry.hash, 64),
        kind: text(entry.kind, 20),
        actor: text(entry.actor, 200),
        project: maybe(entry.project, 500),
        session: maybe(entry.session, 200),
        agent: maybe(entry.agent, 200),
        tool: maybe(entry.tool, 200),
        action: maybe(entry.action, 2000),
        decision:
          decision === 'allow' || decision === 'ask' || decision === 'deny' ? decision : null,
        score: typeof entry.score === 'number' ? entry.score : null,
        reason: maybe(entry.reason, 1000),
        detail:
          isMap(entry.detail) && JSON.stringify(entry.detail).length <= 20_000
            ? entry.detail
            : null,
      };
    });
  const requests = (Array.isArray(value.requests) ? value.requests : [])
    .slice(0, 200)
    .map((request: unknown): MemberRequest => {
      if (!isMap(request) || !/^[0-9a-f]{8}$/.test(String(request.id)))
        throw new Error('Damaged request');
      const { ask, status } = request;
      return {
        id: request.id as string,
        status: status === 'approved' || status === 'refused' ? status : 'pending',
        by: maybe(request.by, 200),
        ask: isMap(ask)
          ? {
              project: text(ask.project, 500),
              session: text(ask.session, 200),
              agent: text(ask.agent, 200),
              tool: text(ask.tool, 200),
              action: text(ask.action, 2000),
              reason: text(ask.reason, 1000),
              score: typeof ask.score === 'number' ? ask.score : 1,
              created: text(ask.created, 40),
              detail: readDetail(ask.detail),
            }
          : null,
      };
    });
  return {
    version: text(value.version, 40),
    mode: text(value.mode, 20),
    policy: maybe(value.policy, 64),
    proof: {
      seq: Number.isSafeInteger(value.proof.seq) ? (value.proof.seq as number) : 0,
      hash: maybe(value.proof.hash, 64),
    },
    entries,
    requests,
  };
}
