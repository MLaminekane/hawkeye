import { Command } from 'commander';
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import chalk from 'chalk';
import { Storage } from '@mklamine/hawkeye-core';
import { getDefaultConfig } from '../config.js';

/** Prepares a project. Says what it wrote, or `null` when it was ready already. */
export function initProject(folder: string): string[] | null {
  const state = join(folder, '.hawkeye');
  const existing = lstatSync(state, { throwIfNoEntry: false });
  if (existing && !existing.isDirectory()) throw new Error('Expected a real .hawkeye directory');
  if (existing) return null;
  const ignored = join(folder, '.gitignore');
  const previous = lstatSync(ignored, { throwIfNoEntry: false });
  if (previous && !previous.isFile()) throw new Error('Expected a regular .gitignore file');
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, 'config.json'), JSON.stringify(getDefaultConfig(), null, 2), 'utf-8');
  new Storage(join(state, 'traces.db')).close();
  const written = ['Database: traces.db'];

  const entry = '\n# Hawkeye\n.hawkeye/\n';
  if (!existsSync(ignored)) {
    writeFileSync(ignored, entry.trimStart(), 'utf-8');
    written.push('Created .gitignore');
  } else if (!readFileSync(ignored, 'utf-8').includes('.hawkeye')) {
    appendFileSync(ignored, entry);
    written.push('Added .hawkeye/ to .gitignore');
  }
  return written;
}

export const initCommand = new Command('init')
  .description('Initialize Hawkeye in the current project')
  .action(() => {
    const cwd = process.cwd();
    const written = initProject(cwd);
    if (!written) {
      console.log(chalk.yellow('⚠ .hawkeye/ already exists. Skipping.'));
      return;
    }
    for (const line of written) console.log(chalk.dim(`  ${line}`));
    console.log(chalk.green('✓ Hawkeye initialized'));
    console.log(chalk.dim(`  Config: ${join(cwd, '.hawkeye', 'config.json')}`));
    console.log('');
    console.log(
      `  Next: ${chalk.cyan('hawkeye hooks install')}, then ${chalk.cyan('hawkeye doctor')}`,
    );
  });
