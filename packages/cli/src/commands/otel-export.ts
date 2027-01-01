/**
 * hawkeye otel-export <session-id>
 *
 * Exports a Hawkeye session as OpenTelemetry-compatible JSON (OTLP format).
 * Can be imported by Grafana Tempo, Jaeger, Datadog, Honeycomb, etc.
 *
 * Also supports pushing directly to an OTLP HTTP endpoint:
 *   hawkeye otel-export <session-id> --endpoint http://localhost:4318/v1/traces
 */

import { Command } from 'commander';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { existsSync, writeFileSync } from 'node:fs';
import chalk from 'chalk';
import { Storage } from '@mklamine/hawkeye-core';
import { version as VERSION } from '../guard.js';

interface OtlpSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: Array<{
    key: string;
    value: { stringValue?: string; intValue?: string; doubleValue?: number };
  }>;
  status: { code: number; message?: string };
}

function stableId(seed: string, bytes: number): string {
  return createHash('sha256')
    .update(seed)
    .digest('hex')
    .slice(0, bytes * 2);
}

/** Nanoseconds do not fit in a JavaScript number. */
function toNano(time: string | number, extraMs = 0): string {
  return `${Math.round(new Date(time).getTime() + extraMs)}000000`;
}

/** The standard variable, `name=value,name=value`, for the token of the collector. */
function otlpHeaders(raw = process.env.OTEL_EXPORTER_OTLP_HEADERS ?? ''): Record<string, string> {
  return Object.fromEntries(
    raw
      .split(',')
      .map((pair) => pair.split('='))
      .filter(([name, ...value]) => name?.trim() && value.length > 0)
      .map(([name, ...value]) => [name!.trim(), decodeURIComponent(value.join('=').trim())]),
  );
}

function attr(key: string, value: string | number): OtlpSpan['attributes'][0] {
  if (typeof value === 'number') {
    if (Number.isInteger(value)) {
      return { key, value: { intValue: String(value) } };
    }
    return { key, value: { doubleValue: value } };
  }
  return { key, value: { stringValue: value } };
}

export interface SessionTrace {
  payload: object;
  spans: number;
}

