/**
 * Guardrails of a recorded session.
 *
 * The recorder sees most events after they happened, so this module reports and never claims
 * to have blocked. Blocking happens in the agent hooks, the MCP proxy and the Node preload.
 */

import { homedir } from 'node:os';
import type { ApiEvent, CommandEvent, FileEvent, TraceEvent } from '../types.js';
import { evaluate, type ToolCall } from '../protection/engine.js';
import { buildPolicy, type LoadedPolicy, type RuleSource } from '../protection/policy.js';
import { hawkeyeHome } from '../protection/store.js';
import type { GuardrailViolation } from './rules.js';

export type ViolationCallback = (violation: GuardrailViolation, event: TraceEvent) => void;

export interface GuardrailEnforcer {
  readonly loaded: LoadedPolicy;
  evaluate(event: TraceEvent): GuardrailViolation[];
  onViolation(callback: ViolationCallback): void;
  checkCostLimit(currentCostUsd: number, sessionStartTime: Date): GuardrailViolation | null;
  checkTokenLimit(currentTokens: number): GuardrailViolation | null;
}

function toToolCall(event: TraceEvent): ToolCall | null {
  switch (event.type) {
    case 'command': {
      const { command, args, cwd } = event.data as CommandEvent;
      const quoted = args.map((a) =>
        /^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`,
      );
      return { tool: 'Bash', input: { command: [command, ...quoted].join(' '), cwd } };
    }
    case 'file_read':
      return { tool: 'Read', input: { file_path: (event.data as FileEvent).path } };
    case 'file_write':
    case 'file_delete':
    case 'file_rename':
      return { tool: 'Write', input: { file_path: (event.data as FileEvent).path } };
    case 'api_call':
      return { tool: 'WebFetch', input: { url: (event.data as ApiEvent).url } };
    default:
      return null;
  }
}

export function createGuardrailEnforcer(
  source: readonly RuleSource[] | LoadedPolicy,
  workingDir: string,
): GuardrailEnforcer {
  const loaded =
    'policy' in source ? source : buildPolicy([{ origin: 'project', rules: [...source] }]);
  const callbacks: ViolationCallback[] = [];
  const { budget } = loaded;
  const limit = (ruleName: string, description: string): GuardrailViolation => ({
    ruleName,
    severity: budget.action === 'warn' ? 'warn' : 'block',
    description,
    actionTaken: 'logged',
  });

  return {
    loaded,

    evaluate(event) {
      const call = toToolCall(event);
      if (!call) return [];
      const result = evaluate(call, {
        project: workingDir,
        cwd: workingDir,
        home: homedir(),
        hawkeyeHome: hawkeyeHome(),
        policy: loaded.policy,
      });
      const [main] = result.signals;
      if (!main || (result.decision === 'allow' && main.id !== 'policy_warn')) return [];
      const violation: GuardrailViolation = {
        ruleName: main.id,
        severity: result.decision === 'deny' ? 'block' : 'warn',
        description: result.reason,
        actionTaken: 'logged',
      };
      for (const callback of callbacks) callback(violation, event);
      return [violation];
    },

    onViolation(callback) {
      callbacks.push(callback);
    },

    checkCostLimit(cost, startedAt) {
      if (budget.perSession !== null && cost > budget.perSession)
        return limit(
          'cost_limit',
          `Session cost $${cost.toFixed(2)} is over the limit of $${budget.perSession.toFixed(2)}`,
        );
      const hours = Math.max((Date.now() - startedAt.getTime()) / 3_600_000, 1);
      if (budget.perHour !== null && cost / hours > budget.perHour)
        return limit(
          'cost_limit',
          `Cost of $${(cost / hours).toFixed(2)} per hour is over the limit of $${budget.perHour.toFixed(2)}`,
        );
      return null;
    },

    checkTokenLimit(tokens) {
      return budget.tokens !== null && tokens > budget.tokens
        ? limit('token_limit', `${tokens} tokens used, the limit is ${budget.tokens}`)
        : null;
    },
  };
}
