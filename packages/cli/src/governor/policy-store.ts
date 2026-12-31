/**
 * The policy in force. It is the last version a person accepted, kept sealed in `guard.db`:
 * editing `hawkeye.yaml` changes nothing until `hawkeye governor apply`.
 */

import { createHash } from 'node:crypto';
import { DEFAULT_GOVERNOR_POLICY, type GovernorPolicy } from '@mklamine/hawkeye-core/governor';
import type { GuardStore } from '@mklamine/hawkeye-core/protection';

const ACTIVE = 'governor:active';
const VERSION = 'governor:version:';

export interface PolicyVersion {
  number: number;
  time: string;
  by: string;
  /** Text of the file, kept to show it again and to go back to it. */
  source: string;
  hash: string;
  policy: GovernorPolicy;
  /** Name of the key that signed it, or null. */
  signedBy: string | null;
  /** Number of the version this one brings back. */
  restores?: number;
}

export interface ActivePolicy {
  policy: GovernorPolicy;
  version: PolicyVersion | null;
  /** The stored policy was changed or removed behind our back. */
  altered: string | null;
}

export const hashOf = (source: string): string =>
  createHash('sha256').update(source).digest('hex').slice(0, 16);

export function activePolicy(store: GuardStore): ActivePolicy {
  // What we fall back to when the policy cannot be trusted: strict, never `observe`.
  const strict = (altered: string): ActivePolicy => ({
    policy: { ...DEFAULT_GOVERNOR_POLICY, mode: 'enforce' },
    version: null,
    altered,
  });
  try {
    const text = store.unseal(ACTIVE);
    if (text !== null) {
      const version = JSON.parse(text) as PolicyVersion;
      // A policy accepted before a setting existed gets the default of that setting.
      const policy = {
        ...DEFAULT_GOVERNOR_POLICY,
        ...version.policy,
        contain: { ...DEFAULT_GOVERNOR_POLICY.contain, ...version.policy.contain },
      };
      return { policy, version, altered: null };
    }
    // Deleting the policy must not bring back the observe mode.
    if (store.entries({ kind: 'policy', limit: 1000 }).some((e) => e.tool === 'governor'))
      return strict('the policy in force was removed');
    return { policy: DEFAULT_GOVERNOR_POLICY, version: null, altered: null };
  } catch (error) {
    return strict(error instanceof Error ? error.message : String(error));
  }
}

export function policyHistory(store: GuardStore): PolicyVersion[] {
  return store
    .list(VERSION)
    .flatMap(({ key }) => {
      try {
        return [JSON.parse(store.unseal(key)!) as PolicyVersion];
      } catch {
        // A damaged old version cannot be restored, and the others still can.
        return [];
      }
    })
    .sort((a, b) => b.number - a.number);
}

export function activate(
  store: GuardStore,
  next: Pick<PolicyVersion, 'by' | 'source' | 'policy' | 'signedBy' | 'restores'>,
): PolicyVersion {
  const version: PolicyVersion = {
    ...next,
    number: (policyHistory(store)[0]?.number ?? 0) + 1,
    time: new Date().toISOString(),
    hash: hashOf(next.source),
  };
  store.append({
    kind: 'policy',
    actor: next.by,
    tool: 'governor',
    action: `policy version ${version.number} (${version.hash}), mode ${next.policy.mode}`,
    reason: next.restores ? `Version ${next.restores} restored` : 'Governor policy applied',
    detail: {
      version: version.number,
      hash: version.hash,
      mode: next.policy.mode,
      signedBy: next.signedBy,
    },
  });
  store.seal(`${VERSION}${String(version.number).padStart(6, '0')}`, JSON.stringify(version));
  store.seal(ACTIVE, JSON.stringify(version));
  return version;
}
