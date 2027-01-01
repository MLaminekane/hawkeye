/**
 * hawkeye shield — Supply chain protection.
 *
 * Checks packages against the Hawkeye IOC database. Installs run by a monitored
 * agent are checked automatically by the hook handler; use `scan` elsewhere.
 *
 * Commands:
 *   hawkeye shield status   — Show the IOC database
 *   hawkeye shield scan     — Run an IOC scan on the current project
 *   hawkeye shield update   — Update IOC feed from remote URL
 *   hawkeye shield add      — Add an IOC manually
 *   hawkeye shield disable  — Remove the npm hook left by older versions
 */

import { Command } from 'commander';
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import chalk from 'chalk';
import {
  loadIocDatabase,
  iocStats,
  updateFromFeed,
  addIocPackage,
  addIocDomain,
  addIocHash,
  scanPackages,
} from '@mklamine/hawkeye-core';
import { hawkeyeHome } from '@mklamine/hawkeye-core/protection';

const o = chalk.hex('#ff5f1f');

function getGlobalHookDir(): string {
  return join(homedir(), '.hawkeye', 'hooks');
}

function getHookScriptPath(): string {
  return join(getGlobalHookDir(), 'preinstall.js');
}

function getNpmrcPath(): string {
  // Use user-level .npmrc
  return join(homedir(), '.npmrc');
}

export function hasLegacyHook(): boolean {
  const scriptPath = getHookScriptPath();
  if (!existsSync(scriptPath)) return false;

  // Also check .npmrc for the preinstall hook
  const npmrcPath = getNpmrcPath();
  if (!existsSync(npmrcPath)) return false;

  const npmrc = readFileSync(npmrcPath, 'utf-8');
  return npmrc.includes('hawkeye') && npmrc.includes('preinstall');
}

export function removeLegacyHook(): void {
  // 1. Remove from .npmrc
  const npmrcPath = getNpmrcPath();
  if (existsSync(npmrcPath)) {
    const npmrc = readFileSync(npmrcPath, 'utf-8');
    const lines = npmrc
      .split('\n')
      .filter(
        (l) =>
          !l.startsWith('; Hawkeye Shield') && !(l.includes('hawkeye') && l.includes('preinstall')),
      );
    writeFileSync(npmrcPath, lines.join('\n').replace(/\n{3,}/g, '\n\n') + '\n');
  }

  // 2. Remove hook script
  const scriptPath = getHookScriptPath();
  if (existsSync(scriptPath)) {
    unlinkSync(scriptPath);
  }
}

export interface Threat {
  /** `name@version`, a host, or the SHA-256 of a file. */
  kind: 'package' | 'domain' | 'hash';
  value: string;
  severity: 'critical' | 'high' | 'moderate';
  description?: string;
}

/** Adds something bad to the local list, which every install is compared with. */
export function addThreat({ kind, value, severity, description }: Threat): void {
  const common = {
    severity,
    description: description || 'Manually added IOC',
    addedAt: new Date().toISOString(),
  };
  if (kind === 'package') {
    const at = value.lastIndexOf('@');
    if (at <= 0 || at === value.length - 1) throw new Error('Write it as name@version');
    addIocPackage(
      { name: value.slice(0, at), versions: [value.slice(at + 1)], ...common },
      hawkeyeHome(),
    );
  } else if (kind === 'domain') addIocDomain({ host: value, type: 'c2', ...common }, hawkeyeHome());
  else addIocHash({ sha256: value, fileType: 'unknown', ...common }, hawkeyeHome());
}

// ── Command ──

