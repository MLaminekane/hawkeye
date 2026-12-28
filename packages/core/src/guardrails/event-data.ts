import type { GuardrailViolation } from './rules.js';

/** Data stored with a `guardrail_block` event. `prevented` says if the action really was stopped. */
export function guardrailEventData(
  violation: GuardrailViolation,
  action: string,
  originalType: string,
): Record<string, unknown> {
  const prevented = violation.actionTaken === 'blocked';
  return {
    ...violation,
    blockedAction: action,
    originalType,
    prevented,
    outcome: prevented ? 'blocked_before_execution' : 'detected_after_execution',
  };
}
