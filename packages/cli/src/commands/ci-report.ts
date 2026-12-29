/**
 * The report `hawkeye ci` posts on a pull request. It judges recorded actions with the same
 * engine as the hooks, so an action that ran without them is seen here.
 */

import { homedir } from 'node:os';
import type { EventRow, SessionRow, Storage } from '@mklamine/hawkeye-core';
import { defaultPolicy, evaluate, hawkeyeHome } from '@mklamine/hawkeye-core/protection';
import { NOT_MEASURED } from '../usage-text.js';

export type RiskLevel = 'low' | 'medium' | 'high' | 'critical';

export interface CIReportInput {
  session: SessionRow;
  events: EventRow[];
  driftSnapshots: { score: number }[];
  costByFile: { path: string; cost: number; edits: number }[];
  dashboardUrl?: string;
}

export interface RiskyAction {
  action: string;
  why: string;
  /** `deny` means the engine blocks it. It ran because a person allowed it, or without hooks. */
  decision: 'ask' | 'deny';
}

export interface CIReportResult {
  markdown: string;
  overallRisk: RiskLevel;
  passed: boolean;
  /** Actions that ran although the engine asks about them or blocks them. */
  risky: RiskyAction[];
  /** Actions that were refused and never ran. */
  refused: { action: string; why: string }[];
  failedCommands: number;
  flags: string[];
}

const SHOWN = 10;

