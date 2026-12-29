/**
 * What happened during a period, in words for somebody who does not read logs.
 *
 * Every number is a count of entries of the log. Nothing is estimated: no money saved, no attack
 * avoided. A refused command may have been harmless, and nobody can know.
 */

import type { AuditEntry } from '../protection/store.js';

/** Faster than this, a person can hardly have read the request. */
const TOO_FAST = 5_000;

export interface PeriodSummary {
  machines: string[];
  /** Commands that ran and could change something. */
  changes: { done: number; failed: number; byEnvironment: Record<string, number> };
  reads: number;
  /** Final refusals. */
  refused: { total: number; bySystem: number; byPerson: number; unanswered: number };
  /** Refused, and not accepted later in the same period. */
  refusedSerious: { action: string; environment: string; agent: string; why: string }[];
  /** Let through because the policy only watches. */
  wouldStop: number;
  approvals: {
    asked: number;
    approved: number;
    refused: number;
    /** Never answered, even late. */
    open: number;
    /** Half of the answers came faster than this, in milliseconds. */
    median: number | null;
    tooFast: number;
  };
  injections: number;
  /** Freezes and stops of everything or of a session. */
  stops: number;
  errors: number;
  agents: Record<string, { changes: number; refused: number }>;
}

type Detail = Record<string, unknown>;
interface Event {
  kind: string;
  time: number;
  machine: string;
  entry: AuditEntry;
  detail: Detail;
}

/** An entry copied from another machine becomes the event it was there. */
function read(entry: AuditEntry): Event {
  const detail = (entry.detail ?? {}) as Detail;
  if (entry.kind !== 'team')
    return { kind: entry.kind, time: Date.parse(entry.time), machine: '', entry, detail };
  const { machine, kind, time } = detail;
  return {
    kind: String(kind),
    time: Date.parse(String(time)) || Date.parse(entry.time),
    machine: String(machine),
    entry,
    detail: (detail.detail ?? {}) as Detail,
  };
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const add = (counts: Record<string, number>, key: string): void => {
  counts[key] = (counts[key] ?? 0) + 1;
};

export function summarize(entries: AuditEntry[]): PeriodSummary {
  const events = entries.map(read);
  const machines = [...new Set(events.map((e) => e.machine).filter(Boolean))].sort();
  const out: PeriodSummary = {
    machines,
    changes: { done: 0, failed: 0, byEnvironment: {} },
    reads: 0,
    refused: { total: 0, bySystem: 0, byPerson: 0, unanswered: 0 },
    refusedSerious: [],
    wouldStop: 0,
    approvals: { asked: 0, approved: 0, refused: 0, open: 0, median: null, tooFast: 0 },
    injections: 0,
    stops: 0,
    errors: 0,
    agents: {},
  };
  const agent = (event: Event): { changes: number; refused: number } =>
    (out.agents[event.entry.agent ?? event.entry.actor] ??= { changes: 0, refused: 0 });

  /** Place of each run: its result does not repeat it. */
  const places = new Map<string, string>();
  const asked = new Map<string, number>();
  const answers: number[] = [];
  for (const event of events) {
    const { kind, machine, entry, detail } = event;
    const run = `${machine}/${text(detail.run)}`;
    if (kind === 'decision') {
      if (detail.run) places.set(run, text(detail.environment));
      if (entry.decision === 'ask') {
        out.approvals.asked++;
        if (detail.approval) asked.set(`${machine}/${text(detail.approval)}`, event.time);
      } else if (entry.decision === 'deny') {
        out.refused.total++;
        agent(event).refused++;
        const reason = entry.reason ?? '';
        if (/^nobody answered/.test(reason)) out.refused.unanswered++;
        else if (/ refused: |a person already refused/.test(reason)) out.refused.byPerson++;
        else out.refused.bySystem++;
        if (/^(destructive|exposure)$/.test(text(detail.effect)))
          out.refusedSerious.push({
            action: entry.action ?? '',
            environment: text(detail.environment),
            agent: entry.agent ?? entry.actor,
            why: reason,
          });
      } else if (detail.effect === 'read') out.reads++;
      else {
        const { action } = entry;
        const by = entry.agent ?? entry.actor;
        out.refusedSerious = out.refusedSerious.filter(
          (r) => r.action !== action || r.agent !== by || r.environment !== detail.environment,
        );
      }
      if (detail.would && detail.would !== 'allow') out.wouldStop++;
    } else if (kind === 'result') {
      const good = detail.exit === undefined || detail.exit === 0;
      if (good) out.changes.done++;
      else out.changes.failed++;
      agent(event).changes++;
      add(out.changes.byEnvironment, places.get(run) || text(detail.environment) || 'unknown');
    } else if (kind === 'approval') {
      // The team server writes its own copy of an answer it gave to another machine.
      if (!machine && machines.some((m) => entry.project?.startsWith(`${m}:`))) continue;
      if (entry.decision === 'allow') out.approvals.approved++;
      else if (entry.decision === 'deny') out.approvals.refused++;
      const question = `${machine}/${text(detail.approval)}`;
      const since = asked.get(question);
      if (since !== undefined && entry.decision) {
        answers.push(event.time - since);
        asked.delete(question);
      }
    } else if (kind === 'injection') out.injections++;
    else if (kind === 'stop') out.stops++;
    else if (kind === 'error') out.errors++;
  }
  answers.sort((a, b) => a - b);
  out.approvals.open = asked.size;
  out.approvals.median = answers.length > 0 ? answers[Math.floor(answers.length / 2)]! : null;
  out.approvals.tooFast = answers.filter((a) => a < TOO_FAST).length;
  return out;
}

const many = (n: number, one: string, more = `${one}s`): string => `${n} ${n === 1 ? one : more}`;
const time = (ms: number): string =>
  ms < 90_000 ? `${Math.round(ms / 1000)} seconds` : `${Math.round(ms / 60_000)} minutes`;
/** Text of an agent, in a Markdown file: one line, no markup. */
const quote = (value: string): string =>
  `\`${value
    .replace(/[^\P{C}]/gu, ' ')
    .replace(/`/g, "'")
    .slice(0, 160)}\``;

