/** The `machine` command: look at this machine now, and answer what the watch found. */

import chalk from 'chalk';
import { Command } from 'commander';
import type { GuardStore } from '@mklamine/hawkeye-core/protection';
import { loadMachineConfig } from '../guard.js';
import { queueAll } from '../monitor.js';
import { accept, close, forget, incidents, known, pause } from '../watch/machine/incidents.js';
import { machineReport, Watcher } from '../watch/machine/index.js';
import { SENT } from '../watch/machine/apps.js';
import type { Severity } from '../watch/machine/signals.js';
import { PURPOSES } from '../trackers.js';
import { person, printable, refuseInsideAgent } from './control.js';
import { withGuardStore } from './governor.js';

const COLORS: Record<Severity, (text: string) => string> = {
  critical: chalk.red.bold,
  high: chalk.red,
  medium: chalk.yellow,
  low: chalk.dim,
};
const DOTS = {
  ok: chalk.green('●'),
  limited: chalk.yellow('●'),
  off: chalk.dim('○'),
  failed: chalk.red('●'),
};

function show(store: GuardStore): void {
  const { watch, sources, findings, callers, apps, incidents: list } = machineReport(store);
  const line = (text: string): void => console.log(`  ${text}`);
  const open = list.filter(({ status }) => status === 'open');
  console.log('');
  // First, so that a green line about the programs does not hide the rest.
  if (open.length > 0)
    line(chalk.yellow(`${open.length} ${open.length === 1 ? 'thing' : 'things'} to check, below`));
  if (findings) {
    const { programs, agents } = findings;
    const all = [...programs, ...agents];
    const strange = all.filter((p) => p.verdict === 'suspicious').length;
    const total = `${programs.length} programs and ${agents.length} agents`;
    line(
      strange > 0
        ? chalk.red(`${strange} suspicious among ${total}`)
        : (open.length > 0 ? String : chalk.green)(`No sign of malicious software in ${total}`),
    );
    for (const p of all.filter(({ verdict }) => verdict === 'suspicious' || verdict === 'look'))
      line(`  ${printable(p.name)}: ${printable(p.reasons.join(' '))}`);
  }
  if (callers) line(`${callers.length} programs are connected to other machines`);
  for (const { app, trackers } of apps ?? [])
    for (const t of trackers)
      line(
        chalk.dim(
          `${printable(app)} → ${t.company} (${PURPOSES[t.purpose]})${t.target ? `, hidden behind ${printable(t.host)}` : ''}${t.sent.length > 0 ? `, received ${t.sent.map((s) => SENT[s]).join(' and ')}` : ''}`,
        ),
      );
  for (const i of open) {
    line(`${COLORS[i.severity](i.severity.padEnd(8))} ${i.id}  ${printable(i.title)}`);
    line(chalk.dim(`${' '.repeat(19)}${printable(i.why)}`));
  }
  console.log('');
  for (const { id, state, detail } of sources ?? [])
    line(`${DOTS[state]} ${id.padEnd(12)} ${chalk.dim(printable(detail))}`);
  console.log('');
  line(
    watch.running
      ? `Watched continuously: ${Math.floor((watch.watched ?? 1) * 100)}% of the time since ${watch.since!.slice(0, 16).replace('T', ' ')}`
      : 'Nobody watches between two looks. To watch while a terminal stays open: hawkeye monitor',
  );
  line(
    chalk.dim('This is not an antivirus. Finding nothing does not prove that there is nothing.'),
  );
}

const answer = (name: string, description: string): Command =>
  new Command(name)
    .description(description)
    .argument('<id>', 'incident')
    .hook('preAction', () => refuseInsideAgent());

async function attempt(action: () => void | Promise<void>, done: string): Promise<void> {
  try {
    await action();
    console.log(chalk.green(`  ${done}`));
  } catch (error) {
    console.error(chalk.red(`  ${(error as Error).message}`));
    process.exitCode = 1;
  }
}

export const machineCommand = new Command('machine')
  .description('look for suspicious programs, connections and agents on this machine')
  .option('--json', 'print JSON')
  .action(({ json }: { json?: boolean }) =>
    withGuardStore(async (store) => {
      await new Watcher().check(store, (payload) =>
        queueAll(store, loadMachineConfig(store.home).alerts, payload),
      );
      if (json) console.log(JSON.stringify(machineReport(store), null, 2));
      else show(store);
      const urgent = ['critical', 'high'];
      if (incidents(store).some((i) => i.status === 'open' && urgent.includes(i.severity)))
        process.exitCode = 1;
    }),
  )
  .addCommand(
    answer('close', 'say that an incident is dealt with')
      .option('--note <text>', 'what it was', '')
      .action((id: string, { note }: { note: string }) =>
        withGuardStore((store) => attempt(() => close(store, id, person(), note), 'Closed.')),
      ),
  )
  .addCommand(
    answer('known', 'say that this exact thing is normal here, for a time')
      .option('--days <n>', 'until it is reported again', '90')
      .option('--note <text>', 'why', '')
      .action((id: string, { note, days }: { note: string; days: string }) =>
        withGuardStore((store) =>
          attempt(() => accept(store, id, person(), note, Number(days) || 90), 'Known.'),
        ),
      ),
  )
  .addCommand(
    new Command('exceptions')
      .description('list what you said is normal, or take one back')
      .option('--forget <n>', 'number in the list')
      .action((options: { forget?: string }) =>
        withGuardStore((store) => {
          const list = known(store);
          if (options.forget) {
            refuseInsideAgent();
            const item = list[Number(options.forget) - 1];
            return attempt(() => {
              if (!item) throw new Error('No such exception');
              forget(store, item.rule, item.key, person());
            }, 'It is reported again from now on.');
          }
          if (list.length === 0) console.log('  None.');
          for (const [i, k] of list.entries())
            console.log(
              `  ${i + 1}. ${k.rule}: ${printable(k.key)}  ${chalk.dim(`${k.by}, until ${k.until.slice(0, 10)} ${printable(k.note)}`)}`,
            );
        }),
      ),
  )
  .addCommand(
    answer('pause', 'stop the program of an incident without ending it').action((id: string) =>
      withGuardStore((store) => attempt(() => pause(store, id, person()), 'Paused, not ended.')),
    ),
  )
  .addCommand(
    answer('continue', 'let a paused program go on').action((id: string) =>
      withGuardStore((store) =>
        attempt(() => pause(store, id, person(), 'SIGCONT'), 'It goes on.'),
      ),
    ),
  );
