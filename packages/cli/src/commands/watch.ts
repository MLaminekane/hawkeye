/** hawkeye honeytokens and inventory: notice what should not be there. */

import { existsSync } from 'node:fs';
import chalk from 'chalk';
import { Command } from 'commander';
import { findProject } from '../guard.js';
import { honeytokens, plantHoneytokens, removeHoneytokens } from '../watch/honeytokens.js';
import {
  acceptedInventory,
  acceptInventory,
  compareInventory,
  takeInventory,
} from '../watch/inventory.js';
import { person, printable, refuseInsideAgent } from './control.js';
import { withGuardStore } from './governor.js';

export const honeytokensCommand = new Command('honeytokens')
  .description('leave fake credentials that stop the session of whoever reads them')
  .addCommand(
    new Command('list').action(() =>
      withGuardStore((store) => {
        const tokens = honeytokens(store);
        if (tokens.length === 0) console.log('  None. hawkeye honeytokens plant');
        for (const { path } of tokens)
          console.log(`  ${path}${existsSync(path) ? '' : chalk.yellow('  missing')}`);
      }),
    ),
    { isDefault: true },
  )
  .addCommand(
    new Command('plant').action(() => {
      refuseInsideAgent();
      return withGuardStore((store) => {
        const planted = plantHoneytokens(store, person());
        if (planted.length === 0) console.log('  Already in place.');
        for (const { path } of planted) console.log(chalk.green(`  ${path}`));
        console.log(chalk.dim('  Only agents with the Hawkeye hooks are watched.'));
      });
    }),
  )
  .addCommand(
    new Command('remove').action(() => {
      refuseInsideAgent();
      return withGuardStore((store) => {
        for (const path of removeHoneytokens(store, person())) console.log(`  ${path} removed`);
      });
    }),
  );

export const inventoryCommand = new Command('inventory')
  .description('compare what this machine exposes with the last state you accepted')
  .option('--accept', 'remember the current state as normal')
  .option('--json', 'print JSON')
  .action((options: { accept?: boolean; json?: boolean }) => {
    if (options.accept) refuseInsideAgent();
    return withGuardStore((store) => {
      const problems: string[] = [];
      const now = takeInventory(findProject(process.cwd()), undefined, problems);
      const saved = acceptedInventory(store);
      const changes = saved ? compareInventory(saved, now) : [];
      if (options.json) console.log(JSON.stringify({ inventory: now, changes, problems }, null, 2));
      else if (saved) {
        for (const c of changes)
          console.log(
            `  ${{ new: chalk.yellow('new    '), changed: chalk.yellow('changed'), gone: chalk.dim('gone   ') }[c.kind]} ${c.section}: ${printable(c.name)}  ${chalk.dim(printable(c.kind === 'changed' ? `${c.before} → ${c.after}` : (c.after ?? c.before ?? '')))}`,
          );
        console.log(
          changes.length === 0 ? chalk.green('  Nothing changed.') : `  ${changes.length} changes.`,
        );
      } else
        for (const [section, items] of Object.entries(now))
          console.log(`  ${section.padEnd(18)} ${Object.keys(items).length}`);
      if (!options.json)
        for (const problem of problems)
          console.log(chalk.yellow(`  Not read: ${printable(problem)}`));
      if (options.accept) {
        acceptInventory(store, now, person());
        console.log(chalk.green('  Accepted as the normal state.'));
      } else if (!saved && !options.json)
        console.log(chalk.dim('  No reference yet: hawkeye inventory --accept'));
      if (saved && changes.length > 0 && !options.accept) process.exitCode = 1;
    });
  });