/** A recorded session as OpenTelemetry traces. The same session always gives the same ids. */
export function sessionTrace(
  storage: Storage,
  sessionId: string,
  serviceName = 'hawkeye',
): SessionTrace {
  const found = storage.getSession(sessionId);
  if (!found.ok || !found.value) throw new Error(`Session not found: ${sessionId}`);
  const session = found.value;
  const eventsResult = storage.getEvents(session.id);

  if (!eventsResult.ok) throw new Error('Failed to load events');

  const events = eventsResult.value;
  const driftResult = storage.getDriftSnapshots(session.id);
  const driftSnapshots = driftResult.ok ? driftResult.value : [];

  // The same session always gives the same ids, so exporting twice does not duplicate it.
  const traceId = stableId(session.id, 16);
  const rootSpanId = stableId(`${session.id}:root`, 8);

  // Root span = the session
  const sessionStart = toNano(session.started_at);
  const sessionEnd = session.ended_at ? toNano(session.ended_at) : toNano(Date.now());

  const rootSpan: OtlpSpan = {
    traceId,
    spanId: rootSpanId,
    name: `session: ${session.objective}`,
    kind: 1, // SPAN_KIND_INTERNAL
    startTimeUnixNano: sessionStart,
    endTimeUnixNano: sessionEnd,
    attributes: [
      attr('hawkeye.session.id', session.id),
      attr('hawkeye.session.objective', session.objective),
      attr('hawkeye.session.status', session.status),
      attr('hawkeye.agent', session.agent || 'unknown'),
      attr('hawkeye.total_actions', session.total_actions),
      attr('hawkeye.total_cost_usd', session.total_cost_usd),
    ],
    status: {
      code: session.status === 'completed' ? 1 : session.status === 'aborted' ? 2 : 0,
      message: session.status,
    },
  };

  if (session.final_drift_score != null) {
    rootSpan.attributes.push(attr('hawkeye.drift.final_score', session.final_drift_score));
  }

  // Child spans = events
  const childSpans: OtlpSpan[] = events.map((event) => {
    const spanId = stableId(event.id, 8);
    const startNano = toNano(event.timestamp);
    const endNano = toNano(event.timestamp, event.duration_ms || 1);

    let eventData: Record<string, unknown> = {};
    try {
      eventData = JSON.parse(event.data);
    } catch {}

    const spanName = getSpanName(event.type, eventData);

    const spanAttrs: OtlpSpan['attributes'] = [
      attr('hawkeye.event.type', event.type),
      attr('hawkeye.event.sequence', event.sequence),
    ];

    if (event.cost_usd > 0) {
      spanAttrs.push(attr('hawkeye.cost_usd', event.cost_usd));
    }
    if (event.drift_score != null) {
      spanAttrs.push(attr('hawkeye.drift.score', event.drift_score));
      if (event.drift_flag) {
        spanAttrs.push(attr('hawkeye.drift.flag', event.drift_flag));
      }
    }

    // Type-specific attributes
    if (event.type === 'command') {
      spanAttrs.push(attr('process.command', String(eventData.command || '')));
    } else if (
      event.type === 'file_write' ||
      event.type === 'file_read' ||
      event.type === 'file_delete'
    ) {
      spanAttrs.push(attr('file.path', String(eventData.path || '')));
      spanAttrs.push(attr('file.action', String(eventData.action || '')));
    } else if (event.type === 'llm_call') {
      spanAttrs.push(
        attr('gen_ai.operation.name', 'chat'),
        attr('gen_ai.provider.name', String(eventData.provider || '')),
        attr('gen_ai.request.model', String(eventData.model || '')),
        attr('gen_ai.conversation.id', session.id),
      );
      for (const [name, value] of [
        ['gen_ai.usage.input_tokens', eventData.promptTokens],
        ['gen_ai.usage.output_tokens', eventData.completionTokens],
        ['gen_ai.usage.cache_read.input_tokens', eventData.cacheReadTokens],
        ['gen_ai.usage.cache_creation.input_tokens', eventData.cacheCreateTokens],
      ] as const)
        if (value) spanAttrs.push(attr(name, Number(value)));
    } else if (event.type === 'api_call') {
      spanAttrs.push(attr('http.url', String(eventData.url || '')));
      spanAttrs.push(attr('http.method', String(eventData.method || '')));
    } else if (event.type === 'guardrail_trigger' || event.type === 'guardrail_block') {
      spanAttrs.push(attr('hawkeye.guardrail.triggered', 'true'));
      if (eventData.ruleName)
        spanAttrs.push(attr('hawkeye.guardrail.rule', String(eventData.ruleName)));
    } else if (event.type.startsWith('git_')) {
      spanAttrs.push(
        attr('vcs.operation', String(eventData.operation || event.type.replace('git_', ''))),
      );
      if (eventData.branch) spanAttrs.push(attr('vcs.branch', String(eventData.branch)));
      if (eventData.targetBranch)
        spanAttrs.push(attr('vcs.target_branch', String(eventData.targetBranch)));
      if (eventData.commitHash) spanAttrs.push(attr('vcs.commit.id', String(eventData.commitHash)));
      if (eventData.message) spanAttrs.push(attr('vcs.commit.message', String(eventData.message)));
      if (eventData.filesChanged)
        spanAttrs.push(attr('vcs.files_changed', Number(eventData.filesChanged)));
      if (eventData.linesAdded)
        spanAttrs.push(attr('vcs.lines_added', Number(eventData.linesAdded)));
      if (eventData.linesRemoved)
        spanAttrs.push(attr('vcs.lines_removed', Number(eventData.linesRemoved)));
    } else if (event.type === 'error') {
      spanAttrs.push(attr('exception.message', String(eventData.message || '')));
      if (eventData.code) spanAttrs.push(attr('exception.type', String(eventData.code)));
      if (eventData.source) spanAttrs.push(attr('hawkeye.error.source', String(eventData.source)));
    }

    return {
      traceId,
      spanId,
      parentSpanId: rootSpanId,
      name: spanName,
      kind: 1,
      startTimeUnixNano: startNano,
      endTimeUnixNano: endNano,
      attributes: spanAttrs,
      status: {
        code:
          event.type === 'guardrail_trigger' ||
          event.type === 'guardrail_block' ||
          event.type === 'error'
            ? 2
            : 1,
      },
    };
  });

  // Add drift snapshot spans
  const driftSpans: OtlpSpan[] = driftSnapshots.map((d) => {
    const spanId = stableId(d.id, 8);
    const nano = toNano(d.created_at);
    return {
      traceId,
      spanId,
      parentSpanId: rootSpanId,
      name: `drift-check: ${d.flag} (${d.score})`,
      kind: 1,
      startTimeUnixNano: nano,
      endTimeUnixNano: nano,
      attributes: [
        attr('hawkeye.drift.score', d.score),
        attr('hawkeye.drift.flag', d.flag),
        attr('hawkeye.drift.reason', d.reason),
      ],
      status: {
        code: d.flag === 'critical' ? 2 : d.flag === 'warning' ? 0 : 1,
      },
    };
  });

  // Build OTLP JSON
  const otlpPayload = {
    resourceSpans: [
      {
        resource: {
          attributes: [
            attr('service.name', serviceName),
            attr('service.version', VERSION),
            attr('telemetry.sdk.name', 'hawkeye'),
            attr('telemetry.sdk.language', 'nodejs'),
          ],
        },
        scopeSpans: [
          {
            scope: {
              name: 'hawkeye',
              version: VERSION,
            },
            spans: [rootSpan, ...childSpans, ...driftSpans],
          },
        ],
      },
    ],
  };
  return { payload: otlpPayload, spans: events.length + driftSpans.length + 1 };
}

