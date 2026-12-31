/** hawkeye journal: what the agents did, in a form somebody else can verify. */

import { createPublicKey } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import chalk from 'chalk';
import { Command } from 'commander';
import {
  publicKeyText,
  summarize,
  verifyJournal,
  writeJournal,
  writeReport,
  type PeriodSummary,
} from '@mklamine/hawkeye-core/governor';
import type { AuditEntry, GuardStore } from '@mklamine/hawkeye-core/protection';
import { size } from '../contain/egress.js';
import { machineKey } from '../governor/machine-key.js';
import { activePolicy } from '../governor/policy-store.js';
import { printable } from './control.js';
import { withGuardStore } from './governor.js';

interface Filter {
  since?: string;
  until?: string;
  session?: string;
}

export function select(store: GuardStore, filter: Filter): AuditEntry[] {
  const date = (value: string | undefined): string | undefined => {
    if (!value) return undefined;
    const time = new Date(value);
    if (Number.isNaN(time.getTime())) throw new Error(`Not a date: ${value}`);
    return time.toISOString();
  };
  const since = date(filter.since);
  const until = date(filter.until);
  const out: AuditEntry[] = [];
  let after = 0;
  for (;;) {
    const page = store.entries({
      ascending: true,
      limit: 10_000,
      after,
      ...(since ? { since } : {}),
      ...(filter.session ? { session: filter.session } : {}),
    });
    out.push(...page.filter((e) => !until || e.time <= until));
    if (page.length < 10_000) return out;
    after = page.at(-1)!.seq;
  }
}

const period = (command: Command): Command =>
  command
    .option('--since <date>', 'only after this date')
    .option('--until <date>', 'only before this date')
    .option('--session <id>', 'only this session');

/** The last days in words, compared with the same number of days before. */
export function periodReport(
  store: GuardStore,
  days: number,
): { text: string; now: PeriodSummary; from: string; to: string } {
  const length = days * 24 * 60 * 60_000;
  if (!(length > 0)) throw new Error('The number of days must be more than 0');
  const to = new Date();
  const from = new Date(to.getTime() - length);
  const earlier = new Date(from.getTime() - length);
  const now = summarize(select(store, { since: from.toISOString() }));
  const period = { from: from.toISOString(), to: to.toISOString() };
  const text = writeReport({
    ...period,
    now,
    before: summarize(select(store, { since: earlier.toISOString(), until: period.from })),
    problem: store.verify().problem,
    enforced: activePolicy(store).policy.mode === 'enforce',
  });
  return { text, now, ...period };
}

/** A signed copy, and the key to give apart from it. */
export function signedJournal(
  store: GuardStore,
  filter: Filter,
): { text: string; entries: number; problem: string | null; key: string } {
  const { ok, problem } = store.verify();
  const entries = select(store, filter);
  const key = machineKey(store.home);
  const header = {
    created: new Date().toISOString(),
    machine: hostname(),
    source: { ok, problem },
  };
  return {
    text: writeJournal(entries, header, key),
    entries: entries.length,
    problem,
    key: publicKeyText(createPublicKey(key)),
  };
}

export interface SentLine {
  address: string;
  decision: 'allow' | 'deny';
  model: boolean;
  /** Hawkeye read it. If not, only the size is known. */
  read: boolean;
  requests: number;
  bytes: number;
  found: string[];
  /** Numbers in the journal, for the proof. */
  entries: number[];
}

/** Adds up the entries that the gateway wrote. A refusal is written when it happens, then counted. */
export function sentTo(entries: AuditEntry[]): SentLine[] {
  const lines = new Map<string, SentLine>();
  const counted = new Set(
    entries
      .filter((e) => e.tool === 'network' && e.decision === 'deny' && isList(e, 'sent'))
      .map((e) => `${e.session} ${field(e, 'address')}`),
  );
  const opened = new Set(
    entries
      .filter((e) => e.tool === 'network' && isList(e, 'sent'))
      .map((e) => `${e.session} ${field(e, 'address').split(/[:/]/)[0]}`),
  );
  for (const entry of entries) {
    if (entry.tool !== 'network' || entry.kind !== 'decision') continue;
    const detail = entry.detail as Detail | null;
    const bytes = Number(detail?.bytes ?? NaN);
    const read = field(entry, 'address') !== '';
    if (Number.isNaN(bytes) || (entry.decision !== 'allow' && entry.decision !== 'deny')) continue;
    const address = read ? field(entry, 'address') : (entry.action ?? '').replace(/^connect /, '');
    // The total of a host that was read is already in its addresses.
    if (!read && (entry.decision === 'deny' || opened.has(`${entry.session} ${address}`))) continue;
    if (read && !isList(entry, 'sent'))
      if (entry.decision === 'allow' || counted.has(`${entry.session} ${address}`)) continue;
    const key = `${entry.decision} ${address}`;
    const line = lines.get(key) ?? {
      ...{ address, decision: entry.decision, model: detail?.model === true, read },
      ...{ requests: 0, bytes: 0, found: [], entries: [] },
    };
    line.requests += Number(detail?.requests ?? 1);
    line.bytes += bytes;
    const found = isList(entry, 'found') ? (detail!.found as string[]) : [];
    line.found = [...new Set([...line.found, ...found])];
    line.entries.push(entry.seq);
    lines.set(key, line);
  }
  return [...lines.values()].sort((a, b) => b.bytes - a.bytes);
}
const isList = (entry: AuditEntry, name: string): boolean =>
  Array.isArray((entry.detail as Detail | null)?.[name]);

