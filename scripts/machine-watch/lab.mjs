/**
 * The real watch, in front of a harmless copy of an attack, or of this machine as it is.
 *
 * Nothing here attacks anything, and nothing leaves: the watch is told to treat 127.0.0.1 as another
 * machine.
 * It needs a build. It changes no setting, and uses its own temporary folder.
 *
 *   node scripts/machine-watch/lab.mjs            a shell held from outside
 *   node scripts/machine-watch/lab.mjs --quiet 10 this machine as it is, for 10 minutes: false alarms
 */

import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer, connect } from 'node:net';
import { join } from 'node:path';
import { GuardStore } from '../../packages/core/dist/protection/index.js';
import { incidents, raise } from '../../packages/cli/dist/watch/machine/incidents.js';
import { Watcher } from '../../packages/cli/dist/watch/machine/index.js';

if (process.platform !== 'darwin' && process.platform !== 'linux')
  throw new Error('macOS and Linux only');

const root = realpathSync(mkdtempSync('/tmp/hawkeye-watch-'));
const store = new GuardStore(join(root, 'state'));
const children = [];
const start = (file, args, options = {}) => {
  const child = spawn(file, args, { stdio: 'ignore', ...options });
  children.push(child);
  return child;
};
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const line = (text) => console.log(text);

/**
 * A shell that holds a connection somebody else opened: what a remote control leaves behind. This one
 * only sleeps. The other rules are proved on written readings, in `machine.test.ts`.
 */
async function remoteShell() {
  const server = createServer(() => {});
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const watcher = new Watcher({ isLocal: (host) => host === '*' || host === '::1' });
  const nothing = { ports: null, startup: null };
  // The first reading also checks every program: it is not a measure of the delay.
  await watcher.look(nothing);
  const socket = connect(server.address().port, '127.0.0.1');
  await new Promise((done) => socket.once('connect', done));
  const child = start('/bin/sh', ['-c', 'sleep 20; true'], {
    stdio: ['ignore', 'ignore', 'ignore', socket],
  });
  const began = Date.now();
  let found;
  while (!found && Date.now() - began < 15_000) {
    const { signals } = await watcher.look(nothing);
    found = signals.find((s) => s.rule === 'shell-network' && s.process.pid === child.pid);
    if (!found) await wait(250);
  }
  line(found ? `Found in ${Date.now() - began} ms: ${found.title}` : 'MISSED');
  if (!found) process.exitCode = 1;
  child.kill('SIGKILL');
  socket.destroy();
  server.close();
}

/** The machine as it is. Everything reported here is a false alarm, or something to really look at. */
async function quiet(minutes) {
  const watcher = new Watcher();
  let seen = { ports: null, startup: null };
  const times = [];
  const end = Date.now() + minutes * 60_000;
  const cpu = process.resourceUsage();
  while (Date.now() < end) {
    const began = Date.now();
    const result = await watcher.look(seen);
    seen = result.seen;
    raise(store, result.signals);
    times.push(Date.now() - began);
    await wait(Math.max(0, 10_000 - (Date.now() - began)));
  }
  const used = process.resourceUsage();
  times.sort((a, b) => a - b);
  const list = incidents(store);
  line(`${times.length} readings in ${minutes} minutes`);
  line(`one reading: p50 ${times[Math.floor(times.length / 2)]} ms, longest ${times.at(-1)} ms`);
  line(
    `processor used by the watch itself: ${Math.round((used.userCPUTime + used.systemCPUTime - cpu.userCPUTime - cpu.systemCPUTime) / 1000)} ms in all, without the tools of the system it calls`,
  );
  for (const severity of ['critical', 'high', 'medium', 'low'])
    line(`${severity}: ${list.filter((i) => i.severity === severity).length}`);
  for (const i of list)
    line(`  ${i.severity} ${i.rule}: ${i.title.replaceAll(process.env.HOME, '~')}`);
}

try {
  const at = process.argv.indexOf('--quiet');
  if (at < 0) await remoteShell();
  else await quiet(Number(process.argv[at + 1]) || 10);
  // A connection that a killed program left would keep this one open.
  setTimeout(() => process.exit(), 500).unref();
} finally {
  for (const child of children) child.kill('SIGKILL');
  store.close();
  rmSync(root, { recursive: true, force: true });
}