/** Sends traces to a collector a person named. */
export async function pushTrace(endpoint: string, { payload }: SessionTrace): Promise<void> {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...otlpHeaders() },
    body: JSON.stringify(payload),
  });
  if (response.ok) return;
  const said = (await response.text()).slice(0, 500);
  throw new Error(`${response.status} ${response.statusText}${said ? `: ${said}` : ''}`);
}

export const otelExportCommand = new Command('otel-export')
  .description('Export session as OpenTelemetry traces (OTLP JSON)')
  .argument('<session-id>', 'Session ID or prefix')
  .option('-o, --output <file>', 'Output file (default: stdout)')
  .option('--endpoint <url>', 'Push to OTLP HTTP endpoint (e.g. http://localhost:4318/v1/traces)')
  .option('--service-name <name>', 'Service name for traces', 'hawkeye')
  .action(
    async (
      sessionId: string,
      options: { output?: string; endpoint?: string; serviceName: string },
    ) => {
      const dbPath = join(process.cwd(), '.hawkeye', 'traces.db');
      if (!existsSync(dbPath)) {
        console.error(chalk.red('No database found. Run `hawkeye init` first.'));
        process.exit(1);
      }
      const storage = new Storage(dbPath);
      let trace: SessionTrace;
      try {
        trace = sessionTrace(storage, sessionId, options.serviceName);
      } catch (error) {
        console.error(chalk.red((error as Error).message));
        process.exitCode = 1;
        return;
      } finally {
        storage.close();
      }
      if (options.endpoint) {
        try {
          await pushTrace(options.endpoint, trace);
          console.log(chalk.green(`  Exported ${trace.spans} spans to ${options.endpoint}`));
        } catch (error) {
          console.error(chalk.red(`  OTLP push failed: ${(error as Error).message}`));
          process.exitCode = 1;
        }
        return;
      }
      const json = JSON.stringify(trace.payload, null, 2);
      if (options.output) {
        writeFileSync(options.output, json);
        console.log(chalk.green(`  Exported ${trace.spans} spans to ${options.output}`));
        console.log(chalk.dim('  Compatible with: Grafana Tempo, Jaeger, Datadog, Honeycomb'));
      } else process.stdout.write(json + '\n');
    },
  );

function getSpanName(type: string, data: Record<string, unknown>): string {
  switch (type) {
    case 'command':
      return `cmd: ${String(data.command || '').slice(0, 80)}`;
    case 'file_write':
      return `write: ${String(data.path || '')
        .split('/')
        .pop()}`;
    case 'file_read':
      return `read: ${String(data.path || '')
        .split('/')
        .pop()}`;
    case 'file_delete':
      return `delete: ${String(data.path || '')
        .split('/')
        .pop()}`;
    case 'llm_call':
      return `llm: ${data.provider}/${data.model}`;
    case 'api_call':
      return `${data.method} ${data.url}`;
    case 'git_commit':
      return `git commit: ${String(data.message || data.commitHash || '').slice(0, 60)}`;
    case 'git_checkout':
      return `git checkout: ${data.branch || ''}`;
    case 'git_push':
      return `git push${data.branch ? ': ' + data.branch : ''}`;
    case 'git_pull':
      return `git pull`;
    case 'git_merge':
      return `git merge: ${data.targetBranch || ''}`;
    case 'error':
      return `error: ${String(data.message || '').slice(0, 80)}`;
    case 'guardrail_trigger':
    case 'guardrail_block':
      return `guardrail: ${data.ruleName || 'blocked'}`;
    default:
      return type;
  }
}
