/** hawkeye honeytokens, inventory and inspect-app: notice what should not be there. */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import chalk from 'chalk';
import { Command } from 'commander';
import { findProject } from '../guard.js';
import { compareApps, inspectApp, type AppReport } from '../watch/app.js';
import { honeytokens, plantHoneytokens, removeHoneytokens } from '../watch/honeytokens.js';
import { compareInventory, takeInventory, type Inventory } from '../watch/inventory.js';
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

const INVENTORY = 'inventory:baseline';

export const inventoryCommand = new Command('inventory')
  .description('compare what this machine exposes with the last state you accepted')
  .option('--accept', 'remember the current state as normal')
  .option('--json', 'print JSON')
  .action((options: { accept?: boolean; json?: boolean }) => {
    if (options.accept) refuseInsideAgent();
    return withGuardStore((store) => {
      const now = takeInventory(findProject(process.cwd()));
      const saved = store.unseal(INVENTORY);
      const changes = saved ? compareInventory(JSON.parse(saved) as Inventory, now) : [];
      if (options.json) console.log(JSON.stringify({ inventory: now, changes }, null, 2));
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
      if (options.accept) {
        store.seal(INVENTORY, JSON.stringify(now));
        store.append({
          kind: 'policy',
          actor: person(),
          reason: `Inventory accepted, ${changes.length} changes`,
        });
        console.log(chalk.green('  Accepted as the normal state.'));
      } else if (!saved && !options.json)
        console.log(chalk.dim('  No reference yet: hawkeye inventory --accept'));
      if (saved && changes.length > 0 && !options.accept) process.exitCode = 1;
    });
  });

const count = (report: AppReport, kind: string): number =>
  report.files.filter((f) => f.kind === kind).length;

export const inspectAppCommand = new Command('inspect-app')
  .description('read a macOS application without running it, and compare it with an older version')
  .argument('<app>', 'path of the .app')
  .option('--against <file>', 'report of an older version, or its .app')
  .option('--save', 'keep this report, to compare the next version with it')
  .option('--json', 'print JSON')
  .action((path: string, options: { against?: string; save?: boolean; json?: boolean }) =>
    withGuardStore((store) => {
      const report = inspectApp(resolve(path));
      const folder = join(store.home, 'apps');
      const kept = join(folder, `${report.id.replace(/[^\w.-]/g, '_') || 'unknown'}.json`);
      const source = options.against ?? (existsSync(kept) ? kept : null);
      const before = !source
        ? null
        : source.replace(/\/$/, '').endsWith('.app')
          ? inspectApp(resolve(source))
          : (JSON.parse(readFileSync(source, 'utf8')) as AppReport);
      const changes = before ? compareApps(before, report) : [];
      if (options.json) console.log(JSON.stringify({ report, changes }, null, 2));
      else {
        const { signature } = report;
        const row = (name: string, value: string): void =>
          console.log(`  ${chalk.dim(name.padEnd(13))} ${value}`);
        console.log(
          `\n  ${chalk.bold(printable(report.name))} ${printable(report.version)}  ${chalk.dim(printable(report.id))}`,
        );
        row(
          'Signature',
          signature.valid
            ? `valid, ${printable(signature.authority) || 'no authority'}, team ${signature.team ?? 'none'}`
            : chalk.red('not valid'),
        );
        row(
          'Notarized',
          signature.notarized === null
            ? 'unknown'
            : signature.notarized
              ? 'yes'
              : chalk.yellow('no'),
        );
        row('Rights', printable(report.entitlements.join(', ')) || 'none');
        row('Asks for', printable(report.usages.join(', ')) || 'nothing');
        row('Code mentions', printable(report.identifiers.join(', ')) || 'nothing recognised');
        row('Addresses', `${report.hosts.length} hosts named in the code`);
        row(
          'Files',
          `${report.files.length}, with ${count(report, 'program')} programs, ${count(report, 'wasm')} WebAssembly, ${count(report, 'opaque')} unreadable`,
        );
        for (const file of report.files.filter((f) => f.kind === 'opaque').slice(0, 10))
          console.log(
            chalk.yellow(
              `    unreadable: ${printable(file.path)} (${Math.ceil(file.size / 1024)} KB)`,
            ),
          );
        for (const file of report.files.filter((f) => f.kind === 'wasm').slice(0, 10))
          console.log(
            chalk.dim(
              `    WebAssembly: ${printable(file.path)} (${Math.ceil(file.size / 1024)} KB)`,
            ),
          );
        if (before) {
          console.log(`\n  Since version ${printable(before.version)}`);
          for (const c of changes)
            console.log(
              `  ${{ high: chalk.red('high  '), medium: chalk.yellow('medium'), low: chalk.dim('low   ') }[c.level]} ${printable(c.text)}`,
            );
          if (changes.length === 0) console.log(chalk.green('  Nothing notable.'));
        }
        console.log(
          chalk.dim(
            '\n  Read without running it. An unreadable file is not proof of bad intent, and a server can',
          ),
        );
        console.log(chalk.dim('  change what the application does without changing any file.'));
      }
      if (options.save) {
        mkdirSync(folder, { recursive: true, mode: 0o700 });
        writeFileSync(kept, JSON.stringify(report), { mode: 0o600 });
        console.log(`  Kept: ${kept}`);
      }
      if (changes.some((c) => c.level === 'high')) process.exitCode = 1;
    }),
  );
