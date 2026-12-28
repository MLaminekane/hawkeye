/** Settings as the dashboard sees them: checked when saved, without secrets when read. */

import type { HawkeyeConfig } from '../config.js';

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function validateIngest(payload: unknown): string | null {
  if (!isObject(payload)) return 'Payload must be a JSON object';
  for (const key of ['cost_usd', 'duration_ms'])
    if (payload[key] !== undefined && typeof payload[key] !== 'number')
      return `${key} must be a number`;
  if (payload.session_id !== undefined && typeof payload.session_id !== 'string')
    return 'session_id must be a string';
  return null;
}

function validateDrift(drift: unknown): string | null {
  if (!isObject(drift)) return 'drift must be an object';
  const { enabled, checkEvery, warningThreshold: warning, criticalThreshold: critical } = drift;
  if (enabled !== undefined && typeof enabled !== 'boolean')
    return 'drift.enabled must be a boolean';
  if (checkEvery !== undefined && !(typeof checkEvery === 'number' && checkEvery >= 1))
    return 'drift.checkEvery must be a positive number';
  for (const key of ['provider', 'model'])
    if (drift[key] !== undefined && typeof drift[key] !== 'string')
      return `drift.${key} must be a string`;
  for (const [key, value] of [
    ['warningThreshold', warning],
    ['criticalThreshold', critical],
  ] as const)
    if (value !== undefined && !(typeof value === 'number' && value >= 0 && value <= 100))
      return `drift.${key} must be a number between 0 and 100`;
  if (typeof warning === 'number' && typeof critical === 'number' && warning <= critical)
    return 'drift.warningThreshold must be greater than criticalThreshold';
  return null;
}

export function validateSettings(payload: unknown): string | null {
  if (!isObject(payload)) return 'Settings must be a JSON object';
  const { drift, guardrails, webhooks, apiKeys } = payload;
  if (drift !== undefined) {
    const problem = validateDrift(drift);
    if (problem) return problem;
  }
  if (guardrails !== undefined) {
    if (!Array.isArray(guardrails)) return 'guardrails must be an array';
    for (const [i, rule] of guardrails.entries()) {
      if (!isObject(rule)) return `guardrails[${i}] must be an object`;
      for (const key of ['name', 'type'])
        if (rule[key] !== undefined && typeof rule[key] !== 'string')
          return `guardrails[${i}].${key} must be a string`;
      if (rule.enabled !== undefined && typeof rule.enabled !== 'boolean')
        return `guardrails[${i}].enabled must be a boolean`;
      if (rule.action !== undefined && rule.action !== 'warn' && rule.action !== 'block')
        return `guardrails[${i}].action must be either 'warn' or 'block'`;
    }
  }
  if (webhooks !== undefined) {
    if (!Array.isArray(webhooks)) return 'webhooks must be an array';
    for (const [i, webhook] of webhooks.entries()) {
      if (!isObject(webhook)) return `webhooks[${i}] must be an object`;
      if (webhook.url !== undefined && typeof webhook.url !== 'string')
        return `webhooks[${i}].url must be a string`;
      if (webhook.events !== undefined && !Array.isArray(webhook.events))
        return `webhooks[${i}].events must be an array`;
    }
  }
  if (apiKeys !== undefined) {
    if (!isObject(apiKeys)) return 'apiKeys must be an object';
    for (const [key, value] of Object.entries(apiKeys))
      if (typeof value !== 'string') return `apiKeys.${key} must be a string`;
  }
  return null;
}

const DOTS = '••••';

const maskKey = (value: string): string => (value ? `${DOTS}${value.slice(-4)}` : '');

/** The address of a webhook is itself a secret: only the host stays readable. */
function maskUrl(value: string): string {
  try {
    return `${new URL(value).origin}/${DOTS}${value.slice(-4)}`;
  } catch {
    return maskKey(value);
  }
}

export function maskSettings(config: HawkeyeConfig): HawkeyeConfig {
  return {
    ...config,
    ...(config.apiKeys
      ? {
          apiKeys: Object.fromEntries(
            Object.entries(config.apiKeys).map(([key, value]) => [key, maskKey(value ?? '')]),
          ),
        }
      : {}),
    ...(config.webhooks
      ? { webhooks: config.webhooks.map((w) => ({ ...w, url: maskUrl(w.url) })) }
      : {}),
  };
}

/** Puts back the secrets that the browser received masked and returned unchanged. */
export function unmaskSettings(next: HawkeyeConfig, current: HawkeyeConfig): HawkeyeConfig {
  const result = structuredClone(next);
  const keys = (result.apiKeys ?? {}) as Record<string, string>;
  const known = (current.apiKeys ?? {}) as Record<string, string | undefined>;
  for (const [name, value] of Object.entries(keys)) {
    if (!value.includes(DOTS)) continue;
    if (known[name]) keys[name] = known[name];
    else delete keys[name];
  }
  if (result.webhooks)
    result.webhooks = result.webhooks.flatMap((webhook) => {
      if (!webhook.url.includes(DOTS)) return [webhook];
      const match = (current.webhooks ?? []).find((w) => maskUrl(w.url) === webhook.url);
      return match ? [{ ...webhook, url: match.url }] : [];
    });
  return result;
}

type McpServers = Record<string, { env?: Record<string, string> } | null>;

/** Environment variables of MCP servers usually hold tokens. */
export function maskServers(servers: McpServers): McpServers {
  return Object.fromEntries(
    Object.entries(servers).map(([name, server]) => [
      name,
      server?.env
        ? {
            ...server,
            env: Object.fromEntries(
              Object.entries(server.env).map(([key, value]) => [key, maskKey(String(value))]),
            ),
          }
        : server,
    ]),
  );
}

export function unmaskServers(next: McpServers, current: McpServers): McpServers {
  return Object.fromEntries(
    Object.entries(next).map(([name, server]) => [
      name,
      server?.env
        ? {
            ...server,
            env: Object.fromEntries(
              Object.entries(server.env).map(([key, value]) => [
                key,
                value.includes(DOTS) ? (current[name]?.env?.[key] ?? '') : value,
              ]),
            ),
          }
        : server,
    ]),
  );
}
