/** The `work` command: a time without questions, in one project, with a report at the end. */

import chalk from 'chalk';
import { Command } from 'commander';
import type { AuditEntry, GuardStore } from '@mklamine/hawkeye-core/protection';
import { findProject } from '../guard.js';
import { endWork, lastWork, MOST_HOURS, openWork, startWork, type Work } from '../grants.js';
import { person, printable, refuseInsideAgent } from './control.js';
import { withGuardStore } from './governor.js';

export interface WorkReport {
  work: Work;
  open: boolean;
  /** Would have been asked, and went through because of the session. */
  through: AuditEntry[];
  /** Refused all the same. */
  refused: AuditEntry[];
}

export function workReport(store: GuardStore, project: string): WorkReport | null {
  const work = lastWork(store, project);
  if (!work) return null;
  const entries = store
    .entries({ project, since: work.from, limit: 10_000 })
    .filter((e) => e.kind === 'decision' && e.time <= work.until)
    .reverse();
  return {
    work,
    open: openWork(store, project) !== null,
    through: entries.filter((e) => e.detail?.work === work.id),
    refused: entries.filter((e) => e.decision === 'deny'),
  };
}

const hour = (iso: string): string => new Date(iso).toTimeString().slice(0, 5);

function show(report: WorkReport): void {
  const { work, open, through, refused } = report;
  const line = (e: AuditEntry): void => {
    console.log(`    ${chalk.dim(hour(e.time))} ${printable(e.action).slice(0, 100)}`);
    console.log(`          ${chalk.dim(printable(e.reason).slice(0, 160))}`);
  };
  console.log('');
  console.log(
    `  ${open ? chalk.yellow('Open') : 'Closed'}, ${hour(work.from)} to ${hour(work.until)}, by ${work.by}${work.why ? `: ${printable(work.why)}` : ''}`,
  );
  console.log(`  ${through.length} let through without a question`);
  through.slice(-20).forEach(line);
  console.log(`  ${refused.length} refused all the same`);
  refused.slice(-20).forEach(line);
}

export const workCommand = new Command('work')
  .description('work for a time without questions in this project, everything written down')
  .option('--json', 'print JSON')
  .action(({ json }: { json?: boolean }) =>
    withGuardStore((store) => {
      const report = workReport(store, findProject(process.cwd()));
      if (json) console.log(JSON.stringify(report));
      else if (report) show(report);
      else console.log('  No work session here yet. To open one: hawkeye work start --hours 1');
    }),
  )
  .addCommand(
    new Command('start')
      .description('stop asking in this project. What is refused stays refused')
      .option('--hours <n>', `how long, ${MOST_HOURS} at most`, '1')
      .option('--why <text>', 'what you are doing', '')
      .action(({ hours, why }: { hours: string; why: string }) => {
        refuseInsideAgent();
        return withGuardStore((store) => {
          try {
            const project = findProject(process.cwd());
            const work = startWork(store, project, person(), Number(hours), why);
            console.log(chalk.yellow(`  Open until ${hour(work.until)}, in ${project} only.`));
            console.log(
              '  Not covered: what is refused outright, your own rules, the budget, a freeze, the governor, and a text that gives orders to the agent.',
            );
            console.log(chalk.dim('  To end it: hawkeye work stop'));
          } catch (error) {
            console.error(chalk.red(`  ${(error as Error).message}`));
            process.exitCode = 1;
          }
        });
      }),
  )
  .addCommand(
    new Command('stop').description('ask again from now on, and show what happened').action(() => {
      refuseInsideAgent();
      return withGuardStore((store) => {
        const project = findProject(process.cwd());
        if (!endWork(store, project, person())) {
          console.log('  No work session is open here.');
          return;
        }
        show(workReport(store, project)!);
      });
    }),
  );
