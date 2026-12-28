/**
 * Passports given on this machine. Only the hash of a token is stored: whoever holds the token holds
 * the passport, and can pass a narrower one to somebody else.
 */

import { createHash, createPublicKey, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  chainProblem,
  publicKeyText,
  readRights,
  signPassport,
  widerThan,
  type Passport,
  type PassportRights,
  type SignedPassport,
} from '@mklamine/hawkeye-core/governor';
import type { GuardStore } from '@mklamine/hawkeye-core/protection';
import { machineKey } from './machine-key.js';

const KEY = 'passport:';
const COST = 'passport-cost:';
const HOUR = 60 * 60_000;
const MAX_DEPTH = 8;

export interface StoredPassport extends SignedPassport {
  hash: string;
  revoked?: { by: string; time: string };
}

export interface Holder {
  passport: Passport;
  /** From the one a person gave to this one. */
  chain: StoredPassport[];
  /** Why it cannot be used anymore, or null. */
  problem: string | null;
}

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
const read = (store: GuardStore, id: string): StoredPassport | null => {
  const text = store.unseal(`${KEY}${id}`);
  return text === null ? null : (JSON.parse(text) as StoredPassport);
};

function chainOf(store: GuardStore, id: string): StoredPassport[] {
  const chain: StoredPassport[] = [];
  for (let next: string | undefined = id; next; next = chain[0]!.passport.parent) {
    const found = read(store, next);
    if (!found || chain.length > MAX_DEPTH)
      throw new Error(`the passport ${next} is not known here`);
    chain.unshift(found);
  }
  return chain;
}

export const passportCost = (store: GuardStore, id: string): number =>
  Number(store.get(`${COST}${id}`) ?? 0);

export function holderOf(store: GuardStore, id: string): Holder {
  const chain = chainOf(store, id);
  const revoked = chain.find((p) => p.revoked);
  const spent = chain.find(
    ({ passport: p }) => p.budget !== undefined && passportCost(store, p.id) >= p.budget,
  );
  const key = publicKeyText(createPublicKey(machineKey(store.home)));
  return {
    passport: chain.at(-1)!.passport,
    chain,
    problem: revoked
      ? `the passport ${revoked.passport.id} was revoked by ${revoked.revoked!.by}`
      : (chainProblem(chain, Date.now(), key) ??
        (spent
          ? `the passport ${spent.passport.id} spent its $${spent.passport.budget} budget`
          : null)),
  };
}

function idOf(store: GuardStore, token: string): string {
  const [, id = '', secret = ''] = /^hkp_([0-9a-f]{8})_([\w-]{32})$/.exec(token) ?? [];
  const found = id ? read(store, id) : null;
  if (!found || !timingSafeEqual(Buffer.from(sha(secret)), Buffer.from(found.hash)))
    throw new Error('this passport is not valid');
  return id;
}

/**
 * Passport of a session. The first one it shows is remembered: later it can only show one that
 * comes from it, and showing none changes nothing.
 */
export function sessionPassport(
  store: GuardStore,
  session: string,
  token = process.env.HAWKEYE_PASSPORT,
): Holder | null {
  const known = store.session(session).passport;
  if (!token) return known ? holderOf(store, known) : null;
  const id = idOf(store, token);
  const holder = holderOf(store, id);
  if (known && known !== id && !holder.chain.some((p) => p.passport.id === known))
    return {
      ...holder,
      problem: `this session works under the passport ${known}, and ${id} does not come from it`,
    };
  if (!known) store.updateSession(session, (state) => ({ ...state, passport: id }));
  return holder;
}

export interface NewPassport extends PassportRights {
  agent: string;
  owner: string;
  mandate: string;
  model?: string;
  hours: number;
}

export function issuePassport(
  store: GuardStore,
  wanted: NewPassport,
  parentToken?: string,
): { token: string; signed: SignedPassport } {
  const { hours, ...rest } = wanted;
  const parent = parentToken ? holderOf(store, idOf(store, parentToken)) : null;
  if (parent?.problem) throw new Error(parent.problem);
  if (parent && parent.chain.length >= MAX_DEPTH) throw new Error('This chain is too long');
  const problems = readRights(rest);
  if (!(hours > 0 && hours <= 24 * 365)) problems.push('it must last between 0 and 8760 hours');
  if (!wanted.mandate.trim()) problems.push('say what the agent is sent to do');
  if (problems.length > 0) throw new Error(problems.join('; '));
  const now = Date.now();
  const end = now + hours * HOUR;
  const limit = parent ? Date.parse(parent.passport.expires) : Infinity;
  const passport: Passport = {
    format: 'hawkeye-passport',
    version: 1,
    id: randomBytes(4).toString('hex'),
    ...rest,
    mandate: wanted.mandate.slice(0, 500),
    issued: new Date(now).toISOString(),
    expires: new Date(Math.min(end, limit)).toISOString(),
    ...(parent ? { parent: parent.passport.id } : {}),
  };
  const wider = parent ? widerThan(passport, parent.passport) : null;
  if (wider) throw new Error(wider);
  const secret = randomBytes(24).toString('base64url');
  const signed = signPassport(passport, machineKey(store.home));
  store.append({
    kind: 'access',
    actor: parent ? parent.passport.agent : passport.owner,
    agent: passport.agent,
    tool: 'passport',
    action: `passport ${passport.id} for ${passport.agent}`,
    reason: parent
      ? `Delegated from ${parent.passport.id}, ${passport.owner} answers for it`
      : 'Passport issued',
    detail: { ...passport },
  });
  store.seal(`${KEY}${passport.id}`, JSON.stringify({ ...signed, hash: sha(secret) }));
  return { token: `hkp_${passport.id}_${secret}`, signed };
}

export function listPassports(store: GuardStore): Holder[] {
  return store
    .list(KEY)
    .map(({ key }) => holderOf(store, key.slice(KEY.length)))
    .sort((a, b) => (a.passport.issued < b.passport.issued ? 1 : -1));
}

/** Also ends every passport that comes from it. Gives their number. */
export function revokePassport(store: GuardStore, id: string, by: string): number {
  const found = read(store, id);
  if (!found) throw new Error(`No passport ${id}`);
  const ended = listPassports(store).filter(
    (h) => !h.problem && h.chain.some((p) => p.passport.id === id),
  ).length;
  if (found.revoked) return 0;
  store.seal(
    `${KEY}${id}`,
    JSON.stringify({ ...found, revoked: { by, time: new Date().toISOString() } }),
  );
  store.append({
    kind: 'access',
    actor: by,
    agent: found.passport.agent,
    tool: 'passport',
    action: `passport ${id} for ${found.passport.agent}`,
    reason: `Passport revoked, ${ended} ended with it`,
  });
  return ended;
}

/** Counts what a session spent, for its passport and for all those above. */
export function chargePassport(store: GuardStore, id: string, cost: number): void {
  for (const { passport } of chainOf(store, id))
    store.set(`${COST}${passport.id}`, String(passportCost(store, passport.id) + cost));
}
