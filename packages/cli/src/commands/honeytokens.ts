/** hawkeye honeytokens: fake credentials that stop the session of whoever reads them. */

import { existsSync } from 'node:fs';
import chalk from 'chalk';
import { Command } from 'commander';
import { honeytokens, plantHoneytokens, removeHoneytokens } from '../honeytokens.js';
import { person, refuseInsideAgent } from './control.js';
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
