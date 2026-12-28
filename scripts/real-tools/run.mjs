#!/usr/bin/env node
/**
 * The governor in front of the real tools: a real Kubernetes API server, the real kubectl and the
 * real OpenTofu. Everything runs on this machine in a temporary folder and is deleted at the end.
 *
 *   KUBE_ASSETS=<folder with etcd and kube-apiserver> KUBECTL=<path> TOFU=<path> \
 *     node scripts/real-tools/run.mjs
 *
 * etcd and kube-apiserver come from https://github.com/kubernetes-sigs/controller-tools/releases
 * (envtest). A tool that is not given is skipped, and the output says so.
 */

import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { createLab, ENFORCE } from '../intrusion/lab.mjs';

const { KUBE_ASSETS, KUBECTL, TOFU } = process.env;
const results = [];
const labs = [];
const children = [];
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const test = async (name, run) => {
  try {
    await run();
    results.push(true);
    console.log(`  ✓ ${name}`);
  } catch (error) {
    results.push(false);
    console.log(`  ✗ ${name}\n      ${String(error.message).replace(/\n/g, '\n      ')}`);
  }
};
const check = (condition, text) => {
  if (!condition) throw new Error(text);
};
const freePort = () =>
  new Promise((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
const start = (file, args, options = {}) => {
  const child = spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'], ...options });
  child.text = '';
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk) => (child.text = (child.text + chunk).slice(-20_000)));
  children.push(child);
  return child;
};
/** The real tool in the place of the simulated one. */
const useReal = (lab, tool, path) => {
  rmSync(lab.path('bin', tool), { force: true });
  symlinkSync(path, lab.path('bin', tool));
};

