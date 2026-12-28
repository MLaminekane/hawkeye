/** hawkeye team: answer, freeze and set the policy of several machines from another one. */

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join as joinPath } from 'node:path';
import chalk from 'chalk';
import { Command } from 'commander';
import { Storage } from '@mklamine/hawkeye-core';
import { GuardStore } from '@mklamine/hawkeye-core/protection';
import { makeCertificate } from '../governor/certificate.js';
import { identify, type PersonOptions } from '../governor/person.js';
import { monitorAlive } from '../monitor.js';
import { fingerprintOf, join, leave, sync, teamServer, teamState } from '../team/member.js';
import { invite, machines, removeMachine, teamRoute } from '../team/server.js';
import { printable, refuseInsideAgent } from './control.js';
import { asPerson, withGuardStore } from './governor.js';
import { createDashboard, dashboardFolder, listen } from './serve.js';

const files = (home: string): { cert: string; key: string } => ({
  cert: joinPath(home, 'team', 'tls.crt'),
  key: joinPath(home, 'team', 'tls.key'),
});
const URL_KEY = 'team:url';
const day = (iso: string): string => iso.slice(0, 16).replace('T', ' ');

// ── On the server ──

const serve = new Command('serve')
  .description('start the team server and its dashboard, on a machine without agents')
  .requiredOption('--name <host>', 'name or IP address the other machines use')
  .option('--port <port>', 'port', '8444')
  .option('--host <address>', 'address to listen on', '0.0.0.0')
  .option('--cert <file>', 'certificate, made on first use by default')
  .option('--key <file>', 'private key')
  .action(async (o: { name: string; port: string; host: string; cert?: string; key?: string }) => {
    refuseInsideAgent();
    const folder = dashboardFolder();
    if (!folder) {
      console.error(chalk.red('  The dashboard is not built. Run `pnpm build`.'));
      process.exitCode = 1;
      return;
    }
    await withGuardStore(async (store) => {
      if (teamServer(store)) throw new Error('This machine is a member of another team server');
      const own = files(store.home);
      if (!o.cert && !existsSync(own.cert)) makeCertificate(own.cert, own.key, [o.name]);
      const cert = readFileSync(o.cert ?? own.cert, 'utf8');
      const key = readFileSync(o.key ?? own.key, 'utf8');
      const project = joinPath(store.home, 'team');
      mkdirSync(joinPath(project, '.hawkeye'), { recursive: true, mode: 0o700 });
      const storage = new Storage(joinPath(project, '.hawkeye', 'traces.db'));
      const log = (text: string): void =>
        console.log(`  ${new Date().toISOString().slice(11, 19)}  ${printable(text)}`);
      const { server, close } = createDashboard({
        project,
        storage,
        store,
        files: folder,
        tls: { cert, key },
        route: (req, res) => teamRoute(store, req, res, log),
      });
      try {
        const port = await listen(server, Number(o.port), o.host);
        const url = `https://${o.name.includes(':') ? `[${o.name}]` : o.name}:${port}`;
        store.set(URL_KEY, JSON.stringify({ url, fingerprint: fingerprintOf(cert) }));
        console.log(`  Team server on ${chalk.cyan(url)}`);
        console.log('  Add a machine:     hawkeye team invite <name>');
        console.log(
          `  Sign in a person:  hawkeye access link --role operator --name <name> --url ${url}`,
        );
        await new Promise<void>((resolve) => {
          for (const name of ['SIGINT', 'SIGTERM'] as const) process.once(name, () => resolve());
        });
      } finally {
        close();
        storage.close();
      }
    });
  });

const inviteCommand = asPerson(
  new Command('invite')
    .description('print what to type on a machine to make it join, once, within an hour')
    .argument('<machine>', 'its name for the team'),
).action((name: string, options: PersonOptions) => {
  refuseInsideAgent();
  return withGuardStore(async (store) => {
    const saved = store.get(URL_KEY);
    if (!saved) throw new Error('Start the server first: hawkeye team serve --name <host>');
    const { url, fingerprint } = JSON.parse(saved) as { url: string; fingerprint: string };
    const code = invite(store, name, await identify(store, options));
    console.log(`  hawkeye team join ${url} ${code}.${fingerprint}`);
  });
});

const list = new Command('list').description('list the machines of the team').action(() =>
  withGuardStore((store) => {
    const all = machines(store);
    if (all.length === 0) return console.log('  No machine yet: hawkeye team invite <name>');
    for (const m of all) {
      console.log(
        `  ${chalk.bold(m.name.padEnd(20))} seen ${day(m.seen)}  ${m.mode || '…'}  ${m.seq} entries`,
      );
      if (m.broken) console.log(chalk.red(`    Its log was changed: ${printable(m.broken)}`));
    }
  }),
);

const remove = asPerson(
  new Command('remove').description('stop listening to a machine').argument('<machine>'),
).action((name: string, options: PersonOptions) => {
  refuseInsideAgent();
  return withGuardStore(async (store) => {
    if (!removeMachine(store, name, await identify(store, options)))
      throw new Error(`No machine ${name}`);
    console.log(`  ${name} removed. What it sent stays in the log.`);
  });
});

// ── On a machine with agents ──

const joinCommand = asPerson(
  new Command('join')
    .description('let a team server answer, freeze and set the policy of this machine')
    .argument('<url>')
    .argument('<code>', 'printed by `hawkeye team invite`'),
).action((url: string, code: string, options: PersonOptions) => {
  refuseInsideAgent();
  return withGuardStore(async (store) => {
    const server = await join(store, url, code, await identify(store, options));
    console.log(chalk.green(`  Joined ${server.name} as ${server.machine}.`));
    await sync(store);
    if (!monitorAlive(store))
      console.log(chalk.yellow('  Nothing is sent without the monitor: hawkeye service install'));
  });
});

const leaveCommand = asPerson(
  new Command('leave').description('stop following the team server'),
).action((options: PersonOptions) => {
  refuseInsideAgent();
  return withGuardStore(async (store) => {
    const by = await identify(store, options);
    if (!leave(store, by)) throw new Error('This machine joined no team');
    console.log('  Left. The last policy received stays in force.');
  });
});

const status = new Command('status')
  .description('say if the team server answers this machine')
  .action(() =>
    withGuardStore((store) => {
      const server = teamServer(store);
      if (!server) return console.log('  This machine joined no team.');
      const { at, problem } = teamState(store);
      console.log(`  Server     ${server.name}, ${server.url}, as ${server.machine}`);
      console.log(`  Last talk  ${at ? day(at) : 'never'}`);
      if (problem) console.log(chalk.red(`  Problem    ${printable(problem)}`));
      if (!monitorAlive(store)) {
        console.log(chalk.red('  Nothing is sent: the monitor does not run'));
        process.exitCode = 1;
      }
    }),
  );

export const teamCommand = new Command('team')
  .description('answer, freeze and set the policy of several machines from another one')
  .addCommand(status, { isDefault: true });
for (const command of [serve, inviteCommand, list, remove, joinCommand, leaveCommand])
  teamCommand.addCommand(command);
