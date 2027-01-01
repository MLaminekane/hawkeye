/** A click is not a person. Used by every change of the dashboard that lowers the protection. */

import type { GuardStore } from '@mklamine/hawkeye-core/protection';
import { approvers, checkCode, teamApprovers } from '../governor/approvers.js';
import type { Identity } from './access.js';

/** Why this person cannot do it, or null. Once people are registered, their own code is needed. */
export function prove(store: GuardStore, who: Identity, code: unknown): string | null {
  const local = approvers(store).map((a) => a.name);
  const names = local.length > 0 ? local : teamApprovers(store);
  if (names.length > 0 && !names.includes(who.name))
    return `${who.name} is not one of the approvers: ${names.join(', ')}`;
  if (local.length === 0) return null;
  if (typeof code !== 'string' || !code) return 'Type your approval code';
  try {
    checkCode(store, who.name, code);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}
