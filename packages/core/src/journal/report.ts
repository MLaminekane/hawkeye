/**
 * What happened during a period, in words for somebody who does not read logs.
 *
 * Every number is a count of entries of the log. Nothing is estimated: no money saved, no attack
 * avoided. A refused action may have been harmless, and nobody can know.
 */

import type { AuditEntry } from '../protection/store.js';

/** Faster than this, a person can hardly have read the request. */
const TOO_FAST = 5_000;

export interface PeriodSummary {
  refused: {
    total: number;
    /** Title of the strongest risk of each refusal. */
    byRisk: Record<string, number>;
  };
  /** Refused, and not accepted later in the same period. Latest last. */
  stillRefused: { action: string; agent: string; why: string }[];
  /** Questions shown inside the agent. Its answer does not come back to Hawkeye. */
  asked: number;
  /** Answers given to Hawkeye itself, in the dashboard or in a terminal. */
  answers: {
    approved: number;
    refused: number;
    /** Half of the answers came faster than this, in milliseconds. */
    median: number | null;
    tooFast: number;
  };
  injections: number;
  /** Freezes and stops of everything or of a session. */
  stops: number;
  errors: number;
  agents: Record<string, { refused: number; asked: number }>;
}

const link = (entry: AuditEntry): string => {
  const id = entry.detail?.approval;
  return typeof id === 'string' ? id : '';
};

export function summarize(entries: AuditEntry[]): PeriodSummary {
  const out: PeriodSummary = {
    refused: { total: 0, byRisk: {} },
    stillRefused: [],
    asked: 0,
    answers: { approved: 0, refused: 0, median: null, tooFast: 0 },
    injections: 0,
    stops: 0,
    errors: 0,
    agents: {},
  };
  /** When each request was first made. */
  const open = new Map<string, number>();
  const delays: number[] = [];
  for (const entry of entries) {
    const at = Date.parse(entry.time);
    const by = entry.agent ?? entry.actor;
    const { kind, decision } = entry;
    if (kind === 'decision') {
      const agent = (out.agents[by] ??= { refused: 0, asked: 0 });
      if (decision === 'ask') {
        out.asked++;
        agent.asked++;
      } else if (decision === 'deny') {
        out.refused.total++;
        agent.refused++;
        const main = [...entry.signals].sort((a, b) => b.score - a.score)[0];
        const risk = main?.title ?? 'Stopped or frozen by a person';
        out.refused.byRisk[risk] = (out.refused.byRisk[risk] ?? 0) + 1;
        out.stillRefused.push({ action: entry.action ?? '', agent: by, why: risk });
        const id = link(entry);
        if (id && !open.has(id)) open.set(id, at);
      }
    } else if (kind === 'approval' && decision) {
      if (decision === 'allow') {
        out.answers.approved++;
        out.stillRefused = out.stillRefused.filter(
          (r) => r.action !== entry.action || r.agent !== by,
        );
      } else out.answers.refused++;
      const since = open.get(link(entry));
      if (since !== undefined) {
        delays.push(at - since);
        open.delete(link(entry));
      }
    } else if (kind === 'injection') out.injections++;
    else if (kind === 'stop') out.stops++;
    else if (kind === 'error') out.errors++;
  }
  delays.sort((a, b) => a - b);
  out.answers.median = delays.length > 0 ? delays[Math.floor(delays.length / 2)]! : null;
  out.answers.tooFast = delays.filter((d) => d < TOO_FAST).length;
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
}

export function writeReport({ from, to, now, before, problem }: ReportFacts): string {
  const day = (iso: string): string => iso.slice(0, 10);
  const versus = (a: number, b: number): string => (a === b ? 'same as before' : `${b} before`);
  const { refused, answers } = now;
  const lines: string[] = [
    `# What the agents were stopped on, ${day(from)} to ${day(to)}`,
    '',
    problem
      ? `**The log was altered: ${problem}. Do not rely on the numbers below.**`
      : 'The log is intact: no entry was changed or removed.',
    '',
    '## In short',
    '',
    `- ${many(refused.total, 'action')} refused (${versus(refused.total, before.refused.total)})`,
    `- ${many(now.asked, 'question')} asked inside the agent (${versus(now.asked, before.asked)}). Hawkeye does not see that answer`,
    `- ${many(answers.approved + answers.refused, 'answer')} given to Hawkeye: ${answers.approved} accepted, ${answers.refused} refused`,
    `- ${many(now.injections, 'text')} with hidden instructions found (${versus(now.injections, before.injections)})`,
    `- ${many(now.stops, 'emergency stop or freeze', 'emergency stops or freezes')}`,
  ];

  const risks = Object.entries(refused.byRisk).sort((a, b) => b[1] - a[1]);
  if (risks.length > 0) {
    lines.push('', '## Why actions were refused', '');
    for (const [risk, n] of risks.slice(0, 10)) lines.push(`- ${risk}: ${n}`);
    if (risks.length > 10) lines.push(`- and ${risks.length - 10} rarer reasons`);
  }
  if (now.stillRefused.length > 0) {
    lines.push('', '## Refused, and not accepted since', '');
    for (const item of now.stillRefused.slice(-10))
      lines.push(`- ${quote(item.action)}, by ${quote(item.agent)}: ${item.why}`);
    if (now.stillRefused.length > 10)
      lines.push(`- and ${now.stillRefused.length - 10} earlier ones`);
  }
  const agents = Object.entries(now.agents)
    .filter(([, n]) => n.refused + n.asked > 0)
    .sort((a, b) => b[1].refused - a[1].refused);
  if (agents.length > 0) {
    lines.push('', '## By agent', '', '| Agent | Refused | Asked |', '| --- | ---: | ---: |');
    for (const [name, n] of agents.slice(0, 20))
      lines.push(`| ${quote(name).replace(/\|/g, '/')} | ${n.refused} | ${n.asked} |`);
  }

  const todo: string[] = [];
  if (answers.tooFast > 0)
    todo.push(
      `${many(answers.tooFast, 'answer')} came in less than 5 seconds. Somebody may be approving without reading.`,
    );
  if (answers.approved >= 20 && answers.refused === 0)
    todo.push(
      `All ${answers.approved} answers were yes. Look for a rule that refuses ordinary work, so that a question stays rare.`,
    );
  if (now.errors > 0)
    todo.push(`${many(now.errors, 'problem')} of Hawkeye itself in the log: \`hawkeye doctor\`.`);
  if (answers.median !== null)
    lines.push('', `Half of the answers came within ${time(answers.median)}.`);
  if (todo.length > 0) lines.push('', '## To look at', '', ...todo.map((t) => `- ${t}`));

  lines.push(
    '',
    '---',
    '',
    'Every number counts entries of the log. A refused action may have been harmless, so this report gives no amount saved and no attack avoided. Actions without any risk are not in the log, and what did not go through Hawkeye is not here.',
    '',
  );
  return lines.join('\n');
}
