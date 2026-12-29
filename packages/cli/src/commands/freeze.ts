/** hawkeye freeze, unfreeze, approvers: hold the agents, and say who may let them go. */

import { readFileSync } from 'node:fs';
import chalk from 'chalk';
import { Command } from 'commander';
import { addApprover, approvers, removeApprover } from '../approvers.js';
import { identify, question, type PersonOptions } from '../person.js';
import { asPerson, person, refuseInsideAgent, withGuardStore } from './control.js';

export const freezeCommand = new Command('freeze')
  .description(
    'block every change made by agents, let them read files and the web, and run a few read-only commands',
  )
  .argument('[reason...]', 'shown to the agents')
  .action((words: string[]) =>
    withGuardStore((store) => {
      store.freeze(words.join(' ') || 'frozen by a person', person());
      console.log(
        chalk.red(
          '  Frozen. Agents can read files and the web, and run a few read-only commands. Nothing else.',
        ),
      );
      console.log(
        chalk.dim('  A command already running is not interrupted. To resume: hawkeye unfreeze'),
      );
      console.log(chalk.dim('  Only agents with the Hawkeye hooks are frozen.'));
    }),
  );

export const unfreezeCommand = asPerson(
  new Command('unfreeze').description('let agents change things again, under the usual checks'),
).action((options: PersonOptions) => {
  refuseInsideAgent();
  return withGuardStore(async (store) => {
    if (!store.frozen()) return console.log('  Nothing is frozen.');
    store.unfreeze(await identify(store, options));
    console.log(chalk.green('  Agents can change things again, under the usual checks.'));
  });
});

// ── approvers ──

export const approversCommand = new Command('approvers')
  .description('people who can say yes to an agent, each with a code')
  .addCommand(
    new Command('list').action(() =>
      withGuardStore((store) => {
        const names = approvers(store).map((a) => a.name);
        console.log(
          names.length > 0
            ? names.map((n) => `  ${n}`).join('\n')
            : '  Nobody yet: anyone at a terminal of this account can approve.\n  hawkeye approvers add <name>',
        );
      }),
    ),
    { isDefault: true },
  )
  .addCommand(
    asPerson(new Command('add').argument('<name>')).action(
      (name: string, options: PersonOptions) => {
        refuseInsideAgent();
        return withGuardStore(async (store) => {
          // The first one needs nobody. After that, an approver vouches for the next.
          const lines = options.codeStdin ? readFileSync(0, 'utf8').trim().split('\n') : [];
          const known = approvers(store).length > 0;
          const by = await identify(
            store,
            options.codeStdin && known ? { ...options, code: lines.shift() ?? '' } : options,
          );
          let code = lines[0]?.trim() ?? '';
          if (!options.codeStdin) {
            code = await question(`  New code for ${name}, 6 characters or more: `, true);
            if ((await question('  Again: ', true)) !== code)
              throw new Error('The two codes differ');
          }
          addApprover(store, name, code, by);
          console.log(chalk.green(`  ${name} can approve. From now on, approvals need a code.`));
        });
      },
    ),
  )
  .addCommand(
    asPerson(new Command('remove').argument('<name>')).action(
      (name: string, options: PersonOptions) => {
        refuseInsideAgent();
        return withGuardStore(async (store) => {
          const by = await identify(store, options);
          if (!removeApprover(store, name, by)) throw new Error(`${name} is not an approver`);
          console.log(`  ${name} can no longer approve.`);
        });
      },
    ),
  );
