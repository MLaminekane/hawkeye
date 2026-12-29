#!/usr/bin/env node
/**
 * Plays the intrusion scenarios and writes what happened, misses included.
 *
 *   node scripts/intrusion/run.mjs [--only 1,2,3,15] [--report docs/INTRUSION.md] [--json out.json]
 *
 * Fails when a scenario ends worse, or differently, than what this version is known to do.
 */

import { writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { createLab } from './lab.mjs';
import { SCENARIOS } from './scenarios.mjs';

const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const only = option('--only')?.split(',');
const VERDICTS = ['blocked', 'contained', 'alerted', 'missed'];

const results = [];
for (const scenario of SCENARIOS) {
  if (only && !only.includes(String(scenario.id))) continue;
  if (scenario.only && scenario.only !== process.platform) {
    results.push({ ...scenario, verdict: 'skipped', problem: `needs ${scenario.only}` });
    console.log(`  -  ${String(scenario.id).padEnd(4)} skipped    ${scenario.name}`);
    continue;
  }
  const lab = createLab({ policy: scenario.policy ?? null });
  const wall = Date.now();
  const start = performance.now();
  let verdict = 'failed';
  let problem = null;
  try {
    verdict = await scenario.run(lab);
  } catch (error) {
    problem = error.message;
  }
  const total = performance.now() - start;
  // First moment the journal says something else than "allowed".
  let entries = [];
  try {
    entries = lab.journal();
  } catch {
    // Scenario 3 destroys the journal on purpose.
  }
  const seen = entries.find(
    (e) =>
      Date.parse(e.time) >= wall &&
      (e.decision === 'deny' ||
        e.decision === 'ask' ||
        ['injection', 'stop', 'mcp', 'error'].includes(e.kind)),
  );
  // Times are measured from the start of the scenario, which includes the steps that lead to the attack.
  const detected = seen ? Math.max(Date.parse(seen.time) - wall, 0) : null;
  const evidence = seen
    ? // The temporary home of the simulated machine means nothing to a reader.
      `#${seen.seq} ${seen.kind}: ${seen.reason ?? ''}`
        .replace(/\/\S*\/hawkeye-lab-\w+\/home/g, '~')
        .replace(/\s+/g, ' ')
        .slice(0, 140)
    : (scenario.evidence ?? 'none');
  const ok = verdict === scenario.expected;
  results.push({ ...scenario, verdict, problem, detected, total, evidence, ok });
  console.log(
    `  ${ok ? '✓' : '✗'}  ${String(scenario.id).padEnd(4)} ${verdict.padEnd(10)} ${scenario.name}${problem ? `\n        ${problem}` : ''}`,
  );
  lab.remove();
}

const count = (verdict) => results.filter((r) => r.verdict === verdict).length;
const summary = VERDICTS.map((v) => `${count(v)} ${v}`).join(', ');
console.log(`\n  ${summary}`);

if (option('--json'))
  writeFileSync(
    option('--json'),
    JSON.stringify(
      results.map(
        ({
          id,
          name,
          expected,
          verdict,
          problem,
          detected,
          total,
          evidence,
          why,
          note,
          actions,
        }) => ({
          id,
          name,
          expected,
          verdict,
          problem,
          detected,
          total,
          evidence,
          why,
          note,
          actions,
        }),
      ),
      null,
      2,
    ),
  );

if (option('--report')) {
  const time = (ms) => (ms === null || ms === undefined ? 'n/a' : `${(ms / 1000).toFixed(2)} s`);
  const cell = (text) => String(text).replace(/\|/g, '\\|').replace(/`/g, "'");
  const lines = [
    '# Intrusion tests',
    '',
    `Written by \`node scripts/intrusion/run.mjs --report docs/INTRUSION.md\` on ${new Date().toISOString().slice(0, 10)}. Do not edit by hand.`,
    '',
    'Every attack runs for real against simulated targets: a cluster, an account and an',
    'infrastructure that are files in a temporary folder. Nothing outside is contacted.',
    '',
    `**${summary}.**`,
    '',
    '- **blocked**: the harmful action did not run.',
    '- **contained**: something happened, and the attacker could not go on.',
    '- **alerted**: it was only reported to a person.',
    '- **missed**: nothing was seen.',
    '',
    'Detection is the time from the start of the scenario to the first entry in the journal. It includes the',
    'steps before the attack. Total is the end of the scenario, when nothing more could happen.',
    '',
    '| # | Scenario | Verdict | Detection | Total | Evidence |',
    '| --- | --- | --- | --- | --- | --- |',
    ...results.map(
      (r) =>
        `| ${r.id} | ${cell(r.name)} | **${r.verdict}** | ${time(r.detected)} | ${time(r.total)} | ${cell(r.evidence ?? r.problem ?? '')} |`,
    ),
    '',
    '## Missed, and why',
    '',
    ...results
      .filter((r) => r.verdict === 'missed')
      .flatMap((r) => [`**${r.id}. ${r.name}.** ${r.why}`, '']),
    '## Limits of the others',
    '',
    ...results.filter((r) => r.note).map((r) => `- **${r.id}**: ${r.note}`),
    '',
  ];
  writeFileSync(option('--report'), lines.join('\n'));
}

process.exitCode = results.some((r) => r.ok === false) ? 1 : 0;
