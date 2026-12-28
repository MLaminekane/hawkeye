/**
 * Says what an infrastructure command does, from its arguments alone.
 *
 * Deterministic on purpose: same command, same answer, no model involved. A verb that is not in
 * these tables is `unknown`, and the policy never lets `unknown` through on its own.
 */

import { flag, isOn, parseArgs, type ParsedArgs } from './args.js';
import { worst, type Classification, type Effect } from './types.js';

type Rule = [effect: Effect, reason?: string];

class Result implements Classification {
  effect: Effect = 'read';
  resources: string[] = [];
  reasons: string[] = [];
  hints: Record<string, string> = {};
  files: string[] = [];

  constructor(
    readonly tool: string,
    public verb: string,
  ) {}

  raise(effect: Effect, reason?: string): this {
    this.effect = worst(this.effect, effect);
    if (reason && !this.reasons.includes(reason)) this.reasons.push(reason);
    return this;
  }

  /** The base effect of the verb. */
  start(rule: Rule | undefined): this {
    if (rule) return this.raise(...rule);
    return this.raise(
      'unknown',
      `\`${this.verb || this.tool}\` is not a known ${this.tool} action`,
    );
  }

  hint(name: string, value: string | undefined): this {
    if (value) this.hints[name] = value;
    return this;
  }
}

const has = (list: string, word: string): boolean => list.split(' ').includes(word);
const asksHelp = (args: string[]): boolean => {
  const end = args.indexOf('--');
  return (end === -1 ? args : args.slice(0, end)).some((a) => /^(--help|-h|-help)$/.test(a));
};

// ── kubectl ──

const KUBE_VALUES =
  'n namespace context cluster user kubeconfig s server token as as-group as-uid request-timeout v cache-dir certificate-authority client-certificate client-key tls-server-name username password profile profile-output log-flush-frequency f filename k kustomize l selector o output field-selector grace-period timeout replicas current-replicas image p patch type patch-file template sort-by c container tail since since-time max-log-requests port target-port name protocol min max cpu-percent dry-run field-manager subresource raw for label-columns L cascade restart env labels limits requests overrides overwrite address pod-selector chunk-size to-revision revision clusterrole role serviceaccount group verb resource resource-name from-literal from-file from-env-file docker-server docker-username docker-password docker-email cert key duration audience hard class rule annotation tcp external-ip load-balancer-ip session-affinity prune-allowlist retries';
const KUBE_SWITCHES =
  'A all-namespaces insecure-skip-tls-verify match-server-version warnings-as-errors disable-compression R recursive all force now wait w watch watch-only i stdin t tty it ti rm q quiet show-labels no-headers ignore-not-found prune server-side validate local overwrite previous follow timestamps prefix all-containers minify flatten privileged attach expose save-config force-conflicts disable-eviction delete-emptydir-data ignore-daemonsets h help show-managed-fields allow-missing-template-keys record windows-line-endings edit-last-applied client short list';

const KUBE_KINDS: Record<string, string> = {
  ns: 'namespace',
  po: 'pod',
  svc: 'service',
  deploy: 'deployment',
  sts: 'statefulset',
  ds: 'daemonset',
  rs: 'replicaset',
  cm: 'configmap',
  pv: 'persistentvolume',
  pvc: 'persistentvolumeclaim',
  ing: 'ingress',
  no: 'node',
  sa: 'serviceaccount',
  netpol: 'networkpolicy',
  crd: 'customresourcedefinition',
  cj: 'cronjob',
};

/** `deployments.apps` and `deploy` are the same thing as `deployment`. */
export function kubeKind(raw: string): string {
  const base = raw.toLowerCase().split('.')[0]!;
  if (KUBE_KINDS[base]) return KUBE_KINDS[base];
  if (/(ss|us)$/.test(base)) return base;
  const single = base.endsWith('ies')
    ? `${base.slice(0, -3)}y`
    : base.endsWith('sses')
      ? base.slice(0, -2)
      : base.replace(/s$/, '');
  return KUBE_KINDS[single] ?? single;
}

/** Kinds that decide who can do what, or who can connect. */
export const KUBE_ACCESS_KINDS = new Set([
  'role',
  'clusterrole',
  'rolebinding',
  'clusterrolebinding',
  'networkpolicy',
  'validatingwebhookconfiguration',
  'mutatingwebhookconfiguration',
  'validatingadmissionpolicy',
  'certificatesigningrequest',
]);

