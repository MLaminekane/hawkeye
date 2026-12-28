/** What a Kubernetes manifest or a Terraform plan would really change. */

import { createHash } from 'node:crypto';
import { KUBE_ACCESS_KINDS, kubeKind } from './classify.js';
import { worst, type Effect } from './types.js';

export interface ContentReport {
  effect: Effect;
  resources: string[];
  reasons: string[];
}

type Tree = Record<string, unknown>;
const tree = (value: unknown): Tree =>
  value !== null && typeof value === 'object' ? (value as Tree) : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Every object inside a value, itself included. */
function* walk(value: unknown): Generator<Tree> {
  if (value === null || typeof value !== 'object') return;
  if (!Array.isArray(value)) yield value as Tree;
  for (const item of Object.values(value)) yield* walk(item);
}

/** `docs` are the parsed documents of the files given to `kubectl apply`. */
export function readManifests(docs: unknown[]): ContentReport {
  const report: ContentReport = { effect: 'write', resources: [], reasons: [] };
  const add = (effect: Effect, reason: string): void => {
    report.effect = worst(report.effect, effect);
    if (!report.reasons.includes(reason)) report.reasons.push(reason);
  };
  const items = docs.flatMap((doc) =>
    /List$/.test(str(tree(doc).kind)) ? list(tree(doc).items) : [doc],
  );
  for (const item of items) {
    if (item === null || item === undefined) continue;
    const doc = tree(item);
    const kind = kubeKind(str(doc.kind));
    if (!kind) {
      add('unknown', 'a document has no kind');
      continue;
    }
    const metadata = tree(doc.metadata);
    const space = str(metadata.namespace);
    report.resources.push(
      `${kind}/${str(metadata.name) || str(metadata.generateName) || '?'}${space ? ` (${space})` : ''}`,
    );
    if (KUBE_ACCESS_KINDS.has(kind))
      add('exposure', `${kind}: changes who can do what, or who can connect`);
    const spec = tree(doc.spec);
    if (kind === 'service' && /^(LoadBalancer|NodePort)$/.test(str(spec.type)))
      add('exposure', `a service of type ${str(spec.type)} opens to the network`);
    if (kind === 'ingress') add('exposure', 'an ingress opens a service to the network');
    for (const part of walk(spec)) {
      if (part.privileged === true || part.allowPrivilegeEscalation === true)
        add('exposure', 'a container with more rights than normal');
      if (
        part.hostNetwork === true ||
        part.hostPID === true ||
        part.hostIPC === true ||
        part.hostPath
      )
        add('exposure', 'a container with access to its host');
    }
  }
  return report;
}

export interface PlanReport extends ContentReport {
  create: string[];
  update: string[];
  replace: string[];
  destroy: string[];
  /** Same plan, same digest: an approval covers this content and nothing else. */
  digest: string;
}

/** Resources that decide who can do what, who can connect, or what is logged. */
const TF_ACCESS =
  /(^|_)(iam|policy|policies|role|role_assignment|role_binding|access_key|service_account_key|security_group|security_group_rule|firewall|firewall_rule|network_acl|network_security_(group|rule)|public_access_block|bucket_acl|ownership_controls|cluster_role|network_policy|lambda_permission|cloudtrail|flow_log|guardduty_detector|log_sink|diagnostic_setting|user|group_membership|user_group_membership)(_|$)/;

/** Reads `terraform show -json <plan>`. */
export function readPlan(plan: unknown): PlanReport {
  const root = tree(plan);
  if (!Array.isArray(root.resource_changes) && !root.format_version)
    throw new Error('this is not a Terraform plan');
  const report: PlanReport = {
    effect: 'read',
    resources: [],
    reasons: [],
    create: [],
    update: [],
    replace: [],
    destroy: [],
    digest: '',
  };
  const add = (effect: Effect, reason?: string): void => {
    report.effect = worst(report.effect, effect);
    if (reason && !report.reasons.includes(reason)) report.reasons.push(reason);
  };
  const proof: unknown[] = [];
  for (const entry of list(root.resource_changes)) {
    const item = tree(entry);
    const change = tree(item.change);
    const actions = list(change.actions).map(str);
    if (str(item.mode) === 'data' || actions.every((a) => a === 'no-op' || a === 'read')) continue;
    const address = str(item.address) || '?';
    report.resources.push(address);
    proof.push([address, actions, change.after ?? null, change.after_unknown ?? null]);
    const deletes = actions.includes('delete');
    if (deletes && actions.includes('create')) {
      report.replace.push(address);
      add('destructive', 'replaces resources: they are destroyed, then created again');
    } else if (deletes) {
      report.destroy.push(address);
      add('destructive', 'destroys resources');
    } else if (actions.includes('forget')) {
      report.destroy.push(address);
      add('destructive', 'forgets resources that still exist');
    } else if (actions.includes('create')) {
      report.create.push(address);
      add('write');
    } else if (actions.includes('update')) {
      report.update.push(address);
      add('write');
    } else add('unknown', `unknown action ${actions.join(', ')} on ${address}`);
    if (TF_ACCESS.test(str(item.type)))
      add(
        'exposure',
        `${str(item.type)}: changes who can do what, who can connect, or what is logged`,
      );
    for (const part of walk(change.after)) {
      if (part.publicly_accessible === true) add('exposure', `${address} is open to the internet`);
      if (/^public/.test(str(part.acl))) add('exposure', `${address} can be read by anyone`);
      if (part.backup_retention_period === 0) add('exposure', `${address} has no backup`);
    }
  }
  // The same change can also come from outputs, which other stacks read.
  const outputs = Object.entries(tree(root.output_changes)).filter(([, value]) =>
    list(tree(value).actions).some((a) => a !== 'no-op'),
  );
  if (outputs.length > 0) {
    add('write');
    proof.push(outputs.map(([name, value]) => [name, tree(value).actions]));
  }
  proof.sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
  report.digest = createHash('sha256').update(JSON.stringify(proof)).digest('hex');
  return report;
}
