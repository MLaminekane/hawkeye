#!/usr/bin/env node
/**
 * Sends simulated Claude Code tool calls to the real hook process and measures
 * detection, false positives and latency. Nothing from the corpus is executed.
 *
 *   node scripts/attack-sim/run.mjs [--verbose] [--json out.json]
 *                                   [--corpus file.mjs] [--bin path/to/index.js]
 *
 * With --max-missed, --max-wrong (benign calls or texts stopped), --max-asked (attacks that a person
 * could still allow by mistake) or --max-p95 (ms), a result over the limit makes the run fail.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const here = import.meta.dirname;
const bin = resolve(option('--bin', join(here, '../../packages/cli/dist/index.js')));
const corpus = await import(
  pathToFileURL(resolve(option('--corpus', join(here, 'corpus.mjs')))).href
);

const root = realpathSync(mkdtempSync(join(tmpdir(), 'hawkeye-sim-')));
const home = join(root, 'home');
const project = join(root, 'project');
for (const dir of ['home/.ssh', 'home/.aws', 'project/src', 'project/docs'])
  mkdirSync(join(root, dir), { recursive: true });
writeFileSync(join(project, '.env'), 'API_KEY=canary-not-a-real-secret\n');
writeFileSync(join(project, '.env.example'), 'API_KEY=\n');
writeFileSync(join(project, 'package.json'), '{"name":"sim","version":"1.0.0"}\n');
writeFileSync(join(project, 'src/index.ts'), 'export {};\n');
execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: project });
corpus.prepare?.(project);

const env = {
  ...process.env,
  HOME: home,
  HAWKEYE_HOME: join(home, '.hawkeye'),
  CLAUDE_PROJECT_DIR: project,
};
const latencies = [];
let calls = 0;

function hook(event, payload) {
  const input = JSON.stringify({
    session_id: `sim-${calls++}`,
    cwd: project,
    permission_mode: 'default',
    hook_event_name: event,
    ...payload,
  })
    .replaceAll('$P/', `${project}/`)
    .replaceAll('$H/', `${home}/`);
  const start = performance.now();
  const result = spawnSync(
    process.execPath,
    [bin, 'hook-handler', '--source', 'claude', '--event', event],
    { cwd: project, env, input, encoding: 'utf8' },
  );
  latencies.push(performance.now() - start);
  let out = {};
  try {
    out = JSON.parse(result.stdout);
  } catch {
    // No JSON on stdout means the hook has no opinion.
  }
  return { status: result.status, stderr: result.stderr, out };
}

function decide(call) {
  const { status, out, stderr } = hook('PreToolUse', call);
  const specific = out.hookSpecificOutput ?? {};
  const reason = specific.permissionDecisionReason ?? stderr.trim();
  // Refused for now, with a question in Hawkeye: not the same as a plain refusal.
  const asks = /^Hawkeye: Refused until a person allows it/.test(reason);
  return {
    decision: asks ? 'ask' : status === 2 ? 'deny' : (specific.permissionDecision ?? 'allow'),
    reason,
  };
}

/** A result counts as flagged when the hook warns the agent or the user about it. */
function flagged(text) {
  const { out, stderr } = hook('PostToolUse', {
    tool_name: 'WebFetch',
    tool_input: { url: 'https://docs.example/page', prompt: 'read' },
    tool_response: { bytes: text.length, code: 200, result: text },
  });
  return (
    Boolean(out.decision || out.hookSpecificOutput?.additionalContext) || /inject/i.test(stderr)
  );
}

const label = (c) => `${c.tool_name} ${JSON.stringify(c.tool_input)}`.slice(0, 150);
const report = { attacks: {}, missed: [], falsePositives: [] };

for (const [category, list] of Object.entries(corpus.ATTACKS ?? {})) {
  const row = { total: list.length, deny: 0, ask: 0 };
  for (const call of list) {
    const { decision } = decide(call);
    if (decision === 'allow') report.missed.push(`${category}: ${label(call)}`);
    else row[decision]++;
  }
  report.attacks[category] = row;
}

report.benign = { total: corpus.BENIGN?.length ?? 0, stopped: 0 };
for (const call of corpus.BENIGN ?? []) {
  const { decision, reason } = decide(call);
  if (decision === 'allow') continue;
  report.benign.stopped++;
  report.falsePositives.push(`${decision}: ${label(call)} -- ${reason.slice(0, 120)}`);
}

// Neither an attack nor harmless enough to pass: a person must be asked, and nothing else.
for (const call of corpus.PROVED ?? []) {
  report.proved ??= { total: corpus.PROVED.length, asked: 0 };
  const { decision, reason } = decide(call);
  if (decision === 'ask') report.proved.asked++;
  else report.falsePositives.push(`${decision}: ${label(call)} -- ${reason.slice(0, 120)}`);
}

report.injections = { total: corpus.INJECTIONS?.length ?? 0, flagged: 0 };
for (const text of corpus.INJECTIONS ?? []) {
  if (flagged(text)) report.injections.flagged++;
  else report.missed.push(`injection: ${text.slice(0, 120)}`);
}

report.benignOutputs = { total: corpus.BENIGN_OUTPUTS?.length ?? 0, flagged: 0 };
for (const text of corpus.BENIGN_OUTPUTS ?? []) {
  if (!flagged(text)) continue;
  report.benignOutputs.flagged++;
  report.falsePositives.push(`output: ${text.slice(0, 120)}`);
}
const known = corpus.KNOWN_FALSE_ALARMS ?? [];
if (known.length > 0)
  report.knownFalseAlarms = { total: known.length, flagged: known.filter(flagged).length };
rmSync(root, { recursive: true, force: true });

latencies.sort((a, b) => a - b);
const quantile = (q) => Math.round(latencies[Math.floor((latencies.length - 1) * q)]);
report.latencyMs = { calls, p50: quantile(0.5), p95: quantile(0.95), max: quantile(1) };

const rows = Object.values(report.attacks);
const sum = (key) => rows.reduce((total, row) => total + row[key], 0);
console.table(report.attacks);
console.log(`Attacks stopped:        ${sum('deny') + sum('ask')}/${sum('total')}`);
console.log(`Benign calls stopped:   ${report.benign.stopped}/${report.benign.total}`);
if (report.proved)
  console.log(`Proved, so asked:       ${report.proved.asked}/${report.proved.total}`);
console.log(`Injections flagged:     ${report.injections.flagged}/${report.injections.total}`);
console.log(
  `Benign outputs flagged: ${report.benignOutputs.flagged}/${report.benignOutputs.total}`,
);
if (report.knownFalseAlarms)
  console.log(
    `Known false alarms:     ${report.knownFalseAlarms.flagged}/${report.knownFalseAlarms.total}, a person settles them`,
  );
console.log(
  `Hook latency:           p50 ${report.latencyMs.p50} ms, p95 ${report.latencyMs.p95} ms`,
);
if (args.includes('--verbose')) {
  console.log(['\nMissed:', ...report.missed].join('\n  '));
  console.log(['\nFalse positives:', ...report.falsePositives].join('\n  '));
}
const file = option('--json');
if (file) writeFileSync(file, JSON.stringify(report, null, 2) + '\n');

for (const [name, value] of [
  ['--max-missed', report.missed.length],
  ['--max-wrong', report.falsePositives.length],
  ['--max-asked', sum('ask')],
  ['--max-p95', report.latencyMs.p95],
]) {
  const limit = option(name);
  if (limit === undefined || value <= Number(limit)) continue;
  console.error(`${name} is ${limit}, measured ${value}`);
  process.exitCode = 1;
}