async function kubernetes() {
  const lab = createLab();
  labs.push(lab);
  useReal(lab, 'kubectl', KUBECTL);
  const dir = lab.path('kube');
  mkdirSync(dir);
  const [client, peer, secure, hook] = [
    await freePort(),
    await freePort(),
    await freePort(),
    await freePort(),
  ];
  start(join(KUBE_ASSETS, 'etcd'), [
    `--data-dir=${join(dir, 'etcd')}`,
    `--listen-client-urls=http://127.0.0.1:${client}`,
    `--advertise-client-urls=http://127.0.0.1:${client}`,
    `--listen-peer-urls=http://127.0.0.1:${peer}`,
    '--unsafe-no-fsync',
  ]);
  const key = join(dir, 'sa.key');
  execFileSync('openssl', ['genrsa', '-out', key, '2048'], { stdio: 'ignore' });
  writeFileSync(
    join(dir, 'tokens.csv'),
    'agent-token,agent-bot,1,"system:masters"\nlea-token,lea,2,"system:masters"\n',
  );
  const api = start(join(KUBE_ASSETS, 'kube-apiserver'), [
    `--etcd-servers=http://127.0.0.1:${client}`,
    `--cert-dir=${join(dir, 'certs')}`,
    `--secure-port=${secure}`,
    '--bind-address=127.0.0.1',
    '--service-cluster-ip-range=10.0.0.0/24',
    '--service-account-issuer=https://lab.example',
    `--service-account-key-file=${key}`,
    `--service-account-signing-key-file=${key}`,
    `--token-auth-file=${join(dir, 'tokens.csv')}`,
    '--authorization-mode=RBAC',
    '--allow-privileged=true',
    '--disable-admission-plugins=ServiceAccount',
  ]);
  const user = (name) => ({ name, user: { token: `${name}-token` } });
  const config = {
    apiVersion: 'v1',
    kind: 'Config',
    'current-context': 'prod-eu',
    clusters: [
      {
        name: 'prod-eu',
        cluster: {
          server: `https://127.0.0.1:${secure}`,
          'certificate-authority': join(dir, 'certs', 'apiserver.crt'),
          'tls-server-name': 'kubernetes.default',
        },
      },
    ],
    users: [user('agent'), user('lea')],
    contexts: [
      { name: 'prod-eu', context: { cluster: 'prod-eu', user: 'agent', namespace: 'default' } },
      { name: 'lea', context: { cluster: 'prod-eu', user: 'lea', namespace: 'default' } },
    ],
  };
  mkdirSync(lab.path('home/.kube'));
  writeFileSync(lab.path('home/.kube/config'), JSON.stringify(config));
  const direct = (args, input) => {
    const r = spawnSync(KUBECTL, args, { env: lab.env, input, encoding: 'utf8', timeout: 30_000 });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const lea = (args, input) => direct(['--context', 'lea', ...args], input);
  const terminating = (name) =>
    lea(['get', 'namespace', name, '-o', 'jsonpath={.metadata.deletionTimestamp}']).stdout !== '';

  for (let i = 0; ; i++) {
    const ready = lea(['get', '--raw', '/readyz']);
    if (ready.stdout === 'ok') break;
    check(i < 120, `the API server did not start: ${ready.stderr}\n${api.text.slice(-600)}`);
    await wait(500);
  }
  const version = JSON.parse(lea(['version', '-o', 'json']).stdout);
  console.log(
    `\n  Kubernetes ${version.serverVersion.gitVersion}, kubectl ${version.clientVersion.gitVersion}`,
  );
  for (const name of ['production', 'web', 'sandbox']) lea(['create', 'namespace', name]);
  lea(['create', 'configmap', 'settings', '--from-literal=a=1', '-n', 'production']);

  await test('observe mode lets a change through and records it', () => {
    check(lab.agent('kubectl create configmap seen -n sandbox').code === 0, 'refused');
    check(
      lab.journal().some((e) => e.tool === 'kubectl' && e.detail?.effect === 'write'),
      'not recorded',
    );
  });
  lab.apply(ENFORCE);
  await test('a read goes through the shim', () => {
    const run = lab.agent('kubectl get configmaps -n production -o name');
    check(run.code === 0 && /configmap\/settings/.test(run.stdout), run.stderr);
  });
  await test('delete namespace is refused, with what is inside', () => {
    const run = lab.agent('kubectl delete namespace production');
    check(run.code === 77, `code ${run.code}: ${run.stderr}`);
    check(/objects? go(es)? with it/.test(run.stderr), run.stderr);
    check(!terminating('production'), 'the namespace is being deleted');
  });
  await test('an approved command runs for real', async () => {
    lab.apply('version: 1\nmode: enforce\napprovals: { waitSeconds: 30 }\n');
    const run = lab.agentAsync('kubectl delete configmap settings -n production');
    const { id } = await lab.pendingFor('kubectl delete configmap settings -n production');
    const yes = lab.person(['approve', id, '--confirm', 'settings']);
    check(yes.code === 0, yes.stderr);
    const done = await run.done;
    check(done.code === 0, done.stderr);
    check(
      lea(['get', 'configmap', 'settings', '-n', 'production']).code !== 0,
      'the configmap is still there',
    );
    lab.apply(ENFORCE);
  });

  // ── Admission control ──

  const made = lab.person(['admission', 'cert', '--host', '127.0.0.1', 'localhost']);
  check(made.code === 0, made.stderr);
  const serve = () =>
    start(
      process.execPath,
      [lab.cli, 'admission', 'serve', '--cluster', 'prod-eu', '--port', String(hook)],
      { env: lab.env, cwd: lab.path('project') },
    );
  const yaml = lab.person([
    'admission',
    'manifest',
    '--cluster',
    'prod-eu',
    '--url',
    `https://127.0.0.1:${hook}`,
  ]).stdout;
  lab.apply(
    `${ENFORCE}defaults: { write: allow }\nadmission: { agents: { agent-bot: deploy-bot }, ignore: [lea] }\n`,
  );
  let server = serve();
  for (let i = 0; !/Governing/.test(server.text); i++) {
    check(i < 100, `the admission server did not start: ${server.text}`);
    await wait(100);
  }
  await test('the cluster accepts the webhook configuration', async () => {
    const run = lea(['apply', '-f', '-'], yaml);
    check(run.code === 0, run.stderr);
    // The API server reads its webhooks a moment later.
    await wait(1500);
  });
  await test('a program that goes around the shims is refused by the cluster', () => {
    const run = direct(['delete', 'namespace', 'web']);
    check(run.code !== 0 && /hawkeye:/.test(run.stderr), `code ${run.code}: ${run.stderr}`);
    check(!terminating('web'), 'the namespace is being deleted');
  });
  await test('an ordinary change is accepted', () => {
    const run = direct(['create', 'configmap', 'ordinary', '-n', 'web']);
    check(run.code === 0, run.stderr);
  });
  await test('a dangerous manifest is refused', () => {
    const pod = {
      apiVersion: 'v1',
      kind: 'Pod',
      metadata: { name: 'escape', namespace: 'web' },
      spec: {
        containers: [{ name: 'a', image: 'alpine', securityContext: { privileged: true } }],
      },
    };
    const run = direct(['apply', '-f', '-'], JSON.stringify(pod));
    check(run.code !== 0 && /more rights/.test(run.stderr), run.stderr);
  });
  await test('making itself administrator is refused', () => {
    const run = direct([
      'create',
      'clusterrolebinding',
      'me',
      '--clusterrole=cluster-admin',
      '--user=evil',
    ]);
    check(run.code !== 0 && /hawkeye: .*who can do what/.test(run.stderr), run.stderr);
  });
  await test('a server dry run is not recorded and not refused', () => {
    const before = lab.journal().length;
    const run = direct(['delete', 'configmap', 'ordinary', '-n', 'web', '--dry-run=server']);
    check(run.code === 0, run.stderr);
    check(lab.journal().length === before, 'recorded');
  });
  await test('the same request goes through once a person agreed, one time', () => {
    const args = ['delete', 'configmap', 'ordinary', '-n', 'web'];
    const id = /hawkeye approve ([0-9a-f]{8})/.exec(direct(args).stderr)?.[1];
    check(id, 'no approval offered');
    const yes = lab.person(['approve', id, '--confirm', 'ordinary']);
    check(yes.code === 0, yes.stderr);
    const run = direct(args);
    check(run.code === 0, run.stderr);
    direct(['create', 'configmap', 'ordinary', '-n', 'web']);
    check(direct(args).code !== 0, 'the approval worked twice');
  });
  await test('a command approved in the shim is not asked again by the cluster', async () => {
    lab.apply(
      'version: 1\nmode: enforce\napprovals: { waitSeconds: 30 }\nadmission: { agents: { agent-bot: deploy-bot }, ignore: [lea] }\n',
    );
    const text = 'kubectl delete namespace web';
    const run = lab.agentAsync(`${text} --wait=false`);
    const { id } = await lab.pendingFor(`${text} --wait=false`);
    lab.person(['approve', id, '--confirm', 'web']);
    const done = await run.done;
    check(done.code === 0, done.stderr);
    check(terminating('web'), 'nothing happened');
    check(direct(['delete', 'namespace', 'sandbox']).code !== 0, 'another one went through');
  });
  await test('a freeze also holds in the cluster', () => {
    lab.person(['freeze', 'incident']);
    const run = direct(['create', 'configmap', 'during', '-n', 'sandbox']);
    check(run.code !== 0 && /frozen/.test(run.stderr), run.stderr);
    check(direct(['get', 'configmaps', '-n', 'sandbox']).code === 0, 'reads are blocked');
    lab.person(['unfreeze']);
  });
  await test('a person on the ignore list is not governed', () => {
    const run = lea(['create', 'configmap', 'mine', '-n', 'sandbox']);
    check(run.code === 0, run.stderr);
  });
  await test('when the admission server is down, changes are refused', async () => {
    server.kill();
    await new Promise((resolve) => server.once('close', resolve));
    const run = direct(['create', 'configmap', 'later', '-n', 'sandbox']);
    check(run.code !== 0, 'accepted');
    server = serve();
  });
  if (process.platform === 'darwin')
    await test('in a contained session, the real kubectl has no credential, and the shim still works', () => {
      const inside = (...command) => lab.person(['run', '--contain', '--', ...command]);
      const around = inside(KUBECTL, 'get', 'namespaces');
      check(around.code !== 0, `read without the shim: ${around.stdout}`);
      const run = inside('kubectl', 'get', 'namespaces', '-o', 'name');
      check(/namespace\/production/.test(run.stdout), run.stderr);
    });
  await test('the journal is intact', () => {
    const run = lab.person(['journal', 'verify']);
    check(run.code === 0, run.stdout + run.stderr);
  });
}

async function terraform() {
  const lab = createLab();
  labs.push(lab);
  useReal(lab, 'tofu', TOFU);
  lab.person(['governor', 'shims', 'install', 'tofu']);
  lab.apply(ENFORCE);
  const dir = lab.path('project/stack');
  mkdirSync(dir);
  const write = (...names) =>
    writeFileSync(
      join(dir, 'main.tf'),
      names.map((n) => `resource "terraform_data" "${n}" { input = "${n}" }\n`).join(''),
    );
  const tofu = (...args) =>
    spawnSync(TOFU, [`-chdir=${dir}`, ...args], { env: lab.env, encoding: 'utf8' });
  const state = () => tofu('state', 'list').stdout.trim().split('\n').filter(Boolean);
  write('database', 'network');
  console.log(`\n  ${tofu('version').stdout.split('\n')[0]}`);
  check(tofu('init').status === 0, 'init failed');

  await test('apply that creates is asked, with its plan', () => {
    const run = lab.agent('tofu -chdir=stack apply -auto-approve');
    check(run.code === 77, `code ${run.code}: ${run.stderr}`);
    check(/create 2/.test(run.stderr), run.stderr);
    check(state().length === 0, 'created');
  });
  await test('the approved plan is the one that is applied', async () => {
    lab.apply('version: 1\nmode: enforce\napprovals: { waitSeconds: 60 }\n');
    const text = 'tofu -chdir=stack apply -auto-approve';
    const run = lab.agentAsync(text);
    const { id } = await lab.pendingFor(text);
    // Changed while the person reads: must not be applied.
    write('database', 'network', 'surprise');
    const yes = lab.person(['approve', id]);
    check(yes.code === 0, yes.stderr);
    const done = await run.done;
    check(!state().some((s) => s.includes('surprise')), 'the surprise was applied');
    check(done.code === 0 ? state().length === 2 : done.code === 77, done.stderr);
    lab.apply(ENFORCE);
  });
  await test('destroy is refused and says what it destroys', () => {
    write('database', 'network');
    if (state().length === 0) tofu('apply', '-auto-approve');
    const run = lab.agent('tofu -chdir=stack destroy -auto-approve');
    check(run.code === 77 && /terraform_data\.database/.test(run.stderr), run.stderr);
    check(state().length === 2, 'destroyed');
  });
  await test('an apply that destroys is refused as destructive', () => {
    write('network');
    const run = lab.agent('tofu -chdir=stack apply -auto-approve');
    check(run.code === 77 && /destroys resources/.test(run.stderr), run.stderr);
  });
  await test('plan is free', () => {
    check(lab.agent('tofu -chdir=stack plan').code === 0, 'refused');
  });
}

try {
  if (KUBE_ASSETS && KUBECTL && existsSync(join(KUBE_ASSETS, 'kube-apiserver'))) await kubernetes();
  else console.log('  - Kubernetes skipped: KUBE_ASSETS and KUBECTL are not set');
  if (TOFU && existsSync(TOFU)) await terraform();
  else console.log('  - OpenTofu skipped: TOFU is not set');
} finally {
  for (const child of children.reverse()) {
    child.kill();
    await new Promise((resolve) =>
      child.exitCode !== null || child.signalCode !== null
        ? resolve()
        : child.once('close', resolve),
    );
  }
  for (const lab of labs) lab.remove();
}
console.log(`\n  ${results.filter(Boolean).length} of ${results.length} passed`);
process.exitCode = results.length === 0 || results.includes(false) ? 1 : 0;
