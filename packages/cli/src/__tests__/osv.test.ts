import { describe, expect, it } from 'vitest';
import { lookupPackages, scanInstalled, type PackageRef } from '../osv.js';

/** Answers like OSV.dev and the registries did on 2026-12-24. */
function server(latest: Record<string, string>, asked: string[] = []): typeof fetch {
  const advisories: Record<string, { id: string; versions?: string[]; whole?: boolean }> = {
    chalk: { id: 'MAL-2025-46969', versions: ['5.6.1'] },
    'ai-document-translator': { id: 'MAL-2022-900', whole: true },
    'icomm-mobile': { id: 'MAL-2024-2500', versions: ['1.0.0'] },
  };
  return (async (input: string, init?: RequestInit) => {
    asked.push(input);
    if (input.endsWith('/querybatch')) {
      const { queries } = JSON.parse(String(init?.body)) as {
        queries: { package: { name: string }; version?: string }[];
      };
      return Response.json({
        results: queries.map(({ package: { name }, version }) => {
          const known = advisories[name];
          const hit = known && (!version || known.whole || known.versions?.includes(version));
          return hit ? { vulns: [{ id: 'GHSA-x' }, { id: known.id }] } : {};
        }),
      });
    }
    const [name, known] = Object.entries(advisories).find(([, a]) => input.endsWith(a.id)) ?? [];
    if (name && known)
      return Response.json({
        affected: [
          {
            package: { name },
            ...(known.whole
              ? { ranges: [{ events: [{ introduced: '0' }] }] }
              : { versions: known.versions }),
          },
        ],
      });
    const version = latest[/npmjs\.org\/(.+)\/latest$/.exec(input)?.[1] ?? ''];
    return version ? Response.json({ version }) : new Response('', { status: 404 });
  }) as typeof fetch;
}

const store = () => {
  const values = new Map<string, string>();
  return {
    get: (k: string) => values.get(k) ?? null,
    set: (k: string, v: string) => values.set(k, v),
  };
};
const npm = (name: string, version?: string): PackageRef => ({
  ecosystem: 'npm',
  name,
  ...(version ? { version } : {}),
});

describe('lookupPackages', () => {
  it('lets a popular package through although some of its versions were malicious', async () => {
    const request = server({ chalk: '5.6.2' });
    const packages = [npm('chalk'), npm('chalk', '^5.0.0'), npm('chalk', '5.6.2')];
    expect(await lookupPackages(packages, store(), request)).toEqual([]);
  });

  it('finds the malicious version, asked for or about to be installed', async () => {
    expect(await lookupPackages([npm('chalk', '5.6.1')], store(), server({}))).toEqual([
      'chalk@5.6.1',
    ]);
    const request = server({ 'icomm-mobile': '1.0.0' });
    expect(await lookupPackages([npm('icomm-mobile')], store(), request)).toEqual(['icomm-mobile']);
  });

  it('finds a package that is malicious as a whole, then answers without the network', async () => {
    const cache = store();
    const asked: string[] = [];
    const bad = [npm('ai-document-translator')];
    expect(await lookupPackages(bad, cache, server({}, asked))).toHaveLength(1);
    const before = asked.length;
    expect(await lookupPackages(bad, cache, server({}, asked))).toHaveLength(1);
    expect(asked).toHaveLength(before);
  });

  it('does not block, and remembers nothing, when OSV is down', async () => {
    const cache = store();
    const down = (async () => new Response('', { status: 503 })) as typeof fetch;
    expect(await lookupPackages([npm('chalk', '5.6.1')], cache, down)).toEqual([]);
    expect(await lookupPackages([npm('chalk', '5.6.1')], cache, server({}))).toHaveLength(1);
  });
});

describe('scanInstalled', () => {
  const chalk = { ecosystem: 'npm', name: 'chalk', version: '5.6.1' };

  it('names the advisory', async () => {
    const fine = { ...chalk, version: '5.6.2' };
    expect(await scanInstalled([fine, chalk], server({}))).toEqual([
      { name: 'chalk', version: '5.6.1', id: 'MAL-2025-46969' },
    ]);
  });

  it('fails instead of calling the lockfile clean', async () => {
    const down = (async () => new Response('', { status: 503 })) as typeof fetch;
    await expect(scanInstalled([chalk], down)).rejects.toThrow('503');
  });
});
