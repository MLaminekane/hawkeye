/** Policies that travel: signed on one machine, checked on another. */

import { createPublicKey, sign, verify, type KeyObject } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import {
  publicKeyText,
  readGovernorPolicy,
  stable,
  type GovernorPolicy,
} from '@mklamine/hawkeye-core/governor';
import type { GuardStore } from '@mklamine/hawkeye-core/protection';

const KEYS = 'governor:signers';

export interface Bundle {
  format: 'hawkeye-policy';
  source: string;
  key: string;
  signature: string;
}

const signers = (store: GuardStore): Record<string, string> =>
  JSON.parse(store.unseal(KEYS) ?? '{}') as Record<string, string>;

/** People whose signature is needed. Empty: a person at this machine is enough. */
export const signerNames = (store: GuardStore): string[] => Object.values(signers(store));

const readKey = (key: string): KeyObject =>
  createPublicKey({ key: Buffer.from(key, 'base64'), type: 'spki', format: 'der' });

/** From then on, this machine only accepts signed policies. */
export function trustSignerKey(store: GuardStore, name: string, key: string, by: string): void {
  readKey(key);
  store.seal(KEYS, JSON.stringify({ ...signers(store), [key]: name }));
  store.append({
    kind: 'policy',
    actor: by,
    tool: 'governor',
    reason: `Policies signed by ${name} are accepted, others are not`,
  });
}

export function forgetSignerKey(store: GuardStore, key: string, by: string): void {
  const { [key]: name, ...others } = signers(store);
  if (name === undefined) return;
  store.seal(KEYS, JSON.stringify(others));
  store.append({
    kind: 'policy',
    actor: by,
    tool: 'governor',
    reason: `Policies signed by ${name} are no longer accepted`,
  });
}

export const signSource = (source: string, key: KeyObject): Bundle => ({
  format: 'hawkeye-policy',
  source,
  key: publicKeyText(createPublicKey(key)),
  signature: sign(null, Buffer.from(stable(source)), key).toString('base64'),
});

/** Throws unless a trusted key signed exactly this text. */
export function openBundle(
  store: GuardStore,
  bundle: Partial<Bundle>,
): { source: string; signedBy: string } {
  if (
    bundle?.format !== 'hawkeye-policy' ||
    typeof bundle.source !== 'string' ||
    typeof bundle.key !== 'string' ||
    typeof bundle.signature !== 'string'
  )
    throw new Error('This is not a signed policy');
  const trusted = signers(store);
  if (!Object.hasOwn(trusted, bundle.key))
    throw new Error('Signed with a key this machine does not trust');
  const good = verify(
    null,
    Buffer.from(stable(bundle.source)),
    readKey(bundle.key),
    Buffer.from(bundle.signature, 'base64'),
  );
  if (!good) throw new Error('The signature is not valid: the file was changed');
  return { source: bundle.source, signedBy: trusted[bundle.key]! };
}

/** Text of a policy file and who signed it. Once a signer is trusted, only signed files count. */
export function readSource(
  store: GuardStore,
  file: string,
): { source: string; signedBy: string | null } {
  if (!existsSync(file)) throw new Error(`${file} does not exist: hawkeye governor init`);
  const text = readFileSync(file, 'utf8');
  if (file.endsWith('.json')) return openBundle(store, JSON.parse(text) as Partial<Bundle>);
  const names = signerNames(store);
  if (names.length > 0)
    throw new Error(`This machine only accepts policies signed by ${names.join(', ')}`);
  return { source: text, signedBy: null };
}

export async function parsePolicy(
  source: string,
): Promise<{ policy: GovernorPolicy; warnings: string[] }> {
  const { parse } = await import('yaml');
  const { policy, errors, warnings } = readGovernorPolicy(parse(source));
  if (errors.length > 0) throw new Error(`The policy is refused:\n    ${errors.join('\n    ')}`);
  return { policy, warnings };
}
