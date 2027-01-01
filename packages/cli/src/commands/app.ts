/** hawkeye app: the dashboard as an application of the Mac. */

import chalk from 'chalk';
import { Command } from 'commander';
import { installApp, removeApp } from '../mac-app.js';
import { refuseInsideAgent } from './control.js';

export const appCommand = new Command('app')
  .description('open the dashboard from an application, without a terminal (macOS)')
  .addCommand(
    new Command('install')
      .description('put Hawkeye in the Applications folder of your account, or update it')
      .action(async () => {
        refuseInsideAgent();
        try {
          console.log(`  ${chalk.green('●')} Installed: ${await installApp()}`);
          console.log(chalk.dim('  Open it from Spotlight or the Finder.'));
        } catch (error) {
          console.error(chalk.red(`  ${(error as Error).message}`));
          process.exitCode = 1;
        }
      }),
  )
  .addCommand(
    new Command('remove').description('remove it. Nothing else changes').action(() => {
      refuseInsideAgent();
      console.log(removeApp() ? '  Removed.' : '  The application is not installed.');
    }),
  );
