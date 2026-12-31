/** The `key` command: give an agent the use of an API key, never the key. */

import chalk from 'chalk';
import { Command } from 'commander';
import { question } from '../governor/person.js';
import { findProject } from '../guard.js';
import { addKey, DOOR_PORT, keys, PROVIDERS, removeKey, serveKeys } from '../key-door.js';
import { person, printable, refuseInsideAgent } from './control.js';
import { withGuardStore } from './governor.js';

async function readValue(): Promise<string> {
  if (process.stdin.isTTY) return (await question('  Paste the key (not shown): ', true)).trim();
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8').trim();
}

interface AddOptions {
  provider?: string;
  host?: string;
  header: string;
  prefix: string;
  days: string;
}

export const keyCommand = new Command('key')
  .description('let an agent use an API key without seeing it')
  .action(() =>
    withGuardStore((store) => {
      const list = keys(store);
      if (list.length === 0) return console.log('  No key yet. To add one: hawkeye key add openai');
      for (const k of list)
        console.log(
          `  ${chalk.bold(k.name)}  ${k.host}  ${chalk.dim(`until ${k.until.slice(0, 10)}, ${printable(k.project)}`)}`,
        );
    }),
  )
  .addCommand(
    new Command('add')
      .description('store a key and give a pass for it. The key is asked, never an argument')
      .argument('<name>', `${Object.keys(PROVIDERS).join(', ')}, or a name of yours with --host`)
      .option('--provider <name>', 'which settings to use, when the name is another one')
      .option('--host <host>', 'the only host that receives the key')
      .option('--header <name>', 'with --host, header that carries it', 'authorization')
      .option('--prefix <text>', 'with --host, what comes before it', 'Bearer ')
      .option('--days <n>', 'how long', '30')
      .action(async (name: string, options: AddOptions) => {
        refuseInsideAgent();
        const provider = options.host
          ? { host: options.host, header: options.header, prefix: options.prefix }
          : PROVIDERS[options.provider ?? name];
        if (!provider) {
          console.error(
            chalk.red(
              `  Say which host receives it: --host, or ${Object.keys(PROVIDERS).join(', ')}`,
            ),
          );
          process.exitCode = 1;
          return;
        }
        const value = await readValue();
        await withGuardStore((store) => {
          const { host, header, prefix } = provider;
          const project = findProject(process.cwd());
          const pass = addKey(
            store,
            { name, project, host, header, prefix, value, by: person() },
            Number(options.days) || 30,
          );
          const door = `http://127.0.0.1:${DOOR_PORT}`;
          const env = 'env' in provider ? PROVIDERS[options.provider ?? name]?.env : undefined;
          console.log(chalk.green(`  Stored. Only ${host} can receive it.`));
          console.log('  Put this in the settings of the project, in place of the key:');
          console.log('');
          console.log(
            env ? `${env.key}=${pass}\n${env.url}=${door}${env.path}` : `${door}\n${pass}`,
          );
          console.log('');
          console.log(
            chalk.dim(
              '  The pass works on this machine only, while `hawkeye monitor` or `hawkeye key serve` runs. It is shown once.',
            ),
          );
        });
      }),
  )
  .addCommand(
    new Command('remove')
      .description('forget a key: its pass stops working at once')
      .argument('<name>')
      .action((name: string) => {
        refuseInsideAgent();
        return withGuardStore((store) => {
          if (removeKey(store, name, person())) return console.log('  Removed.');
          console.error(chalk.red(`  No such key: ${printable(name)}`));
          process.exitCode = 1;
        });
      }),
  )
  .addCommand(
    new Command('serve')
      .description('open the door here, when the monitor does not run')
      .action(async () => {
        refuseInsideAgent();
        const stop = new AbortController();
        for (const name of ['SIGINT', 'SIGTERM'] as const) process.on(name, () => stop.abort());
        await serveKeys({ signal: stop.signal, log: (line) => console.log(`  ${line}`) });
      }),
  );