export interface ReportFacts {
  from: string;
  to: string;
  now: PeriodSummary;
  before: PeriodSummary;
  /** Problem of the log, or null when it is intact. */
  problem: string | null;
  enforced: boolean;
}

export function writeReport({ from, to, now, before, problem, enforced }: ReportFacts): string {
  const day = (iso: string): string => iso.slice(0, 10);
  const versus = (a: number, b: number): string => (a === b ? 'same as before' : `${b} before`);
  const { changes, refused, approvals } = now;
  const total = changes.done + changes.failed;
  const lines: string[] = [
    `# What the agents did, ${day(from)} to ${day(to)}`,
    '',
    problem
      ? `**The log was altered: ${problem}. Do not rely on the numbers below.**`
      : 'The log is intact: no entry was changed or removed.',
  ];
  if (!enforced)
    lines.push(
      '',
      `**Hawkeye only watched.** ${many(now.wouldStop, 'command')} went through that a strict policy would have stopped or asked about.`,
    );
  if (now.machines.length > 0) lines.push('', `Machines: ${now.machines.join(', ')}.`);

  lines.push(
    '',
    '## In short',
    '',
    `- ${many(total, 'change')} made by agents (${versus(total, before.changes.done + before.changes.failed)})${changes.failed > 0 ? `, ${changes.failed} failed` : ''}`,
    `- ${many(refused.total, 'action')} refused (${versus(refused.total, before.refused.total)}): ${refused.bySystem} by the rules, ${refused.byPerson} by a person, ${refused.unanswered} because nobody answered in time`,
    `- ${many(approvals.asked, 'question')} asked to people (${versus(approvals.asked, before.approvals.asked)}): ${approvals.approved} accepted, ${approvals.refused} refused`,
    `- ${many(now.injections, 'text')} with hidden instructions found (${versus(now.injections, before.injections)})`,
    `- ${many(now.stops, 'emergency stop or freeze', 'emergency stops or freezes')}`,
  );

  const places = Object.entries(changes.byEnvironment).sort((a, b) => b[1] - a[1]);
  if (places.length > 0) {
    lines.push('', '## Where the changes went', '');
    for (const [name, n] of places) lines.push(`- ${name}: ${n}`);
  }
  if (now.refusedSerious.length > 0) {
    lines.push('', '## Dangerous commands that did not run', '');
    for (const item of now.refusedSerious.slice(-10))
      lines.push(
        `- ${quote(item.action)} in ${item.environment || 'an unknown place'}, by ${quote(item.agent)}`,
      );
    if (now.refusedSerious.length > 10)
      lines.push(`- and ${now.refusedSerious.length - 10} earlier ones`);
  }
  const agents = Object.entries(now.agents).sort((a, b) => b[1].changes - a[1].changes);
  if (agents.length > 0) {
    lines.push('', '## By agent', '', '| Agent | Changes | Refused |', '| --- | ---: | ---: |');
    for (const [name, n] of agents.slice(0, 20))
      lines.push(`| ${quote(name).replace(/\|/g, '/')} | ${n.changes} | ${n.refused} |`);
  }

  const todo: string[] = [];
  if (!enforced) todo.push('Decide if the policy can now block: `mode: enforce`.');
  if (approvals.tooFast > 0)
    todo.push(
      `${many(approvals.tooFast, 'answer')} came in less than 5 seconds. Somebody may be approving without reading: ask less often, or ask two people.`,
    );
  const answered = approvals.approved + approvals.refused;
  if (answered >= 20 && approvals.refused === 0)
    todo.push(
      `All ${answered} answers were yes. Look for a rule that could allow the routine ones, so that a question stays rare.`,
    );
  if (approvals.open > 0)
    todo.push(
      `${many(approvals.open, 'question')} without an answer in this period. Check who is on duty.`,
    );
  if (now.errors > 0)
    todo.push(`${many(now.errors, 'problem')} of Hawkeye itself in the log: \`hawkeye doctor\`.`);
  if (approvals.median !== null)
    lines.push('', `Half of the answers came within ${time(approvals.median)}.`);
  if (todo.length > 0) lines.push('', '## To look at', '', ...todo.map((t) => `- ${t}`));

  lines.push(
    '',
    '---',
    '',
    'Every number counts entries of the log. A refused command may have been harmless, so this report gives no amount saved and no attack avoided. What did not go through Hawkeye is not here.',
    '',
  );
  return lines.join('\n');
}
