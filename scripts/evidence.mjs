#!/usr/bin/env node
/**
 * Runs the tests and the attacks, and writes the numbers the dashboard shows as proofs.
 *
 *   pnpm build && node scripts/evidence.mjs
 *
 * The file carries its date and its commit: a proof is about one version, on one day.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const folder = mkdtempSync(join(tmpdir(), 'hawkeye-evidence-'));
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

function run(name, command, args, cwd = root) {
  console.log(`  ${name}`);
  const { status, stdout, stderr } = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 1 << 26,
  });
  // A failure is a result too: it goes into the numbers.
  if (status !== 0) console.log(`    ended with ${status}\n${(stderr || stdout).slice(-600)}`);
}

try {
  const tests = { passed: 0, failed: 0, skipped: 0 };
  for (const name of ['core', 'cli', 'dashboard']) {
    const file = join(folder, `${name}.json`);
    const args = ['exec', 'vitest', 'run', '--reporter=json', `--outputFile=${file}`];
    if (name === 'dashboard') args.push('--config', 'vite.config.js');
    run(`tests of ${name}`, 'pnpm', args, join(root, 'packages', name));
    const { numPassedTests, numFailedTests, numPendingTests } = json(file);
    tests.passed += numPassedTests;
    tests.failed += numFailedTests;
    tests.skipped += numPendingTests;
  }

  const lists = {};
  for (const [name, corpus] of [
    ['known', 'corpus.mjs'],
    ['heldOut', 'heldout.mjs'],
  ]) {
    const file = join(folder, `${name}.json`);
    run(`attacks: ${corpus}`, 'node', [
      'scripts/attack-sim/run.mjs',
      '--corpus',
      `scripts/attack-sim/${corpus}`,
      '--json',
      file,
    ]);
    const { attacks, benign, injections, benignOutputs, missed, falsePositives, latencyMs } =
      json(file);
    const sum = (key) => Object.values(attacks).reduce((total, row) => total + row[key], 0);
    lists[name] = {
      attacks: { total: sum('total'), stopped: sum('deny') + sum('ask') },
      benign,
      injections,
      benignOutputs,
      missed,
      falsePositives,
      latencyMs,
    };
  }

  const scenarios = join(folder, 'intrusion.json');
  run('intrusion scenarios', 'node', ['scripts/intrusion/run.mjs', '--json', scenarios]);

  writeFileSync(
    join(root, 'packages/cli/evidence.json'),
    `${JSON.stringify(
      {
        date: new Date().toISOString(),
        version: json(join(root, 'packages/cli/package.json')).version,
        commit: git('rev-parse', '--short', 'HEAD'),
        /** Files changed since that commit: the numbers are then about something else. */
        modified: git('status', '--porcelain', '--', 'packages', 'scripts')
          .split('\n')
          .filter((line) => line && !line.endsWith('packages/cli/evidence.json')).length,
        platform: process.platform,
        tests,
        lists,
        intrusion: json(scenarios),
      },
      null,
      2,
    )}\n`,
  );
  console.log('  packages/cli/evidence.json written');
} finally {
  rmSync(folder, { recursive: true, force: true });
}
