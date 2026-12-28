/** hawkeye passport: who sent an agent, to do what, with which rights. */

import chalk from 'chalk';
import { Command } from 'commander';
import type { Effect, PassportRights } from '@mklamine/hawkeye-core/governor';
import { identify, type PersonOptions } from '../governor/person.js';
import {
  holderOf,
  issuePassport,
  listPassports,
  passportCost,
  revokePassport,
  type Holder,
} from '../governor/passports.js';
import { printable, refuseInsideAgent } from './control.js';
import { asPerson, withGuardStore } from './governor.js';

interface Rights {
  tools?: string[];
  environments?: string[];
  effects?: string[];
  budget?: string;
  hours: string;
  model?: string;
}

const withRights = (command: Command): Command =>
  command
    .argument('<agent>', 'name of the agent, used by the policy and the journal')
    .requiredOption('--mandate <text>', 'what it is sent to do')
    .option('--tools <names...>', 'governed tools, and MCP tools such as mcp__github__*')
    .option('--environments <names...>', 'environments of the policy')
    .option('--effects <names...>', 'read, write, destructive, exposure, unknown')
    .option('--budget <dollars>', 'stop it when it spent that')
    .option('--hours <n>', 'how long it lasts', '8')
    .option('--model <name>', 'model, as declared');

const rights = (o: Rights): PassportRights & { model?: string; hours: number } => ({
  ...(o.tools ? { tools: o.tools } : {}),
  ...(o.environments ? { environments: o.environments } : {}),
  ...(o.effects ? { effects: o.effects as Effect[] } : {}),
  ...(o.budget !== undefined ? { budget: Number(o.budget) } : {}),
  ...(o.model ? { model: o.model } : {}),
  hours: Number(o.hours),
});

const show = ({ passport: p, chain, problem }: Holder, spent: number): void => {
  const row = (name: string, value: string): void =>
    console.log(`  ${chalk.dim(name.padEnd(12))} ${printable(value)}`);
  console.log(
    `\n  ${chalk.bold(p.id)}  ${printable(p.agent)}  ${problem ? chalk.red(problem) : chalk.green('valid')}`,
  );
  row('Mandate', p.mandate);
  row(
    'Answers',
    chain.length > 1
      ? `${p.owner}, through ${chain
          .slice(0, -1)
          .map((c) => `${c.passport.agent} (${c.passport.id})`)
          .join(', ')}`
      : p.owner,
  );
  row('Until', p.expires.slice(0, 16).replace('T', ' '));
  if (p.model) row('Model', `${p.model} (declared)`);
  for (const name of ['tools', 'environments', 'effects'] as const)
    if (p[name]) row(name[0]!.toUpperCase() + name.slice(1), p[name].join(', '));
  if (p.budget !== undefined) row('Budget', `$${spent.toFixed(2)} of $${p.budget}`);
};

export const passportCommand = new Command('passport')
  .description('give an agent a mandate with an owner, rights, a budget and an end')
  .addCommand(
    new Command('list').option('--json', 'print JSON').action(({ json }: { json?: boolean }) =>
      withGuardStore((store) => {
        const all = listPassports(store);
        if (json)
          return console.log(
            JSON.stringify(
              all.map((h) => ({
                ...h.passport,
                problem: h.problem,
                spent: passportCost(store, h.passport.id),
              })),
              null,
              2,
            ),
          );
        if (all.length === 0) console.log('  None. hawkeye passport issue <agent> --mandate "…"');
        for (const holder of all) show(holder, passportCost(store, holder.passport.id));
        console.log('');
      }),
    ),
    { isDefault: true },
  )
  .addCommand(
    new Command('show')
      .description('print one passport, with the signed chain it comes from')
      .argument('<id>')
      .option('--json', 'print the signed chain, to verify it elsewhere')
      .action((id: string, { json }: { json?: boolean }) =>
        withGuardStore((store) => {
          const holder = holderOf(store, id);
          if (json)
            console.log(
              JSON.stringify(
                holder.chain.map(({ passport, key, signature }) => ({ passport, key, signature })),
                null,
                2,
              ),
            );
          else show(holder, passportCost(store, id));
        }),
      ),
  )
  .addCommand(
    asPerson(withRights(new Command('issue').description('send an agent, as a person'))).action(
      (agent: string, options: Rights & { mandate: string } & PersonOptions) => {
        refuseInsideAgent();
        return withGuardStore(async (store) => {
          const owner = await identify(store, options);
          const { token, signed } = issuePassport(store, {
            agent,
            owner,
            mandate: options.mandate,
            ...rights(options),
          });
          console.error(`  Passport ${signed.passport.id}, until ${signed.passport.expires}`);
          console.error('  hawkeye run --passport <token> -- claude. The token is shown once:');
          console.log(token);
        });
      },
    ),
  )
  .addCommand(
    withRights(
      new Command('delegate').description('for an agent: give a sub-agent a narrower passport'),
    ).action((agent: string, options: Rights & { mandate: string }) =>
      withGuardStore((store) => {
        const parent = process.env.HAWKEYE_PASSPORT;
        if (!parent) throw new Error('Only an agent that has a passport can delegate');
        const [, id = ''] = parent.split('_');
        const { owner } = holderOf(store, id).passport;
        const { token } = issuePassport(
          store,
          { agent, owner, mandate: options.mandate, ...rights(options) },
          parent,
        );
        console.error('  Start the sub-agent with HAWKEYE_PASSPORT set to:');
        console.log(token);
      }),
    ),
  )
  .addCommand(
    asPerson(
      new Command('revoke')
        .description('end a passport and all those that come from it')
        .argument('<id>'),
    ).action((id: string, options: PersonOptions) => {
      refuseInsideAgent();
      return withGuardStore(async (store) => {
        const count = revokePassport(store, id, await identify(store, options));
        console.log(
          count > 0
            ? chalk.green(`  ${count} passports ended. Their agents can only read.`)
            : '  It was already over.',
        );
      });
    }),
  );
