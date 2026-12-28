/**
 * Asks OSV.dev if a package is a known malicious one, before it is installed.
 * Only package names and versions leave the machine. Turn it off with HAWKEYE_OSV=off.
 */

import type { GuardStore } from '@mklamine/hawkeye-core/protection';

export interface PackageRef {
  ecosystem: string;
  name: string;
  version?: string;
}

interface Advisory {
  affected?: {
    package?: { name?: string };
    versions?: string[];
    ranges?: { events?: Record<string, string>[] }[];
  }[];
}

const API = 'https://api.osv.dev/v1';
/** For the whole check: the agent waits. */
const TIMEOUT = 2500;
const DAY = 24 * 60 * 60_000;
/** OSV accepts 1000 queries at once. */
const BATCH = 1000;

type Cached = { at: number; malicious: string | null };

const label = (p: PackageRef): string => (p.version ? `${p.name}@${p.version}` : p.name);
const cacheKey = (p: PackageRef): string => `osv:${p.ecosystem}:${label(p)}`;
/** A range or a tag such as `latest` is not a version. */
const isExact = (version?: string): version is string =>
  version !== undefined && /^\d+(\.\d+)+[\w.+-]*$/.test(version);

/** One malicious advisory for each package, or null. The order is kept. */
async function query(
  packages: PackageRef[],
  request: typeof fetch,
  signal: AbortSignal,
): Promise<(string | null)[]> {
  const response = await request(`${API}/querybatch`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      queries: packages.map(({ ecosystem, name, version }) => ({
        package: { ecosystem, name },
        ...(isExact(version) ? { version } : {}),
      })),
    }),
    signal,
  });
  if (!response.ok) throw new Error(`OSV answered ${response.status}`);
  const { results = [] } = (await response.json()) as {
    results?: { vulns?: { id: string }[] }[];
  };
  return packages.map(
    (_, i) => results[i]?.vulns?.find((v) => v.id.startsWith('MAL-'))?.id ?? null,
  );
}

/** What an install without a version would bring. */
async function latest(
  { ecosystem, name }: PackageRef,
  request: typeof fetch,
  signal: AbortSignal,
): Promise<string | null> {
  const path = encodeURIComponent(name);
  if (ecosystem === 'npm') {
    const reply = await request(`https://registry.npmjs.org/${path}/latest`, { signal });
    return reply.ok ? (((await reply.json()) as { version?: string }).version ?? null) : null;
  }
  if (ecosystem === 'PyPI') {
    const reply = await request(`https://pypi.org/pypi/${path}/json`, { signal });
    return reply.ok
      ? (((await reply.json()) as { info?: { version?: string } }).info?.version ?? null)
      : null;
  }
  return null;
}

/**
 * Popular packages such as `chalk` or `axios` have an advisory for the few versions published by
 * an attacker. Asking about the name alone finds it, but a normal install is safe.
 */
async function hitsInstall(
  item: PackageRef,
  id: string,
  request: typeof fetch,
  signal: AbortSignal,
): Promise<boolean> {
  const reply = await request(`${API}/vulns/${encodeURIComponent(id)}`, { signal });
  if (!reply.ok) throw new Error(`OSV answered ${reply.status}`);
  const affected = ((await reply.json()) as Advisory).affected ?? [];
  const mine = affected.filter((entry) => entry.package?.name === item.name);
  const whole = mine.some((entry) =>
    entry.ranges?.some(
      ({ events = [] }) =>
        events.some((event) => event.introduced === '0') &&
        !events.some((event) => event.fixed ?? event.last_affected),
    ),
  );
  if (whole) return true;
  const versions = mine.flatMap((entry) => entry.versions ?? []);
  const next = versions.length > 0 ? await latest(item, request, signal) : null;
  return next !== null && versions.includes(next);
}

/** Returns the malicious ones as `name` or `name@version`. Offline, it answers from its cache. */
export async function lookupPackages(
  packages: PackageRef[],
  store: Pick<GuardStore, 'get' | 'set'>,
  request: typeof fetch = fetch,
): Promise<string[]> {
  const found: string[] = [];
  const unknown: PackageRef[] = [];
  for (const item of packages.slice(0, 100)) {
    const cached = JSON.parse(store.get(cacheKey(item)) ?? 'null') as Cached | null;
    if (cached?.malicious) found.push(label(item));
    else if (!cached || Date.now() - cached.at > DAY) unknown.push(item);
  }
  if (unknown.length === 0 || process.env.HAWKEYE_OSV === 'off') return found;

  try {
    const signal = AbortSignal.timeout(TIMEOUT);
    const ids = await query(unknown, request, signal);
    await Promise.all(
      unknown.map(async (item, i) => {
        let id = ids[i] ?? null;
        if (id && !isExact(item.version) && !(await hitsInstall(item, id, request, signal)))
          id = null;
        store.set(
          cacheKey(item),
          JSON.stringify({ at: Date.now(), malicious: id } satisfies Cached),
        );
        if (id) found.push(label(item));
      }),
    );
  } catch {
    // Offline or too slow. The install still shows up as a new dependency.
  }
  return found;
}

/** Checks a whole lockfile. Unlike the hook, it fails when OSV cannot answer. */
export async function scanInstalled(
  packages: Required<PackageRef>[],
  request: typeof fetch = fetch,
): Promise<{ name: string; version: string; id: string }[]> {
  const found: { name: string; version: string; id: string }[] = [];
  for (let at = 0; at < packages.length; at += BATCH) {
    const batch = packages.slice(at, at + BATCH);
    const ids = await query(batch, request, AbortSignal.timeout(30_000));
    for (const [i, { name, version }] of batch.entries())
      if (ids[i]) found.push({ name, version, id: ids[i] });
  }
  return found;
}
