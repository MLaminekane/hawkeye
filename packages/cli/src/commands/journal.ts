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
} from '@mklamine/hawkeye-core/journal';
import type { AuditEntry, GuardStore } from '@mklamine/hawkeye-core/protection';
import { machineKey } from '../machine-key.js';
import { printable, withGuardStore } from './control.js';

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

const request = (entry: AuditEntry): string => {
  const id = entry.detail?.approval;
  return typeof id === 'string' ? id : '';
};

/** An event and what is linked to it: same request, or same session at that time. */
export function around(
  store: GuardStore,
  event: string,
  minutes: number,
): { found: AuditEntry; related: AuditEntry[] } {
  const all = select(store, {});
  const found = all.find(
    (e) => String(e.seq) === event.replace(/^#/, '') || (event !== '' && request(e) === event),
  );
  if (!found) throw new Error(`No event ${event}`);
  const at = Date.parse(found.time);
  const approval = request(found);
  const related = all.filter(
    (e) =>
      (approval !== '' && request(e) === approval) ||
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
      : chalk.cyan(entry.kind);
  const head = `  ${chalk.dim(entry.time.slice(0, 19).replace('T', ' '))}  #${entry.seq}  ${label}  ${printable(entry.actor)}`;
  const lines = [
    entry.action ? `      ${printable(entry.action).slice(0, 200)}` : '',
    entry.reason ? chalk.dim(`      ${printable(entry.reason).slice(0, 300)}`) : '',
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
          console.log(
            related
              .map((e) =>
                e.seq === found.seq ? `${chalk.bold('▶')}${describe(e).slice(1)}` : describe(e),
              )
              .join('\n'),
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
