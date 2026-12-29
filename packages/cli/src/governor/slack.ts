/**
 * Asks the approvers on Slack, with Socket Mode: Hawkeye calls Slack, nothing listens here.
 *
 * It runs apart from the agents, so they never see the tokens. Only the Slack users named in the
 * policy are heard, whoever else can click in the channel.
 */

import { setTimeout as sleep } from 'node:timers/promises';
import { WebSocket } from 'ws';
import type { GovernorPolicy } from '@mklamine/hawkeye-core/governor';
import type { ApprovalRequest, GuardStore } from '@mklamine/hawkeye-core/protection';
import { answerProblem } from './approvers.js';
import { activePolicy } from './policy-store.js';

const POSTED = 'governor:slack:';

export interface SlackOptions {
  botToken: string;
  appToken: string;
  /** Only changed by the tests. */
  api?: string;
  log: (text: string) => void;
  signal: AbortSignal;
}

interface Envelope {
  type?: string;
  envelope_id?: string;
  payload?: {
    type?: string;
    user?: { id?: string };
    actions?: { action_id?: string; value?: string }[];
  };
}

const escape = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const code = (text: string, max: number): string =>
  `\`\`\`${escape(text).replace(/```/g, "'''").slice(0, max)}\`\`\``;

export function slackMessage(request: ApprovalRequest): { text: string; blocks: object[] } {
  const detail = request.detail!;
  const facts = Object.entries(detail.facts)
    .map(([name, value]) => `${name} ${value}`)
    .join(', ');
  const section = (text: string): object => ({ type: 'section', text: { type: 'mrkdwn', text } });
  const done =
    request.status === 'pending'
      ? null
      : request.status === 'refused'
        ? `Refused by ${request.decidedBy}`
        : `Approved by ${request.decidedBy}`;
  const votes =
    request.votes.length > 0 && !done
      ? `\n${request.votes.map((v) => v.by).join(', ')} agreed. ${detail.people} different people are needed.`
      : '';
  return {
    text: `${request.agent} wants to run: ${escape(request.action).slice(0, 200)}`,
    blocks: [
      section(`*${escape(request.agent)}* wants to run\n${code(request.action, 1500)}`),
      section(
        escape(
          `${detail.effect} in ${detail.environment}${facts ? ` (${facts})` : ''}\n${request.reason}\n${
            detail.intent
              ? `Declared intent, not verified: ${detail.intent}`
              : 'No declared intent.'
          }`,
        ).slice(0, 2900) + escape(votes),
      ),
      ...(detail.preview ? [section(code(detail.preview, 2500))] : []),
      done
        ? { type: 'context', elements: [{ type: 'mrkdwn', text: escape(done) }] }
        : {
            type: 'actions',
            elements: [
              {
                type: 'button',
                action_id: 'hawkeye_refuse',
                value: request.id,
                text: { type: 'plain_text', text: 'Refuse' },
              },
              {
                type: 'button',
                action_id: 'hawkeye_approve',
                value: request.id,
                style: 'danger',
                text: { type: 'plain_text', text: 'Allow once' },
                confirm: {
                  title: { type: 'plain_text', text: 'Allow it?' },
                  text: { type: 'plain_text', text: `${request.action}`.slice(0, 280) },
                  confirm: { type: 'plain_text', text: 'Allow once' },
                  deny: { type: 'plain_text', text: 'Go back' },
                },
              },
            ],
          },
    ],
  };
}

/** Applies a click. Gives what to write in the log, or null when it is not for us. */
export function handleClick(
  store: GuardStore,
  policy: GovernorPolicy,
  envelope: Envelope,
): string | null {
  const action = envelope.payload?.actions?.[0];
  if (envelope.payload?.type !== 'block_actions' || !action?.value) return null;
  const approve = action.action_id === 'hawkeye_approve';
  if (!approve && action.action_id !== 'hawkeye_refuse') return null;
  const user = envelope.payload.user?.id ?? '';
  const approvers = policy.slack?.approvers ?? {};
  const name = Object.hasOwn(approvers, user) ? approvers[user] : undefined;
  if (!name) {
    store.append({
      kind: 'access',
      actor: `slack:${user}`,
      tool: 'governor',
      action: action.value,
      reason: 'Somebody who is not an approver answered on Slack',
    });
    return `${user} is not an approver: ignored`;
  }
  const problem = approve ? answerProblem(store, policy) : null;
  if (problem) return `${action.value}: ${problem}`;
  const done = store.decide(action.value, approve, 'once', name);
  if (!done) return `${action.value}: already decided or expired`;
  return `${action.value}: ${done.status === 'pending' ? 'one agreement' : done.status} by ${name}`;
}