type Detail = Record<string, unknown>;
export const field = (entry: AuditEntry, name: string): string => {
  const value = (entry.detail as Detail | null)?.[name];
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
};

/** An event and what is linked to it: same run, same approval, or same session at that time. */
export function around(
  store: GuardStore,
  event: string,
  minutes: number,
): { found: AuditEntry; related: AuditEntry[] } {
  const all = select(store, {});
  const found = all.find(
    (e) => String(e.seq) === event.replace(/^#/, '') || field(e, 'approval') === event,
  );
  if (!found) throw new Error(`No event ${event}`);
  const at = Date.parse(found.time);
  const run = field(found, 'run');
  const approval = field(found, 'approval');
  const related = all.filter(
    (e) =>
      (run !== '' && field(e, 'run') === run) ||
      (approval !== '' && field(e, 'approval') === approval) ||
      (Math.abs(Date.parse(e.time) - at) <= minutes * 60_000 &&
        (e.session === found.session || /^(stop|resume|policy|access)$/.test(e.kind))),
  );
  return { found, related };
}

function describe(entry: AuditEntry): string {
  const label =
    entry.kind === 'decision'
      ? { allow: chalk.green('ran'), ask: chalk.yellow('asked'), deny: chalk.red('refused') }[
          entry.decision ?? 'deny'
        ]
      : entry.kind === 'result'
        ? field(entry, 'exit') === '0'
          ? chalk.green('done')
          : chalk.red(`exit ${field(entry, 'exit')}`)
        : chalk.cyan(entry.kind);
  const place = [field(entry, 'effect'), field(entry, 'environment')].filter(Boolean).join(' in ');
  const head = `  ${chalk.dim(entry.time.slice(0, 19).replace('T', ' '))}  #${entry.seq}  ${label}  ${printable(entry.actor)}`;
  const lines = [
    entry.action ? `      ${printable(entry.action).slice(0, 200)}` : '',
    entry.reason ? chalk.dim(`      ${printable(entry.reason).slice(0, 300)}`) : '',
    place ? chalk.dim(`      ${place}`) : '',
  ];
  return [head, ...lines.filter(Boolean)].join('\n');
}

export const journalCommand = new Command('journal')
  .description('read, export and verify what the agents did')
  .addCommand(
    period(
      new Command('list')
        .description('show the events in order')
        .option('-n, --limit <n>', 'number of events', '30')
        .option('--json', 'print JSON'),
    ).action((options: Filter & { limit: string; json?: boolean }) =>
      withGuardStore((store) => {
        const entries = select(store, options).slice(-(Number(options.limit) || 30));
        if (options.json) console.log(JSON.stringify(entries, null, 2));
        else if (entries.length === 0) console.log('  Nothing recorded.');
        else console.log(entries.map(describe).join('\n'));
      }),
    ),
    { isDefault: true },
  )
  .addCommand(
    period(
      new Command('sent')
        .description('what contained sessions sent, by address')
        .option('--json', 'print JSON'),
    ).action((options: Filter & { json?: boolean }) =>
      withGuardStore((store) => {
        const lines = sentTo(select(store, options));
        if (options.json) console.log(JSON.stringify(lines, null, 2));
        else if (lines.length === 0)
          console.log(
            '  Nothing. Only `hawkeye run --contain` counts what leaves, and only the hosts of contain.codeOnlyTo are read.',
          );
        else
          for (const l of lines) {
            const mark = l.decision === 'deny' ? chalk.red('refused') : chalk.green('sent   ');
            const what =
              l.found.length > 0 ? l.found.join(', ') : l.read ? 'no code, no key' : 'not read';
            console.log(
              `  ${mark}  ${printable(l.address)}  ${size(l.bytes)}  ${chalk.dim(`${l.model ? 'the model' : what}  #${l.entries.join(' #')}`)}`,
            );
          }
      }),
    ),
  )
  .addCommand(
    new Command('incident')
      .description('rebuild what happened around one event')
      .argument('<event>', 'number of an event, or id of an approval')
      .option('--minutes <n>', 'how far around the event', '15')
      .action((event: string, { minutes }: { minutes: string }) =>
        withGuardStore((store) => {
          const { found, related } = around(store, event, Number(minutes) || 15);
          console.log(
            `  Around #${found.seq}, ${minutes} minutes, session ${printable(found.session) || 'none'}`,
          );
          const detail = found.detail as Detail | null;
          if (detail?.facts)
            console.log(
              chalk.dim(
                `  Place: ${Object.entries(detail.facts as Record<string, string>)
                  .map(([name, value]) => `${name} ${printable(value)}`)
                  .join(', ')}`,
              ),
            );
          console.log(
            related
              .map((e) =>
                e.seq === found.seq ? `${chalk.bold('▶')}${describe(e).slice(1)}` : describe(e),
              )
              .join('\n'),
          );
          const preview = field(found, 'preview');
          if (preview)
            console.log(
              `\n  What was shown before the decision:\n${preview.replace(/^/gm, '    ')}`,
            );
          const check = store.verify();
          console.log(
            check.ok
              ? chalk.green(`\n  Log intact, ${check.entries} entries.`)
              : chalk.red(`\n  The log was altered: ${check.problem}`),
          );
        }),
      ),
  )
  .addCommand(
    new Command('report')
      .description('sum up a period for somebody who does not read logs')
      .option('--days <n>', 'length of the period', '7')
      .option('-o, --output <file>', 'write a Markdown file')
      .option('--json', 'print the numbers')
      .action(({ days, output, json }: { days: string; output?: string; json?: boolean }) =>
        withGuardStore((store) => {
          const { text, now } = periodReport(store, Number(days));
          if (json) return console.log(JSON.stringify(now, null, 2));
          if (!output) return process.stdout.write(text);
          writeFileSync(output, text);
          console.log(`  ${output} written`);
        }),
      ),
  )
  .addCommand(
    period(
      new Command('export')
        .description('write a signed file that anybody can verify')
        .option('-o, --output <file>', 'file to write', 'hawkeye-journal.jsonl'),
    ).action((options: Filter & { output: string }) =>
      withGuardStore((store) => {
        const { text, entries, problem, key } = signedJournal(store, options);
        writeFileSync(options.output, text, { mode: 0o600 });
        console.log(`  ${entries} entries written to ${options.output}`);
        if (problem) console.log(chalk.red(`  Warning, written in the file too: ${problem}`));
        console.log(
          '  Give this key separately, so that the file cannot be replaced with another:',
        );
        console.log(`    ${key}`);
      }),
    ),
  )
  .addCommand(
    new Command('verify')
      .description('check an exported file, or the log of this machine')
      .argument('[file]', 'exported file')
      .option('--key <key>', 'public key of the machine that wrote it')
      .action((file: string | undefined, { key }: { key?: string }) => {
        if (!file)
          return withGuardStore((store) => {
            const { ok, entries, problem } = store.verify();
            if (!ok) throw new Error(problem ?? 'The log was altered');
            console.log(chalk.green(`  ${entries} entries, all intact.`));
          });
        const check = verifyJournal(readFileSync(file, 'utf8'), key);
        if (!check.ok) {
          console.error(chalk.red(`  Not valid: ${check.problem}`));
          process.exitCode = 1;
          return;
        }
        console.log(
          chalk.green(`  Valid: ${check.entries} entries, nothing changed since the export.`),
        );
        console.log(`  Written on ${printable(check.header?.machine)}, ${check.header?.created}`);
        if (check.header?.source.ok === false) {
          console.log(
            chalk.red(
              `  The log was already altered then: ${printable(check.header.source.problem)}`,
            ),
          );
          process.exitCode = 1;
        }
        if (!key)
          console.log(
            chalk.yellow(
              `  Signed by ${check.key}\n  Without --key, this does not prove which machine wrote it.`,
            ),
          );
      }),
  );