function parse(event: EventRow): Record<string, unknown> {
  try {
    return JSON.parse(event.data) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/** Agents choose this text. In a code span it cannot add links, mentions or table cells. */
function code(value: string, most = 160): string {
  const line = value
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .replace(/`/g, "'")
    .replace(/\|/g, '¦')
    .trim();
  return `\`${line.length > most ? `${line.slice(0, most)}…` : line || ' '}\``;
}

function judge(event: EventRow, session: SessionRow): RiskyAction | null {
  const data = parse(event);
  const command =
    event.type === 'command'
      ? [data.command, ...(Array.isArray(data.args) ? data.args : [])].join(' ').trim()
      : '';
  const path = /^file_(write|delete|rename)$/.test(event.type) ? String(data.path ?? '') : '';
  if (!command && !path) return null;
  const { decision, signals } = evaluate(
    command
      ? { tool: 'Bash', input: { command } }
      : { tool: 'Write', input: { file_path: path, content: String(data.contentAfter ?? '') } },
    {
      project: session.working_dir,
      cwd: typeof data.cwd === 'string' ? data.cwd : session.working_dir,
      home: homedir(),
      hawkeyeHome: hawkeyeHome(),
      policy: defaultPolicy(),
    },
  );
  if (decision === 'allow') return null;
  const why = [...signals].sort((a, b) => b.score - a.score).map((signal) => signal.title);
  return { action: command || path, why: why.slice(0, 2).join('; '), decision };
}

function duration(session: SessionRow): string {
  const end = session.ended_at ? Date.parse(session.ended_at) : Date.now();
  const seconds = Math.max(0, Math.floor((end - Date.parse(session.started_at)) / 1000));
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

const dollars = (usd: number): string => `$${usd.toFixed(usd > 0 && usd < 0.1 ? 4 : 2)}`;
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

export function generateCIReport(input: CIReportInput): CIReportResult {
  const { session, events, driftSnapshots, costByFile, dashboardUrl } = input;

  const risky: RiskyAction[] = [];
  for (const event of events) {
    const found = judge(event, session);
    if (found && !risky.some((known) => known.action === found.action)) risky.push(found);
  }
  const refused = events
    .filter((event) => event.type === 'guardrail_block')
    .map(parse)
    .filter((data) => data.prevented !== false)
    .map((data) => ({
      action: String(data.blockedAction ?? ''),
      why: String(data.description ?? ''),
    }));
  const files = new Set(
    events
      .filter((event) => /^file_(write|delete|rename)$/.test(event.type))
      .map((event) => String(parse(event).path ?? ''))
      .filter(Boolean),
  );
  const commands = events.filter((event) => event.type === 'command').length;
  const failedCommands = events.filter((event) => event.type === 'error').length;
  const drift = session.final_drift_score;
  const forbidden = risky.filter((item) => item.decision === 'deny').length;

  let overallRisk: RiskLevel = 'low';
  if (forbidden > 0 || (drift !== null && drift < 30)) overallRisk = 'critical';
  else if (risky.length > 0 || refused.length > 0 || (drift !== null && drift < 50))
    overallRisk = 'high';
  else if (failedCommands > 0 || (drift !== null && drift < 70)) overallRisk = 'medium';
  const passed = overallRisk !== 'critical';

  const flags: string[] = [];
  if (forbidden > 0)
    flags.push(`${plural(forbidden, 'action')} ran although Hawkeye blocks this kind of action`);
  if (risky.length > forbidden)
    flags.push(`${plural(risky.length - forbidden, 'action')} ran that need a person to agree`);
  if (refused.length > 0) flags.push(`${plural(refused.length, 'action')} refused, never ran`);
  if (failedCommands > 0) flags.push(plural(failedCommands, 'failed command'));
  if (drift !== null && drift < 40) flags.push(`Far from the objective: ${drift}/100`);

  const agent = [session.agent, session.model].filter(Boolean).join(', ') || 'unknown';
  const lines = [
    '<!-- hawkeye-ci-report -->',
    `## Hawkeye: ${overallRisk} risk`,
    '',
    ...flags.map((flag) => `- ${flag}`),
    ...(flags.length === 0 ? ['Nothing to report.'] : []),
    '',
    '| | |',
    '|---|---|',
    `| Objective | ${code(session.objective ?? '')} |`,
    `| Agent | ${code(agent)} |`,
    `| On track | ${drift === null ? NOT_MEASURED : `${drift}/100`} |`,
    `| Cost | ${session.usage.cost_usd === null ? NOT_MEASURED : dollars(session.usage.cost_usd)} |`,
    `| Duration | ${duration(session)} |`,
    `| Actions | ${session.total_actions} (${plural(commands, 'command')}, ${plural(files.size, 'file')} changed) |`,
    '',
  ];

  const table = (title: string, rows: { action: string; why: string }[]) => {
    if (rows.length === 0) return;
    lines.push(`### ${title}`, '', '| Action | Why |', '|---|---|');
    for (const row of rows.slice(0, SHOWN))
      lines.push(`| ${code(row.action)} | ${code(row.why)} |`);
    if (rows.length > SHOWN) lines.push(`| and ${rows.length - SHOWN} more | |`);
    lines.push('');
  };
  table('Ran, and worth a look', risky);
  table('Refused', refused);

  if (driftSnapshots.length > 1) {
    const scores = driftSnapshots.map((snapshot) => snapshot.score);
    lines.push(`Drift went from ${Math.min(...scores)} to ${Math.max(...scores)} out of 100.`, '');
  }
  if (files.size > 0) {
    const costs = new Map(costByFile.map((item) => [item.path, item.cost]));
    lines.push('<details><summary>Files changed</summary>', '');
    for (const file of [...files].slice(0, 50))
      lines.push(`- ${code(file)}${costs.get(file) ? `, ${dollars(costs.get(file)!)}` : ''}`);
    if (files.size > 50) lines.push(`- and ${files.size - 50} more`);
    lines.push('', '</details>', '');
  }
  if (dashboardUrl && /^https?:\/\/[^\s()]+$/.test(dashboardUrl))
    lines.push(`[Open the session](${dashboardUrl.replace(/\/+$/, '')}/session/${session.id})`, '');

  return {
    markdown: lines.join('\n'),
    overallRisk,
    passed,
    risky,
    refused,
    failedCommands,
    flags,
  };
}

export function reportSession(
  storage: Storage,
  session: SessionRow,
  dashboardUrl?: string,
): CIReportResult {
  const events = storage.getEvents(session.id);
  // Without its actions a session would look safe.
  if (!events.ok) throw events.error;
  const drift = storage.getDriftSnapshots(session.id);
  const costs = storage.getCostByFile(session.id);
  return generateCIReport({
    session,
    events: events.value,
    driftSnapshots: drift.ok ? drift.value : [],
    costByFile: costs.ok ? costs.value : [],
    ...(dashboardUrl ? { dashboardUrl } : {}),
  });
}