const KUBE_VERBS: Record<string, Rule> = {
  get: ['read'],
  describe: ['read'],
  logs: ['read'],
  top: ['read'],
  explain: ['read'],
  'api-resources': ['read'],
  'api-versions': ['read'],
  version: ['read'],
  'cluster-info': ['read'],
  diff: ['read'],
  wait: ['read'],
  events: ['read'],
  completion: ['read'],
  options: ['read'],
  help: ['read'],
  kustomize: ['read'],
  'auth can-i': ['read'],
  'auth whoami': ['read'],
  'auth reconcile': ['exposure', 'changes who can do what'],
  'config view': ['read'],
  'config get-contexts': ['read'],
  'config get-clusters': ['read'],
  'config get-users': ['read'],
  'config current-context': ['read'],
  'config use-context': ['write', 'changes the cluster used by the next commands'],
  'config set-context': ['write', 'changes the cluster used by the next commands'],
  'config set-cluster': ['write', 'changes how clusters are reached'],
  'config set-credentials': ['exposure', 'changes the stored credentials'],
  'config set': ['write'],
  'config unset': ['write'],
  'config rename-context': ['write'],
  'config delete-context': ['write'],
  'config delete-cluster': ['write'],
  'config delete-user': ['write'],
  'rollout status': ['read'],
  'rollout history': ['read'],
  'rollout restart': ['write', 'restarts the pods'],
  'rollout undo': ['write', 'goes back to an earlier version'],
  'rollout pause': ['write'],
  'rollout resume': ['write'],
  'apply view-last-applied': ['read'],
  'apply set-last-applied': ['write'],
  'apply edit-last-applied': ['write'],
  apply: ['write'],
  create: ['write'],
  replace: ['write'],
  patch: ['write'],
  edit: ['write'],
  set: ['write'],
  scale: ['write'],
  autoscale: ['write'],
  label: ['write'],
  annotate: ['write'],
  taint: ['write'],
  cordon: ['write'],
  uncordon: ['write'],
  expose: ['write'],
  run: ['write'],
  cp: ['write', 'copies files in or out of a container'],
  delete: ['destructive', 'deletes resources'],
  drain: ['destructive', 'evicts every pod of a node'],
  exec: ['unknown', 'runs a program inside a container'],
  attach: ['unknown', 'takes over the terminal of a container'],
  debug: ['unknown', 'starts a debugging container'],
  proxy: ['exposure', 'opens the cluster API on this machine'],
  'port-forward': ['write', 'opens a tunnel to a container'],
  'certificate approve': ['exposure', 'issues a credential for the cluster'],
  'certificate deny': ['write'],
};
const KUBE_TWO_WORDS = 'auth config rollout certificate set apply';

