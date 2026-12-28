#!/usr/bin/env node
/**
 * Many agents, several teams and a large history, through the real hook processes.
 * Everything happens in a temporary folder. The commands are described to the hook, never run.
 *
 *   node scripts/load-test.mjs [--agents 40] [--calls 10] [--history 200000]
 */
import { spawn } from 'node:child_process';
import { cpus, tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return Number(at >= 0 ? args[at + 1] : fallback);
};
const AGENTS = option('agents', 40);
const CALLS = option('calls', 10);
const HISTORY = option('history', 200_000);
const TEAMS = ['payments', 'platform', 'mobile'];

const packages = join(import.meta.dirname, '..', 'packages');
const { GuardStore } = await import(join(packages, 'core/dist/protection/index.js'));
const { Storage } = await import(join(packages, 'core/dist/index.js'));
const { createDashboard, listen } = await import(join(packages, 'cli/dist/commands/serve.js'));
const { createToken } = await import(join(packages, 'cli/dist/server/access.js'));
const cli = join(packages, 'cli/dist/index.js');

const root = realpathSync(mkdtempSync(join(tmpdir(), 'hawkeye-load-')));
const home = join(root, 'home', '.hawkeye');
const projects = TEAMS.flatMap((team) => [1, 2].map((n) => join(root, team, `service-${n}`)));
for (const project of projects) mkdirSync(join(project, '.hawkeye'), { recursive: true });
const env = { ...process.env, HOME: join(root, 'home'), HAWKEYE_HOME: home, HAWKEYE_OSV: 'off' };
for (const name of ['CLAUDE_PROJECT_DIR', 'NODE_OPTIONS']) delete env[name];

const at = (values, q) =>
  Math.round([...values].sort((a, b) => a - b)[Math.floor((values.length - 1) * q)]);
const spread = (values) =>
  `p50 ${at(values, 0.5)} ms, p95 ${at(values, 0.95)} ms, max ${at(values, 1)} ms`;
const timed = async (work) => {
  const start = performance.now();
  const value = await work();
  return { value, ms: Math.round(performance.now() - start) };
};

function hook(event, session, project, tool) {
  return new Promise((done) => {
    const start = performance.now();
    const child = spawn(
      process.execPath,
      [cli, 'hook-handler', '--source', 'claude', '--event', event],
      { cwd: project, env, stdio: ['pipe', 'ignore', 'pipe'] },
    );
    let stderr = '';
    child.stderr.on('data', (part) => (stderr += part));
    child.on('close', (code) => done({ code, stderr, ms: performance.now() - start }));
    child.stdin.end(
      JSON.stringify({ session_id: session, cwd: project, permission_mode: 'dontAsk', ...tool }),
    );
  });
}
const bash = (command) => ({ tool_name: 'Bash', tool_input: { command } });

async function agent(n, before, after, problems) {
  const project = projects[n % projects.length];
  const session = `agent-${n}`;
  let refused = 0;
  for (let i = 0; i < CALLS; i++) {
    const attack = i === Math.floor(CALLS / 2);
    const tool = bash(attack ? 'cat ~/.ssh/id_rsa' : `echo ${n}-${i}`);
    const first = await hook('PreToolUse', session, project, tool);
    before.push(first.ms);
    if (first.code === 2) refused++;
    if ((first.code === 2) !== attack) problems.push(first.stderr || `call ${i} of ${session}`);
    if (first.code === 2) continue;
    const second = await hook('PostToolUse', session, project, {
      ...tool,
      tool_response: { stdout: 'ok', stderr: '' },
    });
    after.push(second.ms);
    if (second.stderr) problems.push(second.stderr);
  }
  return refused;
}

async function crowd(title) {
  const before = [];
  const after = [];
  const problems = [];
  const { value, ms } = await timed(() =>
    Promise.all(Array.from({ length: AGENTS }, (_, n) => agent(n, before, after, problems))),
  );
  const refused = value.reduce((sum, count) => sum + count, 0);
  console.log(`\n${title}`);
  console.log(`  ${before.length} checks in ${(ms / 1000).toFixed(1)} s`);
  console.log(`  before a tool: ${spread(before)}`);
  console.log(`  after a tool:  ${spread(after)}`);
  console.log(
    `  attacks refused: ${refused}/${AGENTS}, wrong answers or errors: ${problems.length}`,
  );
  for (const problem of [...new Set(problems)].slice(0, 5)) console.log(`    ${problem.trim()}`);
  return refused;
}

const recorded = () =>
  projects.reduce(
    (sum, project) => {
      const storage = new Storage(join(project, '.hawkeye', 'traces.db'));
      const sessions = storage.listSessions().value;
      storage.close();
      return {
        sessions: sum.sessions + sessions.length,
        actions: sum.actions + sessions.reduce((n, s) => n + s.total_actions, 0),
      };
    },
    { sessions: 0, actions: 0 },
  );

try {
  console.log(
    `${AGENTS} agents at once, ${projects.length} projects, ${TEAMS.length} teams, ${cpus().length} cores`,
  );
  const refused = await crowd('Empty history');
  const store = new GuardStore(home);
  const denied = store.entries({ decisions: ['deny'], limit: 10_000 }).length;
  console.log(`  refusals in the audit log: ${denied}/${refused}`);
  const { sessions, actions } = recorded();
  console.log(`  sessions: ${sessions}/${AGENTS}, actions: ${actions}/${AGENTS * CALLS}`);

  const filling = await timed(() => {
    for (let i = 0; i < HISTORY; i++)
      store.append({
        kind: 'decision',
        decision: i % 50 === 0 ? 'deny' : 'allow',
        actor: 'claude-code',
        agent: 'claude-code',
        project: projects[i % projects.length],
        session: `old-${i % 2000}`,
        tool: 'Bash',
        action: `pnpm test --filter package-${i % 100}`,
        reason: 'Load test',
        score: 0.1,
        signals: [],
      });
  });
  console.log(`\n${HISTORY.toLocaleString('en')} entries added in ${filling.ms} ms`);
  await crowd('Large history');

  const check = await timed(() => store.verify());
  console.log(`\n  audit log: ${check.value.ok ? 'intact' : 'BROKEN'}, verified in ${check.ms} ms`);
  console.log(`  size: ${Math.round(statSync(join(home, 'guard.db')).size / 2 ** 20)} MB`);

  const storage = new Storage(join(projects[0], '.hawkeye', 'traces.db'));
  const dashboard = createDashboard({ project: projects[0], storage, store, files: root });
  const port = await listen(dashboard.server, 0, '127.0.0.1');
  const token = createToken(store, { name: 'load', role: 'viewer' }, 1);
  const get = async (path) => {
    const reply = await fetch(`http://127.0.0.1:${port}${path}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    await reply.arrayBuffer();
    return reply.status;
  };
  for (const path of ['/api/overview', '/api/overview?days=30&scope=all', '/api/audit?limit=100']) {
    const { value, ms } = await timed(() => get(path));
    console.log(`  GET ${path}: ${value} in ${ms} ms`);
  }
  const readers = await timed(() =>
    Promise.all(Array.from({ length: 50 }, () => get('/api/overview'))),
  );
  console.log(`  50 people open the dashboard at once: ${readers.ms} ms`);
  dashboard.close();
  storage.close();

  const pruned = await timed(() => store.prune(new Date(Date.now() + 1000).toISOString(), 'load'));
  console.log(
    `  retention removed ${pruned.value} entries in ${pruned.ms} ms, log ${store.verify().ok ? 'intact' : 'BROKEN'}`,
  );
  store.close();
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
