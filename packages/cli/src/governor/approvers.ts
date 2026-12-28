/**
 * People who can answer the governor, each with a personal code.
 *
 * Every program of this account can call `hawkeye approve`. The code is what an agent does not
 * have. It is typed in the terminal, never given as an argument, and stored as a scrypt hash.
 */

import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { GovernorPolicy } from '@mklamine/hawkeye-core/governor';
import type { GuardStore } from '@mklamine/hawkeye-core/protection';

const KEY = 'governor:approvers';
const FAILURES = 'governor:failures:';
const MAX_FAILURES = 5;
const LOCK = 10 * 60_000;

interface Approver {
  name: string;
  salt: string;
  hash: string;
}

const derive = (code: string, salt: string): Buffer => scryptSync(code.normalize('NFKC'), salt, 32);

export function approvers(store: GuardStore): Approver[] {
  return JSON.parse(store.unseal(KEY) ?? '[]') as Approver[];
}

const TEAM = 'team:approvers';

/** People who can answer on the team server, as it last said. */
export const teamApprovers = (store: GuardStore): string[] =>
  JSON.parse(store.unseal(TEAM) ?? '[]') as string[];

export function setTeamApprovers(store: GuardStore, names: string[] | null): void {
  if (names) store.seal(TEAM, JSON.stringify(names));
  else store.forget(TEAM);
}

/** Why an answer given on this machine does not count, or null. */
export function answerProblem(store: GuardStore, policy: GovernorPolicy): string | null {
  return policy.approvals.from === 'team' && store.get('team:server') !== null
    ? 'Answers only come from the team server: the policy says approvals.from: team'
    : null;
}

/** Everybody who can be told apart, here, on the team server or on Slack. */
export function approverNames(store: GuardStore, policy: GovernorPolicy): string[] {
  return [
    ...new Set([
      ...approvers(store).map((a) => a.name),
      ...teamApprovers(store),
      ...Object.values(policy.slack?.approvers ?? {}),
    ]),
  ];
}

export function addApprover(store: GuardStore, name: string, code: string, by: string): void {
  if (!/^[\w.@-]{1,40}$/.test(name))
    throw new Error('A name has letters, digits, and . _ @ - only');
  if (code.length < 6) throw new Error('The code must have at least 6 characters');
  const list = approvers(store);
  if (list.some((a) => a.name === name)) throw new Error(`${name} already exists: remove it first`);
  const salt = randomBytes(16).toString('hex');
  list.push({ name, salt, hash: derive(code, salt).toString('hex') });
  store.seal(KEY, JSON.stringify(list));
  store.append({ kind: 'access', actor: by, tool: 'governor', reason: `Approver ${name} added` });
}

export function removeApprover(store: GuardStore, name: string, by: string): boolean {
  const list = approvers(store);
  const next = list.filter((a) => a.name !== name);
  if (next.length === list.length) return false;
  store.seal(KEY, JSON.stringify(next));
  store.append({ kind: 'access', actor: by, tool: 'governor', reason: `Approver ${name} removed` });
  return true;
}

/** Throws unless this is the code of this person. Locks for a while after five errors. */
export function checkCode(store: GuardStore, name: string, code: string): void {
  const key = `${FAILURES}${name}`;
  const [count = 0, at = 0] = JSON.parse(store.get(key) ?? '[0,0]') as number[];
  const recent = Date.now() - at < LOCK ? count : 0;
  if (recent >= MAX_FAILURES) throw new Error(`Too many wrong codes for ${name}: wait 10 minutes`);
  const found = approvers(store).find((a) => a.name === name);
  const good =
    found !== undefined &&
    timingSafeEqual(derive(code, found.salt), Buffer.from(found.hash, 'hex'));
  if (good) {
    store.forget(key);
    return;
  }
  store.set(key, JSON.stringify([recent + 1, Date.now()]));
  store.append({ kind: 'access', actor: name, tool: 'governor', reason: 'Wrong approval code' });
  throw new Error('Wrong name or code');
}
