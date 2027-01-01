/**
 * Who may use the dashboard and its API.
 *
 * Only hashes are stored, in `~/.hawkeye/guard.db`. A browser signs in with a link that works
 * once and receives a cookie that scripts cannot read. Scripts use a token.
 */

import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { GuardStore } from '@mklamine/hawkeye-core/protection';

export const ROLES = ['viewer', 'operator', 'admin'] as const;
/** viewer reads, operator approves and stops, admin changes the settings. */
export type Role = (typeof ROLES)[number];

export interface Identity {
  name: string;
  role: Role;
}

interface Grant extends Identity {
  kind: 'link' | 'browser' | 'token';
  created: string;
  /** Milliseconds, or null when it does not end. */
  expires: number | null;
  /** The Mac application: its access ends when it quits. */
  app?: true;
}

const PREFIX = 'access:';
const MINUTE = 60_000;
const LINK_LIFETIME = 10 * MINUTE;
const BROWSER_LIFETIME = 30 * 24 * 60 * MINUTE;
const COOKIE = 'hawkeye_session';

const keyOf = (secret: string): string =>
  PREFIX + createHash('sha256').update(secret).digest('hex');

function create(store: GuardStore, grant: Omit<Grant, 'created'>): string {
  const secret = randomBytes(32).toString('base64url');
  store.set(keyOf(secret), JSON.stringify({ ...grant, created: new Date().toISOString() }));
  return secret;
}

function read(store: GuardStore, secret: string): Grant | null {
  if (!secret) return null;
  const value = store.get(keyOf(secret));
  if (!value) return null;
  const grant = JSON.parse(value) as Grant;
  if (grant.expires === null || grant.expires > Date.now()) return grant;
  store.forget(keyOf(secret));
  return null;
}

export function createLink(store: GuardStore, who: Identity, app = false): string {
  return create(store, {
    ...who,
    kind: 'link',
    expires: Date.now() + LINK_LIFETIME,
    ...(app ? { app: true } : {}),
  });
}

/** Ends what the Mac application received: at its end, and at its start in case it crashed before. */
export function endAppAccess(store: GuardStore): void {
  for (const { key, value } of store.list(PREFIX))
    if ((JSON.parse(value) as Grant).app) store.forget(key);
}

export function createToken(store: GuardStore, who: Identity, days: number | null): string {
  store.append({
    kind: 'access',
    actor: who.name,
    reason: `API token created with the role ${who.role}`,
  });
  return create(store, {
    ...who,
    kind: 'token',
    expires: days === null ? null : Date.now() + days * 24 * 60 * MINUTE,
  });
}

/** Uses the link up. Returns the `Set-Cookie` header, or null when the link is not valid. */
export function signIn(store: GuardStore, code: string, secure: boolean): string | null {
  const grant = read(store, code);
  if (grant?.kind !== 'link') return null;
  store.forget(keyOf(code));
  const { name, role, app } = grant;
  const secret = create(store, {
    name,
    role,
    kind: 'browser',
    expires: Date.now() + BROWSER_LIFETIME,
    ...(app ? { app } : {}),
  });
  store.append({ kind: 'access', actor: name, reason: `Signed in to the dashboard as ${role}` });
  return `${COOKIE}=${secret}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${BROWSER_LIFETIME / 1000}${secure ? '; Secure' : ''}`;
}

export function identify(
  store: GuardStore,
  req: Pick<IncomingMessage, 'headers'>,
): Identity | null {
  const bearer = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
  const cookie = (req.headers.cookie ?? '')
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${COOKIE}=`))
    ?.slice(COOKIE.length + 1);
  const grant = bearer ? read(store, bearer) : cookie ? read(store, cookie) : null;
  if (!grant || grant.kind !== (bearer ? 'token' : 'browser')) return null;
  return { name: grant.name, role: grant.role };
}

export const allows = (role: Role, needed: Role): boolean =>
  ROLES.indexOf(role) >= ROLES.indexOf(needed);

export interface GrantInfo extends Grant {
  id: string;
}

export function listAccess(store: GuardStore): GrantInfo[] {
  return store
    .list(PREFIX)
    .map(({ key, value }) => ({
      id: key.slice(PREFIX.length, PREFIX.length + 8),
      ...JSON.parse(value),
    }))
    .filter((g: GrantInfo) => g.kind !== 'link' && (g.expires === null || g.expires > Date.now()));
}

/** Ends the access of a person (by name) or of one browser or token (by id). */
export function revokeAccess(store: GuardStore, target: string, by: string): number {
  const matches = store.list(PREFIX).filter(({ key, value }) => {
    const grant = JSON.parse(value) as Grant;
    return grant.name === target || key.slice(PREFIX.length, PREFIX.length + 8) === target;
  });
  for (const { key } of matches) store.forget(key);
  if (matches.length > 0)
    store.append({ kind: 'access', actor: by, reason: `Access of ${target} removed` });
  return matches.length;
}

/**
 * A page from another site, or from another local program, must not use the cookie. `localhost`
 * on another port counts as the same site for cookies, so the origin has to match exactly.
 */
export function isAllowedOrigin(req: Pick<IncomingMessage, 'headers'>): boolean {
  const { origin, host } = req.headers;
  if (!origin) return true;
  try {
    return Boolean(host) && new URL(origin).host === host;
  } catch {
    return false;
  }
}
