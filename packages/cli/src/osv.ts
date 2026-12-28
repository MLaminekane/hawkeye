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

const ENDPOINT = 'https://api.osv.dev/v1/querybatch';
const TIMEOUT = 1500;
const DAY = 24 * 60 * 60_000;

type Cached = { at: number; malicious: string | null };

const label = (p: PackageRef): string => (p.version ? `${p.name}@${p.version}` : p.name);
const cacheKey = (p: PackageRef): string => `osv:${p.ecosystem}:${label(p)}`;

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
    const response = await request(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        queries: unknown.map(({ ecosystem, name, version }) => ({
          package: { ecosystem, name },
          // A range or a tag such as `latest` is not a version: ask about the whole package.
          ...(version && /^\d+(\.\d+)+[\w.+-]*$/.test(version) ? { version } : {}),
        })),
      }),
      signal: AbortSignal.timeout(TIMEOUT),
    });
    if (!response.ok) return found;
    const { results = [] } = (await response.json()) as {
      results?: { vulns?: { id: string }[] }[];
    };
    for (const [i, item] of unknown.entries()) {
      const id = results[i]?.vulns?.find((v) => v.id.startsWith('MAL-'))?.id ?? null;
      store.set(cacheKey(item), JSON.stringify({ at: Date.now(), malicious: id } satisfies Cached));
      if (id) found.push(label(item));
    }
  } catch {
    // Offline or too slow. The install still shows up as a new dependency.
  }
  return found;
}