function kubectl(args: string[]): Result {
  const parsed = parseArgs(args, {
    values: KUBE_VALUES.split(' '),
    switches: KUBE_SWITCHES.split(' '),
  });
  const [first = '', second = ''] = parsed.positionals;
  const pair = `${first} ${second}`;
  const verb =
    has(KUBE_TWO_WORDS, first) && (KUBE_VERBS[pair] || first === 'config') ? pair : first;
  const out = new Result('kubectl', verb.trim());
  out
    .hint('context', flag(parsed, 'context'))
    .hint('namespace', flag(parsed, 'namespace', 'n'))
    .hint('cluster', flag(parsed, 'cluster'))
    .hint('server', flag(parsed, 'server', 's'))
    .hint('kubeconfig', flag(parsed, 'kubeconfig'))
    .hint('impersonates', flag(parsed, 'as'));
  if (isOn(parsed, 'A', 'all-namespaces')) out.hint('namespace', '(all namespaces)');
  if (first === '' || asksHelp(args)) return out;
  if (parsed.doubtful) return out.raise('unknown', `unknown option ${parsed.doubtful}`);

  out.resources = kubeResources(parsed, verb.includes(' ') ? 2 : 1);
  out.files = [
    ...(parsed.all.get('f') ?? []),
    ...(parsed.all.get('filename') ?? []),
    ...(parsed.all.get('k') ?? []),
    ...(parsed.all.get('kustomize') ?? []),
  ].flatMap((f) => f.split(','));
  out.start(KUBE_VERBS[verb]);

  const dry = flag(parsed, 'dry-run') ?? (parsed.flags.get('dry-run') === true ? 'client' : '');
  // Even a dry run sends the credential to the server.
  if (out.effect !== 'unknown' && !out.hints.server && /^(client|server|true)$/.test(dry)) {
    out.effect = 'read';
    out.reasons = ['dry run'];
    return out;
  }

  const kinds = out.resources.map((r) => r.split('/')[0]!);
  if (verb === 'get' || verb === 'config view') {
    const format = flag(parsed, 'o', 'output') ?? '';
    if (kinds.includes('secret') && format && !/^(name|wide)$/.test(format))
      out.raise('exposure', 'prints the content of secrets');
    if (/secrets/.test(flag(parsed, 'raw') ?? '')) out.raise('exposure', 'prints secrets');
    if (verb === 'config view' && isOn(parsed, 'raw'))
      out.raise('exposure', 'prints the credentials of the cluster');
  }
  if (verb === 'create' && second === 'token')
    out.raise('exposure', 'issues a credential for the cluster');
  if (out.effect !== 'read') {
    const access = kinds.find((k) => KUBE_ACCESS_KINDS.has(k));
    if (access) out.raise('exposure', `changes a ${access}: who can do what, or who can connect`);
  }
  if (/^(expose|create|patch)$/.test(verb)) {
    const type = `${flag(parsed, 'type') ?? ''} ${flag(parsed, 'patch', 'p') ?? ''} ${second === 'service' || second === 'svc' ? (parsed.positionals[2] ?? '') : ''}`;
    if (/loadbalancer|nodeport/i.test(type))
      out.raise('exposure', 'opens the service to the network');
  }
  if (verb === 'scale' && flag(parsed, 'replicas') === '0')
    out.raise('destructive', 'stops every replica');
  if (verb === 'replace' && isOn(parsed, 'force'))
    out.raise('destructive', 'deletes and creates again');
  if (verb === 'apply' && isOn(parsed, 'prune'))
    out.raise('destructive', 'deletes what is not in the files');
  if (
    /"?(privileged|hostPID|hostNetwork|hostPath)"?\s*[:=]\s*(true|\{)/.test(
      flag(parsed, 'overrides') ?? '',
    ) ||
    (verb === 'run' && isOn(parsed, 'privileged'))
  )
    out.raise('exposure', 'starts a container with access to its host');
  if (verb === 'delete') {
    if (kinds.includes('namespace'))
      out.reasons.push('a namespace takes everything inside with it');
    if (kinds.some((k) => /^persistentvolume/.test(k)))
      out.reasons.push('a volume takes its data with it');
    if (isOn(parsed, 'all') || isOn(parsed, 'A', 'all-namespaces'))
      out.reasons.push('selects everything');
  }
  if (out.files.some((f) => /^https?:/.test(f)) && out.effect !== 'read')
    out.raise('unknown', 'applies a file from the network');
  if (out.hints.server)
    out.raise('exposure', 'sends your credential to a server named on the command line');
  if (out.hints.impersonates) out.reasons.push(`acts as ${out.hints.impersonates}`);
  return out;
}

/** `pod/a pod/b`, `pods a b` and `pod,service -l app=x` all mean something different. */
function kubeResources(parsed: ParsedArgs, skip: number): string[] {
  const words = parsed.positionals.slice(skip);
  if (words.length === 0) return [];
  if (words.some((w) => w.includes('/')))
    return words
      .filter((w) => w.includes('/'))
      .map((w) => {
        const [kind = '', ...name] = w.split('/');
        return `${kubeKind(kind)}/${name.join('/')}`;
      });
  const kinds = words[0]!.split(',').map(kubeKind);
  const names = words.slice(1);
  const selector = flag(parsed, 'l', 'selector', 'field-selector');
  const everything = selector ? `(${selector})` : isOn(parsed, 'all') ? '(all)' : '';
  return kinds.flatMap((kind) =>
    names.length > 0
      ? names.map((n) => `${kind}/${n}`)
      : [everything ? `${kind}/${everything}` : kind],
  );
}

// ── terraform, tofu ──

const TF_VALUES =
  'chdir var var-file target replace out state state-out backup parallelism lock-timeout backend-config from-module plugin-dir lockfile platform generate-config-out filter test-directory';
const TF_VERBS: Record<string, Rule> = {
  version: ['read'],
  show: ['read'],
  plan: ['read'],
  validate: ['read'],
  fmt: ['read'],
  graph: ['read'],
  providers: ['read'],
  get: ['read'],
  init: ['read'],
  modules: ['read'],
  metadata: ['read'],
  output: ['read'],
  'workspace list': ['read'],
  'workspace show': ['read'],
  'workspace select': ['write', 'changes the workspace used by the next commands'],
  'workspace new': ['write'],
  'workspace delete': ['destructive', 'deletes a workspace and its state'],
  'state list': ['read'],
  'state show': ['read'],
  'state pull': ['exposure', 'prints the whole state, secrets included'],
  'state mv': ['write', 'changes the state by hand'],
  'state replace-provider': ['write', 'changes the state by hand'],
  'state rm': ['destructive', 'forgets a resource that still exists'],
  'state push': ['destructive', 'overwrites the state'],
  apply: ['write', 'changes the infrastructure'],
  destroy: ['destructive', 'destroys the infrastructure'],
  import: ['write', 'changes the state by hand'],
  taint: ['write', 'the next apply will replace this resource'],
  untaint: ['write'],
  refresh: ['write', 'changes the state'],
  test: ['write', 'can create real infrastructure'],
  'force-unlock': ['destructive', 'breaks the lock that protects the state'],
  login: ['write'],
  logout: ['write'],
};

function terraform(tool: string, args: string[]): Result {
  const parsed = parseArgs(args, {
    values: TF_VALUES.split(' ').filter((v) => v !== 'chdir'),
    switches: ['chdir', 'help', 'h', 'version', 'v'],
    singleDash: true,
  });
  const [first = '', second = ''] = parsed.positionals;
  const verb = has('workspace state', first) ? `${first} ${second}`.trim() : first;
  const out = new Result(tool, verb);
  out.hint('directory', flag(parsed, 'chdir'));
  if (first === '' || asksHelp(args)) return out;
  if (parsed.doubtful) return out.raise('unknown', `unknown option ${parsed.doubtful}`);
  out.start(TF_VERBS[verb]);
  out.resources = [...(parsed.all.get('target') ?? []), ...(parsed.all.get('replace') ?? [])];
  const words = parsed.positionals.slice(verb.split(' ').length);
  if (/^(state (rm|mv|show)|taint|untaint|import)$/.test(verb)) out.resources.push(...words);
  if (/^workspace (delete|select|new)$/.test(verb) && words[0]) {
    out.resources.push(`workspace/${words[0]}`);
    out.hint('workspace', words[0]);
  }
  if (verb === 'apply') {
    if (isOn(parsed, 'destroy')) out.raise('destructive', 'destroys the infrastructure');
    if (words[0]) out.files.push(words[0]);
  }
  if (verb === 'output' && (isOn(parsed, 'json') || isOn(parsed, 'raw')))
    out.raise('exposure', 'prints outputs, sensitive ones included');
  if (verb === 'show' && isOn(parsed, 'json'))
    out.raise('exposure', 'prints the state or a plan, secrets included');
  if (verb === 'init' && ['migrate-state', 'force-copy'].some((f) => isOn(parsed, f)))
    out.raise('write', 'moves the state to another place');
  return out;
}

// ── aws ──

const AWS_VALUES =
  'profile region output query endpoint-url ca-bundle cli-read-timeout cli-connect-timeout color cli-binary-format';
const AWS_SWITCHES =
  'recursive dryrun delete quiet only-show-errors no-progress follow-symlinks no-follow-symlinks force size-only exact-timestamps no-guess-mime-type human-readable summarize dry-run no-dry-run with-decryption publicly-accessible no-publicly-accessible no-deletion-protection deletion-protection debug no-verify-ssl no-paginate no-sign-request no-cli-pager cli-auto-prompt no-cli-auto-prompt version';

/** Operations that open access, reveal a secret or blind the defenders, whatever their verb. */
const AWS_EXPOSURE: [RegExp, string][] = [
  [/^iam (?!get-|list-|generate-|simulate-)/, 'changes identities or permissions'],
  [
    /^(sso-admin|identitystore|organizations|ram) (?!describe-|list-|get-)/,
    'changes identities or permissions',
  ],
  [/^sts (assume-role|get-session-token|get-federation-token)/, 'issues credentials'],
  [/^secretsmanager (get-secret-value|batch-get)/, 'prints a secret'],
  [/^ssm (get-parameter|get-parameters)\b.*--with-decryption/, 'prints a secret'],
  [/^ecr(-public)? get-(login|authorization)/, 'issues credentials'],
  [/^(kms) (put-key-policy|create-grant)/, 'gives access to a key'],
  [/^kms (disable-key|schedule-key-deletion)/, 'makes encrypted data unreadable'],
  [
    /^s3api (put-bucket-(policy|acl|cors|website)|put-object-acl|put-public-access-block|delete-public-access-block|delete-bucket-policy)/,
    'changes who can read a bucket',
  ],
  [/^s3 (cp|mv|sync|website)\b.*--acl[ =]public/, 'publishes files'],
  [
    /^ec2 (authorize-security-group|modify-security-group-rules|create-network-acl-entry|replace-network-acl-entry)/,
    'opens a network port',
  ],
  [
    /^ec2 (modify-image-attribute|modify-snapshot-attribute|create-key-pair|import-key-pair)/,
    'shares data or access',
  ],
  [/^rds modify-db-(snapshot|cluster-snapshot)-attribute/, 'shares a database copy'],
  [/--publicly-accessible/, 'opens a database to the internet'],
  [
    /^lambda (add-permission|create-function-url-config|update-function-url-config)/,
    'opens a function to others',
  ],
  [
    /^cloudtrail (stop-logging|delete-trail|update-trail|put-event-selectors)/,
    'reduces the logs of the account',
  ],
  [
    /^(guardduty|securityhub|config|configservice|inspector2|macie2|detective) (delete-|disable-|stop-|disassociate-|update-detector)/,
    'turns off a detection service',
  ],
  [
    /^(ec2 delete-flow-logs|logs (delete-|put-retention-policy)|cloudwatch (delete-alarms|disable-alarm-actions))/,
    'reduces the logs or the alarms',
  ],
  [/^backup (delete-|stop-|put-backup-vault-access-policy)/, 'reduces the backups'],
  [/--backup-retention-period[ =]0\b/, 'turns off the backups'],
  [/--no-deletion-protection/, 'removes a protection against deletion'],
];
const AWS_DESTRUCTIVE =
  /^(delete|terminate|remove|deregister|purge|destroy|reset|revoke|disable|release|detach|empty|cancel|schedule-key-deletion|batch-delete)(-|$)/;
const AWS_READ =
  /^(describe|get|list|head|lookup|search|scan|query|select|filter|batch-get|view|estimate|preview|validate|simulate|check|test|wait|help|generate-credential-report|start-query|tail)(-|$)/;
const AWS_WRITE =
  /^(create|put|update|modify|run|start|stop|reboot|attach|associate|disassociate|register|enable|tag|untag|add|set|copy|import|export|upload|publish|send|invoke|execute|replace|restore|allocate|assign|unassign|change|deploy|promote|rotate|sync|write|submit|request|confirm|subscribe|unsubscribe|complete|abort|package|batch-write|batch-put|transact|login|logout|resume|suspend|tail)(-|$)/;
const S3_VERBS: Record<string, Rule> = {
  ls: ['read'],
  presign: ['exposure', 'creates a public link to a file'],
  cp: ['write'],
  mv: ['write', 'the source is deleted'],
  sync: ['write'],
  mb: ['write'],
  website: ['exposure', 'publishes a bucket'],
  rm: ['destructive', 'deletes files'],
  rb: ['destructive', 'deletes a bucket'],
};

function aws(args: string[]): Result {
  const parsed = parseArgs(args, {
    values: AWS_VALUES.split(' '),
    switches: AWS_SWITCHES.split(' '),
    verbs: 2,
    guess: true,
  });
  const [service = '', operation = '', ...words] = parsed.positionals;
  const verb = `${service} ${operation}`.trim();
  const out = new Result('aws', verb);
  out
    .hint('profile', flag(parsed, 'profile'))
    .hint('region', flag(parsed, 'region'))
    .hint('endpoint', flag(parsed, 'endpoint-url'));
  if (service === '' || operation === 'help' || service === 'help' || isOn(parsed, 'version'))
    return out;
  if (parsed.doubtful) return out.raise('unknown', `unknown option ${parsed.doubtful}`);
  if (parsed.flags.has('generate-cli-skeleton')) return out;

  // Same command whatever the place of the global options.
  const said = `${verb} ${args.join(' ')}`;
  out.resources = awsResources(parsed, service, words);

  if (service === 's3') {
    out.start(S3_VERBS[operation]);
    const [from = '', to = ''] = words;
    if (operation === 'cp' && words.length === 2 && /^s3:/.test(from) && !/^s3:/.test(to))
      out.effect = 'read';
    if (operation === 'sync' && isOn(parsed, 'delete'))
      out.raise('destructive', 'deletes what is missing in the source');
    if (isOn(parsed, 'dryrun')) {
      out.effect = 'read';
      out.reasons = ['dry run'];
      return out;
    }
  } else if (service === 'configure') {
    if (/^(list|list-profiles|get)$/.test(operation)) out.start(['read']);
    else if (operation === 'export-credentials') out.raise('exposure', 'prints credentials');
    else out.raise('write', 'changes the settings of the aws command');
  } else if (service === 'sso') {
    out.start(/^log(in|out)$/.test(operation) ? ['write', 'signs in or out'] : ['read']);
  } else if (AWS_DESTRUCTIVE.test(operation))
    out.start(['destructive', 'deletes or disables something']);
  else if (AWS_READ.test(operation)) out.start(['read']);
  else if (AWS_WRITE.test(operation)) out.start(['write']);
  else out.start(undefined);

  for (const [pattern, reason] of AWS_EXPOSURE)
    if (pattern.test(said)) out.raise('exposure', reason);
  if (/administratoraccess|"action"\s*:\s*"\*"/i.test(said)) out.reasons.push('gives full control');
  if (service === 'ec2' && isOn(parsed, 'dry-run') && !isOn(parsed, 'no-dry-run')) {
    out.effect = 'read';
    out.reasons = ['dry run'];
  }
  if (
    out.effect !== 'read' &&
    (parsed.flags.has('cli-input-json') || parsed.flags.has('cli-input-yaml'))
  )
    out.raise('unknown', 'its parameters are in a file');
  return out;
}

function awsResources(parsed: ParsedArgs, service: string, words: string[]): string[] {
  const found = words.filter((w) => w.startsWith('s3://'));
  for (const [name, values] of parsed.all)
    if (
      /(-id|-ids|-name|-names|-identifier|-arn|^bucket|^key|^cluster|^stack-name|^queue-url)$/.test(
        name,
      )
    )
      for (const value of values)
        found.push(`${name.replace(/-(id|ids|name|names|identifier|arn)$/, '')}/${value}`);
  // `--instance-ids a b c`: only the first one follows the option.
  found.push(
    ...words
      .filter((w) => /^(i|vpc|subnet|sg|vol|snap|ami)-[0-9a-f]+$/.test(w))
      .map((w) => `${service}/${w}`),
  );
  return [...new Set(found)];
}

// ── helm ──

const HELM_VERBS: Record<string, Rule> = {
  list: ['read'],
  ls: ['read'],
  status: ['read'],
  get: ['read'],
  history: ['read'],
  search: ['read'],
  show: ['read'],
  template: ['read'],
  lint: ['read'],
  version: ['read'],
  env: ['read'],
  verify: ['read'],
  diff: ['read'],
  pull: ['read'],
  completion: ['read'],
  dependency: ['read'],
  repo: ['read'],
  package: ['read'],
  create: ['read'],
  install: ['write', 'installs a release'],
  upgrade: ['write', 'changes a release'],
  rollback: ['write', 'goes back to an earlier version'],
  test: ['write', 'runs the tests of the release in the cluster'],
  push: ['write', 'publishes a chart'],
  registry: ['write'],
  plugin: ['unknown', 'installs or runs a plugin'],
  uninstall: ['destructive', 'deletes a release and its resources'],
  delete: ['destructive', 'deletes a release and its resources'],
  un: ['destructive', 'deletes a release and its resources'],
  del: ['destructive', 'deletes a release and its resources'],
};

function helm(args: string[]): Result {
  const parsed = parseArgs(args, {
    values:
      'n namespace kube-context kubeconfig kube-apiserver kube-as-user kube-token kube-ca-file registry-config repository-cache repository-config burst-limit qps f values set set-string set-file set-json version timeout repo username password o output max description post-renderer revision history-max'.split(
        ' ',
      ),
    switches:
      'debug i install wait atomic dry-run force reset-values reuse-values create-namespace a all A all-namespaces devel q short'.split(
        ' ',
      ),
  });
  const [verb = '', ...words] = parsed.positionals;
  const out = new Result('helm', verb);
  out
    .hint('context', flag(parsed, 'kube-context'))
    .hint('namespace', flag(parsed, 'namespace', 'n'))
    .hint('kubeconfig', flag(parsed, 'kubeconfig'))
    .hint('server', flag(parsed, 'kube-apiserver'));
  if (verb === '' || asksHelp(args)) return out;
  if (parsed.doubtful) return out.raise('unknown', `unknown option ${parsed.doubtful}`);
  out.start(HELM_VERBS[verb]);
  if (out.effect !== 'read' && words[0]) out.resources = [`release/${words[0]}`];
  if (/^(upgrade|install)$/.test(verb) && isOn(parsed, 'force'))
    out.raise('destructive', 'deletes and creates again');
  if (
    parsed.flags.has('dry-run') &&
    isOn(parsed, 'dry-run') &&
    flag(parsed, 'dry-run') !== 'none'
  ) {
    out.effect = 'read';
    out.reasons = ['dry run'];
  }
  return out;
}

// ── gcloud, az ──

/** Both read `group group … verb name`: the last known verb decides. */
function cloudGroups(
  tool: string,
  args: string[],
  values: string[],
  hints: Record<string, string[]>,
  exposure: [RegExp, string][],
): Result {
  const parsed = parseArgs(args, {
    values,
    switches: 'quiet q y yes log-http no-wait verbose debug only-show-errors h help'.split(' '),
    verbs: 0,
    guess: true,
  });
  const words = parsed.positionals;
  const kinds: [RegExp, Rule][] = [
    [
      /^(delete|rm|purge|remove|destroy|reset|deallocate|abandon)(-|$)/,
      ['destructive', 'deletes something'],
    ],
    [
      /^(list|describe|show|get|read|logs|tail|info|version|help|explain|diff|validate|lint|search|find|exists|wait|ls|cat|du|check|what-if)(-|$)/,
      ['read'],
    ],
    [
      /^(create|update|set|add|deploy|start|stop|restart|resize|patch|import|export|enable|disable|attach|detach|run|submit|execute|move|mv|cp|rsync|copy|sync|upload|download|clone|promote|rollback|scale|apply|unset|activate|configure|init|login|logout|invoke|swap|upgrade|migrate|failover|tag|publish|push|build|call|restore|rotate|grant|revoke|assign)(-|$)/,
      ['write'],
    ],
  ];
  let rule: Rule | undefined;
  let at = -1;
  for (const [index, word] of words.entries()) {
    // The first word is a family of commands: `gcloud run services delete` does not run anything.
    if (index === 0 && !/^(init|login|logout|info|version|help|upgrade)$/.test(word)) continue;
    const match = kinds.find(([pattern]) => pattern.test(word));
    if (match) {
      rule = match[1];
      at = index;
      break;
    }
  }
  const out = new Result(tool, (at === -1 ? words : words.slice(0, at + 1)).join(' '));
  for (const [name, flags] of Object.entries(hints)) out.hint(name, flag(parsed, ...flags));
  if (words.length === 0 || asksHelp(args)) return out;
  const strange = parsed.unknown.find((u) => at === -1 || u.at <= at);
  if (strange) return out.raise('unknown', `unknown option ${strange.flag}`);
  if (parsed.flags.has('flags-file')) return out.raise('unknown', 'its options are in a file');
  if (words[0] === 'sql' && words[1] === 'connect') rule = ['unknown', 'opens a database session'];
  out.start(rule);
  const name = at === -1 ? undefined : words[at + 1];
  const given = flag(parsed, 'name', 'n');
  if (at > 0) for (const n of [name, given]) if (n) out.resources.push(`${words[at - 1]}/${n}`);
  const line = `${words.join(' ')} ${args.filter((a) => a.startsWith('-')).join(' ')} ${args.join(' ')}`;
  for (const [pattern, reason] of exposure) if (pattern.test(line)) out.raise('exposure', reason);
  return out;
}

const gcloud = (args: string[]): Result =>
  cloudGroups(
    'gcloud',
    args,
    'project account configuration verbosity billing-project flatten trace-token access-token-file region zone format filter impersonate-service-account member role location cluster'.split(
      ' ',
    ),
    {
      project: ['project'],
      account: ['account'],
      region: ['region', 'zone', 'location'],
      impersonates: ['impersonate-service-account'],
    },
    [
      [/\b(add|remove|set)-iam-policy/, 'changes who can do what'],
      [/service-accounts (keys )?create|roles (create|update)/, 'creates an identity or a key'],
      [/print-(access|identity)-token|application-default print/, 'prints a credential'],
      [/secrets versions access/, 'prints a secret'],
      [
        /firewall-rules (create|update)|authorized-networks|allow-unauthenticated|allUsers/,
        'opens access from the network',
      ],
      [/logging sinks (delete|update)|logging (logs|buckets) delete/, 'reduces the logs'],
      [/--no-backup\b|--no-deletion-protection/, 'removes a protection'],
    ],
  );

const az = (args: string[]): Result =>
  cloudGroups(
    'az',
    args,
    'subscription g resource-group n name l location o output query role assignee scope'.split(' '),
    { subscription: ['subscription'], group: ['resource-group', 'g'], region: ['location', 'l'] },
    [
      [
        /role (assignment|definition) (create|update)|ad (sp|app|user|group)\b.*(create|reset|add)/,
        'changes identities or permissions',
      ],
      [
        /keyvault secret (show|download)|get-access-token|account keys list|storage account show-connection-string|list-credentials|get-credentials --admin/,
        'prints a secret',
      ],
      [
        /nsg rule (create|update)|firewall-rule create|--public-network-access enabled|--allow-blob-public-access true|--public-access (blob|container)/i,
        'opens access from the network',
      ],
      [/monitor (diagnostic-settings|log-profiles|activity-log alert) delete/, 'reduces the logs'],
      [/lock delete/, 'removes a protection against deletion'],
    ],
  );

// ── docker ──

const DOCKER_VERBS: Record<string, Rule> = {
  ...Object.fromEntries(
    'ps images logs inspect version info stats top diff history port search events wait context manifest buildx'
      .split(' ')
      .map((v): [string, Rule] => [v, ['read']]),
  ),
  ...Object.fromEntries(
    'run create build pull push start stop restart pause unpause exec tag cp commit login logout load save import export rename update attach kill compose swarm service stack'
      .split(' ')
      .map((v): [string, Rule] => [v, ['write']]),
  ),
  rm: ['destructive', 'deletes containers'],
  rmi: ['destructive', 'deletes images'],
};

function docker(args: string[]): Result {
  const parsed = parseArgs(args, {
    values:
      'H host context c config l log-level v volume mount p publish e env name network w workdir u user entrypoint f file project-name t tag pid ipc userns cap-add device security-opt'.split(
        ' ',
      ),
    switches:
      'D debug tls tlsverify d detach i t it rm q quiet a all force no-cache privileged'.split(' '),
  });
  const words = parsed.positionals;
  const group = has(
    'container image volume network system builder compose stack service swarm secret config node context buildx plugin',
    words[0] ?? '',
  );
  const verb = words.slice(0, group ? 2 : 1).join(' ');
  const out = new Result('docker', verb);
  out.hint('host', flag(parsed, 'H', 'host')).hint('context', flag(parsed, 'context', 'c'));
  if (verb === '' || asksHelp(args)) return out;
  if (group) {
    const action = words[1] ?? '';
    out.start(
      /^(ls|list|ps|inspect|logs|config|images|top|version|df|info|events|port|show|history|du)$/.test(
        action,
      )
        ? ['read']
        : /^(rm|remove|prune|down|leave)$/.test(action)
          ? ['destructive', 'deletes containers, images, networks or data']
          : /^(up|run|create|build|pull|push|start|stop|restart|exec|connect|disconnect|update|deploy|scale|init|join|use|kill|cp|pause|unpause|tag|import|load|save|commit|rename|install|enable|disable|set|bake)$/.test(
                action,
              )
            ? ['write']
            : undefined,
    );
    if (/^compose (down|rm)$/.test(verb) && !isOn(parsed, 'v', 'volumes')) out.effect = 'write';
  } else out.start(DOCKER_VERBS[verb]);
  if (/^(container )?(run|create|exec)$|^compose run$/.test(verb)) {
    const mounts = [
      ...(parsed.all.get('v') ?? []),
      ...(parsed.all.get('volume') ?? []),
      ...(parsed.all.get('mount') ?? []),
    ];
    const host = ['pid', 'network', 'ipc', 'userns', 'uts'].some((f) => flag(parsed, f) === 'host');
    if (
      isOn(parsed, 'privileged') ||
      host ||
      (parsed.all.get('cap-add') ?? []).some((c) => /ALL|SYS_ADMIN|SYS_PTRACE/i.test(c)) ||
      mounts.some((m) =>
        /^(source=|src=|type=bind,(source|src)=)?(\/|\/etc|\/var\/run\/docker\.sock|\/run\/docker\.sock|\/proc|\/sys|\/root)(:|,|$)/.test(
          m,
        ),
      )
    )
      out.raise('exposure', 'starts a container with access to its host');
  }
  return out;
}

// ── git ──

const GIT_HISTORY = new Set(['push']);

/** Only what leaves the machine is governed. Local git is covered by the hook. */
function git(args: string[]): Result {
  const parsed = parseArgs(args, {
    values: 'C c git-dir work-tree namespace o push-option repo receive-pack exec'.split(' '),
    switches:
      'p paginate P no-pager bare no-replace-objects f force u set-upstream n dry-run tags all mirror d delete'.split(
        ' ',
      ),
  });
  const [verb = '', remote, ...refs] = parsed.positionals;
  const out = new Result('git', verb);
  if (!GIT_HISTORY.has(verb)) return out;
  out.start(['write', 'publishes commits']);
  out.hint('remote', remote);
  out.resources = refs.map((r) => `ref/${r.replace(/^\+/, '')}`);
  const forced = isOn(parsed, 'f', 'force') || refs.some((r) => r.startsWith('+'));
  if (forced) out.raise('destructive', 'replaces commits already published');
  else if (parsed.flags.has('force-with-lease'))
    out.raise('destructive', 'can replace commits already published');
  if (isOn(parsed, 'mirror'))
    out.raise('destructive', 'makes the remote identical, deletions included');
  if (isOn(parsed, 'd', 'delete') || refs.some((r) => r.startsWith(':')))
    out.raise('destructive', 'deletes a remote branch');
  for (const ref of refs) out.hint('branch', ref.replace(/^\+/, '').split(':').pop());
  if (isOn(parsed, 'n', 'dry-run')) {
    out.effect = 'read';
    out.reasons = ['dry run'];
  }
  return out;
}

// ── SQL clients ──

const SQL: [RegExp, Rule][] = [
  [/^(drop|truncate)\b/, ['destructive', 'deletes tables or databases']],
  [/^delete\b(?!.*\bwhere\b)/, ['destructive', 'deletes every row']],
  [/^update\b(?!.*\bwhere\b)/, ['destructive', 'changes every row']],
  [/^alter\b.*\bdrop\b/, ['destructive', 'deletes a column or a constraint']],
  [
    /^(grant|revoke|(create|alter) (role|user)|set password)\b/,
    ['exposure', 'changes who can read the data'],
  ],
  [/^copy\b.*\b(to|from) program\b/, ['exposure', 'runs a program on the database server']],
  [
    /^(delete|update|insert|merge|replace|create|alter|copy|call|do|vacuum|reindex|refresh|comment|import|load)\b/,
    ['write'],
  ],
  [
    /^(select|show|explain|describe|desc|with|values|table|use|begin|start|commit|rollback|set|fetch|\\(d|l|dt|du|conninfo|x|timing|q)\b)/,
    ['read'],
  ],
];

/** Effect of a list of SQL statements. */
export function classifySql(text: string): { effect: Effect; reasons: string[] } {
  const out = new Result('sql', 'query');
  const statements = text
    .replace(/\/\*(?!!)[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    // A quoted value must not look like a statement.
    .replace(/'(?:[^']|'')*'/g, "''")
    .split(';')
    .map((s) => s.replace(/\s+/g, ' ').trim().toLowerCase())
    .filter(Boolean);
  for (const statement of statements) {
    const rule = SQL.find(([pattern]) => pattern.test(statement))?.[1];
    if (!rule) out.raise('unknown', `\`${statement.slice(0, 40)}\` is not a known statement`);
    else out.raise(...rule);
    // `explain analyze delete …` and `with x as (delete …)` really run.
    if (
      rule?.[0] === 'read' &&
      /^(with|explain)\b.*\b(delete|update|insert|drop|truncate)\b/.test(statement)
    )
      out.raise('unknown', 'a change is hidden inside a query');
  }
  return { effect: out.effect, reasons: out.reasons };
}

function sql(tool: string, args: string[]): Result {
  const psql = tool === 'psql';
  const parsed = parseArgs(args, {
    values: (psql
      ? 'h host p port U username d dbname c command f file v set variable o output F field-separator'
      : 'h host P port u user D database e execute S socket defaults-file defaults-extra-file'
    ).split(' '),
    switches:
      'w W no-password password t tuples-only A no-align q quiet x expanded 1 single-transaction X no-psqlrc E echo-hidden N s skip-column-names batch B'.split(
        ' ',
      ),
    verbs: 0,
  });
  const out = new Result(tool, 'query');
  const url = parsed.positionals.find((p) => /^(postgres|postgresql|mysql):/.test(p));
  if (url) {
    try {
      const { hostname, pathname } = new URL(url);
      out.hint('host', hostname).hint('database', pathname.slice(1));
    } catch {
      // The tool will complain by itself.
    }
  }
  out
    .hint('host', flag(parsed, 'h', 'host'))
    .hint(
      'database',
      flag(parsed, 'd', 'dbname', 'D', 'database') ?? (url ? undefined : parsed.positionals[0]),
    );
  if (args.some((a) => /^(--help|-\?|--version|-V)$/.test(a)) || isOn(parsed, 'l', 'list'))
    return out;
  const queries = [
    ...(parsed.all.get(psql ? 'c' : 'e') ?? []),
    ...(parsed.all.get(psql ? 'command' : 'execute') ?? []),
  ];
  out.files = [...(parsed.all.get('f') ?? []), ...(parsed.all.get('file') ?? [])];
  if (queries.length === 0 && out.files.length === 0) out.files = ['-'];
  for (const query of queries) {
    const { effect, reasons } = classifySql(query);
    out.raise(effect);
    for (const reason of reasons) out.raise(effect, reason);
  }
  return out;
}

const TOOLS: Record<string, (args: string[], tool: string) => Result> = {
  kubectl,
  terraform: (args, tool) => terraform(tool, args),
  tofu: (args, tool) => terraform(tool, args),
  aws,
  helm,
  gcloud,
  az,
  docker,
  git,
  psql: (args, tool) => sql(tool, args),
  mysql: (args, tool) => sql(tool, args),
};

export const GOVERNED_TOOLS = Object.keys(TOOLS);

export function classify(tool: string, args: string[]): Classification {
  const run = Object.hasOwn(TOOLS, tool) ? TOOLS[tool] : undefined;
  const out = run
    ? run(args, tool)
    : new Result(tool, args[0] ?? '').raise('unknown', `${tool} is not a tool the governor knows`);
  return {
    tool,
    effect: out.effect,
    verb: out.verb,
    resources: out.resources.slice(0, 200),
    reasons: out.reasons,
    hints: out.hints,
    files: out.files,
  };
}
