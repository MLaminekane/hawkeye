/** Audit entries in the formats that log platforms read: OCSF 1.5 and OTLP logs. */

import type { AuditEntry } from './store.js';

export type ExportFormat = 'jsonl' | 'ocsf' | 'otlp';

/** 1 informational to 5 critical, as in OCSF. */
function severity(entry: AuditEntry): number {
  if (entry.kind === 'injection') return 4;
  if (entry.kind === 'stop' || entry.kind === 'error') return 3;
  if (entry.kind !== 'decision') return 1;
  const score = entry.score ?? 0;
  return score >= 0.95 ? 5 : score >= 0.85 ? 4 : score >= 0.5 ? 3 : 2;
}

const title = (entry: AuditEntry): string => entry.signals[0]?.title ?? `Hawkeye ${entry.kind}`;

/** A Detection Finding (class 2004). https://schema.ocsf.io/1.5.0/classes/detection_finding */
export function toOcsf(entry: AuditEntry, version: string): Record<string, unknown> {
  const blocked = entry.decision === 'deny';
  // `ask` hands the action over to a person: Hawkeye does not know the answer.
  const outcome = blocked
    ? { action_id: 2, disposition_id: 2 }
    : entry.decision === 'allow'
      ? { action_id: 1, disposition_id: 1 }
      : { action_id: 3, disposition_id: 15 };
  return {
    class_uid: 2004,
    category_uid: 2,
    activity_id: 1,
    type_uid: 200401,
    time: Date.parse(entry.time),
    severity_id: severity(entry),
    status_id: 1,
    ...outcome,
    message: entry.reason ?? title(entry),
    metadata: {
      version: '1.5.0',
      profiles: ['security_control'],
      product: { name: 'Hawkeye', vendor_name: 'hawkeye-ai', version },
    },
    finding_info: {
      uid: entry.hash,
      title: title(entry),
      types: [...new Set(entry.signals.map((s) => s.category))],
    },
    unmapped: {
      kind: entry.kind,
      sequence: entry.seq,
      actor: entry.actor,
      agent: entry.agent,
      session: entry.session,
      project: entry.project,
      tool: entry.tool,
      action: entry.action,
      decision: entry.decision,
      risk_score: entry.score,
      references: [...new Set(entry.signals.flatMap((s) => s.refs))],
    },
  };
}

/** Body of `POST /v1/logs`. https://opentelemetry.io/docs/specs/otlp/ */
export function toOtlpLogs(entries: AuditEntry[], version: string): Record<string, unknown> {
  const text = (key: string, value: string | null): object[] =>
    value === null ? [] : [{ key, value: { stringValue: value } }];
  return {
    resourceLogs: [
      {
        resource: {
          attributes: [...text('service.name', 'hawkeye'), ...text('service.version', version)],
        },
        scopeLogs: [
          {
            scope: { name: 'hawkeye.audit', version },
            logRecords: entries.map((entry) => {
              const level = severity(entry);
              const nanoseconds = String(BigInt(Date.parse(entry.time)) * 1_000_000n);
              return {
                timeUnixNano: nanoseconds,
                observedTimeUnixNano: nanoseconds,
                severityNumber: level >= 4 ? 17 : level === 3 ? 13 : 9,
                severityText: level >= 4 ? 'ERROR' : level === 3 ? 'WARN' : 'INFO',
                body: { stringValue: entry.reason ?? title(entry) },
                attributes: [
                  ...text('hawkeye.kind', entry.kind),
                  ...text('hawkeye.actor', entry.actor),
                  ...text('hawkeye.agent', entry.agent),
                  ...text('hawkeye.project', entry.project),
                  ...text('hawkeye.decision', entry.decision),
                  ...text('hawkeye.action', entry.action),
                  ...text('hawkeye.hash', entry.hash),
                  ...text('hawkeye.signals', entry.signals.map((s) => s.id).join(',') || null),
                  ...text('gen_ai.tool.name', entry.tool),
                  ...text('gen_ai.conversation.id', entry.session),
                  { key: 'hawkeye.sequence', value: { intValue: String(entry.seq) } },
                  ...(entry.score === null
                    ? []
                    : [{ key: 'hawkeye.risk_score', value: { doubleValue: entry.score } }]),
                ],
              };
            }),
          },
        ],
      },
    ],
  };
}
