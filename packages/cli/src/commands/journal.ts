/** hawkeye journal: what the agents did, in a form somebody else can verify. */

import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
} from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import chalk from 'chalk';
import { Command } from 'commander';
import { publicKeyText, verifyJournal, writeJournal } from '@mklamine/hawkeye-core/governor';
import type { AuditEntry, GuardStore } from '@mklamine/hawkeye-core/protection';
import { printable } from './control.js';
import { withGuardStore } from './governor.js';

/** Signs the exports of this machine. Created on first use. */
function machineKey(home: string): KeyObject {
  const file = join(home, 'journal.key');
  if (!existsSync(file)) {
    const { privateKey } = generateKeyPairSync('ed25519');
    writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), {
      mode: 0o600,
      flag: 'wx',
    });
  }
  return createPrivateKey(readFileSync(file, 'utf8'));
}

interface Filter {
  since?: string;
  until?: string;
  session?: string;
}

function select(store: GuardStore, filter: Filter): AuditEntry[] {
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

type Detail = Record<string, unknown>;
const field = (entry: AuditEntry, name: string): string => {
  const value = (entry.detail as Detail | null)?.[name];
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
};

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
    new Command('incident')
      .description('rebuild what happened around one event')
      .argument('<event>', 'number of an event, or id of an approval')
      .option('--minutes <n>', 'how far around the event', '15')
      .action((event: string, { minutes }: { minutes: string }) =>
        withGuardStore((store) => {
          const all = select(store, {});
          const found = all.find(
            (e) => String(e.seq) === event.replace(/^#/, '') || field(e, 'approval') === event,
          );
          if (!found) throw new Error(`No event ${event}`);
          const range = (Number(minutes) || 15) * 60_000;
          const at = Date.parse(found.time);
          const run = field(found, 'run');
          const approval = field(found, 'approval');
          const related = all.filter(
            (e) =>
              (run !== '' && field(e, 'run') === run) ||
              (approval !== '' && field(e, 'approval') === approval) ||
              (Math.abs(Date.parse(e.time) - at) <= range &&
                (e.session === found.session || /^(stop|resume|policy|access)$/.test(e.kind))),
          );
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
    period(
      new Command('export')
        .description('write a signed file that anybody can verify')
        .option('-o, --output <file>', 'file to write', 'hawkeye-journal.jsonl'),
    ).action((options: Filter & { output: string }) =>
      withGuardStore((store) => {
        const { ok, problem } = store.verify();
        const entries = select(store, options);
        const key = machineKey(store.home);
        const header = {
          created: new Date().toISOString(),
          machine: hostname(),
          source: { ok, problem },
        };
        writeFileSync(options.output, writeJournal(entries, header, key), { mode: 0o600 });
        console.log(`  ${entries.length} entries written to ${options.output}`);
        if (!ok) console.log(chalk.red(`  Warning, written in the file too: ${problem}`));
        console.log(
          '  Give this key separately, so that the file cannot be replaced with another:',
        );
        console.log(`    ${publicKeyText(createPublicKey(key))}`);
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