export const shieldCommand = new Command('shield')
  .description('Supply chain protection — scan packages against known compromised versions')
  .addCommand(
    new Command('disable').description('Remove the npm hook left by older versions').action(() => {
      if (!hasLegacyHook()) {
        console.log('No npm hook to remove.');
        return;
      }

      removeLegacyHook();
      console.log(`  ${chalk.green('✔')} Removed the old npm hook.`);
    }),
  )
  .addCommand(
    new Command('status').description('Show shield and IOC database status').action(() => {
      const db = loadIocDatabase(hawkeyeHome());
      const stats = iocStats(db);

      console.log('');
      console.log(`  ${o('Hawkeye Shield')}`);
      console.log('');
      if (hasLegacyHook()) {
        console.log(
          `  ${chalk.yellow('⚠')} An old npm hook is still in ~/.npmrc. npm ignores it. Remove it with: hawkeye shield disable`,
        );
        console.log('');
      }
      console.log(`  ${o('IOC Database')}`);
      console.log(`  Packages:   ${stats.totalPackages} (${stats.totalVersions} versions)`);
      console.log(`  Domains:    ${stats.totalDomains}`);
      console.log(`  Hashes:     ${stats.totalHashes}`);
      console.log(`  Critical:   ${chalk.red(String(stats.critical))}`);
      console.log(`  Updated:    ${stats.lastUpdated}`);
      if (db.feedUrl) {
        console.log(`  Feed URL:   ${chalk.dim(db.feedUrl)}`);
      }
      console.log('');
    }),
  )
  .addCommand(
    new Command('scan')
      .description('Scan current project for known compromised packages')
      .option('--quick', 'Quick scan — lockfile + package.json only (no node_modules)')
      .option('--json', 'Output as JSON')
      .action((opts) => {
        const cwd = process.cwd();
        const db = loadIocDatabase(hawkeyeHome());
        const result = scanPackages(cwd, db);

        if (opts.json) {
          process.stdout.write(JSON.stringify(result, null, 2));
          return;
        }

        console.log('');
        console.log(`  ${o('Hawkeye Shield Scan')}`);
        console.log('');
        console.log(`  Directory:  ${chalk.dim(cwd)}`);
        console.log(`  Scanned:    ${result.scanned} packages in ${result.duration}ms`);
        console.log('');

        if (result.threats.length === 0) {
          console.log(`  ${chalk.green('✔')} No known threats found.`);
        } else {
          console.log(`  ${chalk.red(`✘ ${result.threats.length} threat(s) detected:`)}`);
          console.log('');
          for (const threat of result.threats) {
            const icon = threat.severity === 'critical' ? chalk.red('✘') : chalk.yellow('⚠');
            const sev =
              threat.severity === 'critical'
                ? chalk.bgRed.white(` ${threat.severity.toUpperCase()} `)
                : chalk.bgYellow.black(` ${threat.severity.toUpperCase()} `);
            console.log(`  ${icon} ${sev} ${chalk.bold(threat.indicator)}`);
            console.log(`    ${threat.description}`);
            if (threat.reference) {
              console.log(`    ${chalk.dim(threat.reference)}`);
            }
            if (threat.attribution) {
              console.log(`    Attribution: ${chalk.dim(threat.attribution)}`);
            }
            console.log('');
          }
        }
        console.log('');

        // Exit with non-zero if critical threats found
        if (result.threats.some((t) => t.severity === 'critical')) {
          process.exit(1);
        }
      }),
  )
  .addCommand(
    new Command('update')
      .description('Update IOC database from remote feed')
      .argument('[url]', 'Feed URL (saved for future updates)')
      .action(async (url?: string) => {
        const feedUrl = url || loadIocDatabase(hawkeyeHome()).feedUrl;
        if (!feedUrl) {
          console.error(chalk.red('No feed URL provided. Usage: hawkeye shield update <url>'));
          console.error(
            chalk.dim('  The URL should return a JSON object with packages/domains/hashes arrays.'),
          );
          process.exit(1);
        }

        console.log(`  Updating IOC database from ${chalk.dim(feedUrl)}...`);
        const result = await updateFromFeed(feedUrl, hawkeyeHome());

        if (result.error) {
          console.error(chalk.red(`  Error: ${result.error}`));
          process.exit(1);
        }

        console.log(`  ${chalk.green('✔')} Added ${result.added} new IOC(s).`);
        const stats = iocStats(loadIocDatabase(hawkeyeHome()));
        console.log(
          `  Database now has ${stats.totalPackages} packages, ${stats.totalDomains} domains, ${stats.totalHashes} hashes.`,
        );
      }),
  )
  .addCommand(
    new Command('add')
      .description('Add an IOC manually')
      .option('--package <name@version>', 'Add a compromised package (e.g. axios@1.14.1)')
      .option('--domain <host>', 'Add a malicious domain/IP')
      .option('--hash <sha256>', 'Add a malicious file hash')
      .option('--severity <level>', 'Severity: critical, high, moderate', 'critical')
      .option('--description <text>', 'Description of the threat')
      .action(
        (opts: {
          package?: string;
          domain?: string;
          hash?: string;
          severity: Threat['severity'];
          description?: string;
        }) => {
          const { severity, description } = opts;
          let added = false;
          try {
            for (const kind of ['package', 'domain', 'hash'] as const) {
              const value = opts[kind];
              if (!value) continue;
              addThreat({ kind, value, severity, ...(description ? { description } : {}) });
              console.log(
                `  ${chalk.green('✔')} Added ${kind} IOC: ${o(kind === 'hash' ? `${value.slice(0, 16)}...` : value)}`,
              );
              added = true;
            }
          } catch (error) {
            console.error(chalk.red((error as Error).message));
            process.exit(1);
          }
          if (!added) {
            console.error('Specify at least one: --package, --domain, or --hash');
            process.exit(1);
          }
        },
      ),
  );