export async function runSlack(store: GuardStore, options: SlackOptions): Promise<void> {
  const { log, signal } = options;
  const base = options.api ?? 'https://slack.com/api';
  const call = async (
    method: string,
    token: string,
    body: object,
  ): Promise<Record<string, unknown>> => {
    const reply = await fetch(`${base}/${method}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    });
    const result = (await reply.json()) as Record<string, unknown>;
    if (result.ok !== true) throw new Error(`Slack refused ${method}: ${String(result.error)}`);
    return result;
  };

  /** Posts new requests, and rewrites the message once somebody answered, here or elsewhere. */
  const refresh = async (): Promise<void> => {
    const { policy } = activePolicy(store);
    if (!policy.slack) return;
    for (const request of store.approvals('pending')) {
      // The hook asks on this machine only.
      if (!request.detail || request.detail.retry || store.get(POSTED + request.id)) continue;
      const sent = await call('chat.postMessage', options.botToken, {
        channel: policy.slack.channel,
        ...slackMessage(request),
      });
      store.set(
        POSTED + request.id,
        JSON.stringify({ channel: sent.channel, ts: sent.ts, state: 'pending:0' }),
      );
      log(`${request.id}: asked on Slack`);
    }
    for (const { key, value } of store.list(POSTED)) {
      const posted = JSON.parse(value) as { channel: string; ts: string; state: string };
      const request = store.approval(key.slice(POSTED.length));
      const state = request ? `${request.status}:${request.votes.length}` : 'gone';
      if (state === posted.state) continue;
      if (request?.detail)
        await call('chat.update', options.botToken, {
          channel: posted.channel,
          ts: posted.ts,
          ...slackMessage(request),
        });
      if (request?.status === 'pending') store.set(key, JSON.stringify({ ...posted, state }));
      else store.forget(key);
    }
  };

  const connect = async (): Promise<void> => {
    const { url } = await call('apps.connections.open', options.appToken, {});
    const socket = new WebSocket(String(url));
    const closed = new Promise<void>((resolve) => {
      socket.on('close', () => resolve());
      socket.on('error', (error) => {
        log(`connection lost: ${error.message}`);
        resolve();
      });
    });
    socket.on('message', (data) => {
      try {
        const envelope = JSON.parse(String(data)) as Envelope;
        // Slack sends the click again when nobody confirms it in three seconds.
        if (envelope.envelope_id)
          socket.send(JSON.stringify({ envelope_id: envelope.envelope_id }));
        if (envelope.type === 'disconnect') socket.close();
        const done =
          envelope.type === 'interactive'
            ? handleClick(store, activePolicy(store).policy, envelope)
            : null;
        if (done) log(done);
      } catch (error) {
        log(`message ignored: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
    const stop = (): void => socket.close();
    signal.addEventListener('abort', stop, { once: true });
    log('connected to Slack');
    await closed;
    signal.removeEventListener('abort', stop);
  };

  const repeat = async (task: () => Promise<void>, pause: number): Promise<void> => {
    let failures = 0;
    while (!signal.aborted) {
      try {
        await task();
        failures = 0;
      } catch (error) {
        if (signal.aborted) return;
        failures++;
        log(error instanceof Error ? error.message : String(error));
      }
      await sleep(Math.min(pause * 2 ** failures, 60_000), undefined, { signal }).catch(() => {});
    }
  };
  await Promise.all([repeat(connect, 1000), repeat(refresh, 1000)]);
}
