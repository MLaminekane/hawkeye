/** Finds where a command would act: cluster, account, workspace, host. */

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Classification } from '@mklamine/hawkeye-core/governor';
import { capture } from './exec.js';

type Facts = Record<string, string>;

const json = (text: string): Record<string, unknown> => {
  try {
    const value = JSON.parse(text) as unknown;
    return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

/** Resources that belong to the whole cluster: the namespace option says nothing about them. */
const CLUSTER_WIDE =
  /^(namespace|node|persistentvolume|clusterrole|clusterrolebinding|customresourcedefinition|storageclass|priorityclass|validatingwebhookconfiguration|mutatingwebhookconfiguration)(\/|$)/;

function kubernetes(call: Classification, kubectl: string | null): Facts {
  const { hints } = call;
  const facts: Facts = {};
  const options = [
    ...(hints.kubeconfig ? ['--kubeconfig', hints.kubeconfig] : []),
    ...(hints.context ? ['--context', hints.context] : []),
    ...(hints.cluster ? ['--cluster', hints.cluster] : []),
  ];
  if (kubectl) {
    // The real tool reads its own settings: same files, same order, same result.
    const view = json(
      capture(kubectl, ['config', 'view', '--minify', '-o', 'json', ...options]).stdout,
    );
    const first = (name: string): Record<string, unknown> => {
      const items = view[name];
      return Array.isArray(items) ? ((items[0] ?? {}) as Record<string, unknown>) : {};
    };
    const context = (first('contexts').context ?? {}) as Record<string, unknown>;
    const cluster = (first('clusters').cluster ?? {}) as Record<string, unknown>;
    const add = (name: string, value: unknown): void => {
      if (typeof value === 'string' && value) facts[name] = value;
    };
    add('context', view['current-context'] || first('contexts').name);
    add('cluster', first('clusters').name);
    add('server', cluster.server);
    add('namespace', context.namespace);
  }
  if (hints.context) facts.context = hints.context;
  if (hints.cluster) facts.cluster = hints.cluster;
  if (hints.server) facts.server = hints.server;
  if (hints.namespace) facts.namespace = hints.namespace;
  if (hints.impersonates) facts.impersonates = hints.impersonates;
  const named = call.resources.filter((r) => r.startsWith('namespace/'));
  if (call.resources.length > 0 && call.resources.every((r) => CLUSTER_WIDE.test(r))) {
    // For a namespace, the place is the namespace itself.
    if (named.length === 1) facts.namespace = named[0]!.slice('namespace/'.length);
    else delete facts.namespace;
  }
  return facts;
}

function terraform(call: Classification): Facts {
  const directory = resolve(call.hints.directory ?? '.');
  const file = join(directory, process.env.TF_DATA_DIR || '.terraform', 'environment');
  const workspace =
    call.hints.workspace ??
    process.env.TF_WORKSPACE ??
    (existsSync(file) ? readFileSync(file, 'utf8').trim() : 'default');
  return { workspace, directory };
}

function aws(call: Classification, binary: string): Facts {
  const { env } = process;
  const profile = call.hints.profile ?? env.AWS_PROFILE ?? env.AWS_DEFAULT_PROFILE;
  const facts: Facts = {};
  if (profile) facts.profile = profile;
  const region = call.hints.region ?? env.AWS_REGION ?? env.AWS_DEFAULT_REGION;
  if (region) facts.region = region;
  if (call.hints.endpoint) facts.endpoint = call.hints.endpoint;
  const who = json(
    capture(
      binary,
      [
        'sts',
        'get-caller-identity',
        '--output',
        'json',
        ...(profile ? ['--profile', profile] : []),
      ],
      { timeout: 10_000 },
    ).stdout,
  );
  if (typeof who.Account === 'string') facts.account = who.Account;
  if (typeof who.Arn === 'string') facts.identity = who.Arn;
  return facts;
}

function gcloud(call: Classification, binary: string): Facts {
  const project =
    call.hints.project ??
    process.env.CLOUDSDK_CORE_PROJECT ??
    capture(binary, ['config', 'get-value', 'project'], { timeout: 10_000 }).stdout.trim();
  return {
    ...(project ? { project } : {}),
    ...(call.hints.account ? { identity: call.hints.account } : {}),
    ...(call.hints.impersonates ? { impersonates: call.hints.impersonates } : {}),
  };
}

function az(call: Classification, binary: string): Facts {
  const facts: Facts = {};
  if (call.hints.subscription) facts.subscription = call.hints.subscription;
  else {
    const account = json(
      capture(binary, ['account', 'show', '-o', 'json'], { timeout: 10_000 }).stdout,
    );
    if (typeof account.name === 'string') facts.subscription = account.name;
    if (typeof account.id === 'string') facts.account = account.id;
  }
  if (call.hints.group) facts.group = call.hints.group;
  return facts;
}

function database(call: Classification, tool: string): Facts {
  const { env } = process;
  let name: string | undefined =
    call.hints.database ?? (tool === 'psql' ? env.PGDATABASE : undefined);
  let host: string | undefined =
    call.hints.host ?? (tool === 'psql' ? (env.PGHOST ?? env.PGHOSTADDR) : env.MYSQL_HOST);
  // `psql "host=db.prod dbname=app"`
  const inline = /\bhost(?:addr)?\s*=\s*(\S+)/.exec(name ?? '');
  if (inline) {
    host = inline[1] ?? host;
    name = /\bdbname\s*=\s*(\S+)/.exec(name ?? '')?.[1];
  }
  if (!host || host.startsWith('/') || /^(127\.|::1$|localhost$)/.test(host)) host = 'localhost';
  const facts: Facts = { host };
  if (tool === 'psql' && env.PGSERVICE) facts.service = env.PGSERVICE;
  if (name) facts.database = name;
  return facts;
}

/** `find` gives the real program for a name, and is only used for `kubectl` next to `helm`. */
export function findPlace(
  call: Classification,
  binary: string,
  find: (tool: string) => string | null,
): Facts {
  switch (call.tool) {
    case 'kubectl':
      return kubernetes(call, binary);
    case 'helm':
      return kubernetes(call, find('kubectl'));
    case 'terraform':
    case 'tofu':
      return terraform(call);
    case 'aws':
      return aws(call, binary);
    case 'gcloud':
      return gcloud(call, binary);
    case 'az':
      return az(call, binary);
    case 'psql':
    case 'mysql':
      return database(call, call.tool);
    case 'docker': {
      const host = call.hints.host ?? process.env.DOCKER_HOST;
      const context = call.hints.context ?? process.env.DOCKER_CONTEXT;
      return host ? { host } : context ? { context } : { host: 'local' };
    }
    case 'git':
      return { remote: call.hints.remote ?? 'origin', branch: call.hints.branch ?? '(current)' };
    default:
      return {};
  }
}
