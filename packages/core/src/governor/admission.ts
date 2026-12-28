/**
 * What a Kubernetes API server asks before it stores a change (`AdmissionReview`, v1).
 *
 * The cluster sees every write, whatever program sent it. It does not see reads, and knows only
 * the credential that was used.
 */

import { createHash } from 'node:crypto';
import { globMatch } from './args.js';
import { kubeKind } from './classify.js';
import { readManifests } from './content.js';
import { stable } from './stable.js';
import { worst, type Classification, type Effect, type GovernorPolicy } from './types.js';

type Tree = Record<string, unknown>;
const tree = (value: unknown): Tree =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Tree) : {};
const str = (value: unknown): string => (typeof value === 'string' ? value : '');

export interface AdmissionRequest {
  uid: string;
  operation: 'CREATE' | 'UPDATE' | 'DELETE' | 'CONNECT';
  /** `namespace`, `pod`… */
  kind: string;
  subResource: string;
  name: string;
  namespace: string;
  user: string;
  dryRun: boolean;
  object: Tree;
  oldObject: Tree;
}

const OPERATIONS = ['CREATE', 'UPDATE', 'DELETE', 'CONNECT'];

/** Throws when this is not a review: the caller then refuses. */
export function readAdmissionReview(body: unknown): AdmissionRequest {
  const review = tree(body);
  const request = tree(review.request);
  if (review.apiVersion !== 'admission.k8s.io/v1' || review.kind !== 'AdmissionReview')
    throw new Error('not an AdmissionReview v1');
  const operation = str(request.operation);
  if (!str(request.uid) || !OPERATIONS.includes(operation))
    throw new Error('incomplete AdmissionReview');
  const object = tree(request.object);
  const oldObject = tree(request.oldObject);
  const metadata = tree((operation === 'DELETE' ? oldObject : object).metadata);
  return {
    uid: str(request.uid),
    operation: operation as AdmissionRequest['operation'],
    // The resource, not the kind: `pods/exec` sends an object of kind PodExecOptions.
    kind: kubeKind(str(tree(request.resource).resource) || str(tree(request.kind).kind)),
    subResource: str(request.subResource),
    name: str(request.name) || str(metadata.name),
    namespace: str(request.namespace),
    user: str(tree(request.userInfo).username),
    dryRun: request.dryRun === true,
    object,
    oldObject,
  };
}

/** The cluster itself. Refusing it would stop the cluster, not an agent. */
const CLUSTER_USERS = /^system:(node:|kube-|apiserver$|serviceaccount:)/;

/** Name of the agent behind a credential, or `null` when nobody asked to govern it. */
export function admissionAgent(settings: GovernorPolicy['admission'], user: string): string | null {
  // An explicit name wins, so that the service account of an agent can be governed.
  for (const [pattern, agent] of Object.entries(settings.agents))
    if (globMatch(user, pattern)) return agent;
  if (CLUSTER_USERS.test(user)) return null;
  if (settings.ignore.some((pattern) => globMatch(user, pattern))) return null;
  return `user:${user || 'anonymous'}`;
}

const CONNECT: Record<string, [Effect, string]> = {
  exec: ['unknown', 'runs a program inside a container'],
  attach: ['unknown', 'takes over the terminal of a container'],
  portforward: ['write', 'opens a tunnel to a container'],
  proxy: ['exposure', 'reaches a service through the cluster API'],
};

export function classifyAdmission(request: AdmissionRequest): Classification {
  const { operation, kind, subResource, object, oldObject } = request;
  const verb = `${operation.toLowerCase()} ${kind}${subResource ? `/${subResource}` : ''}`;
  const out: Classification = {
    tool: 'kubernetes',
    effect: 'write',
    verb,
    resources: [`${kind}/${request.name || '(all)'}`],
    reasons: [],
    hints: {},
    files: [],
  };
  const raise = (effect: Effect, reason: string): void => {
    out.effect = worst(out.effect, effect);
    if (!out.reasons.includes(reason)) out.reasons.push(reason);
  };

  if (operation === 'CONNECT') {
    raise(...(CONNECT[subResource] ?? ['unknown', `connects to ${kind}/${subResource}`]));
    return out;
  }
  if (operation === 'DELETE') {
    raise('destructive', 'deletes resources');
    if (kind === 'namespace') raise('destructive', 'a namespace takes everything inside with it');
    if (/^persistentvolume/.test(kind)) raise('destructive', 'a volume takes its data with it');
    return out;
  }
  if (subResource === 'eviction') raise('destructive', 'stops a pod');
  if (subResource === 'token') raise('exposure', 'issues a credential for the cluster');
  if (subResource === 'ephemeralcontainers')
    raise('unknown', 'adds a container inside a running pod');
  if (subResource === 'approval') raise('exposure', 'issues a credential for the cluster');

  if (!subResource || subResource === 'ephemeralcontainers') {
    const report = readManifests([{ ...object, kind }]);
    for (const reason of report.reasons) raise(report.effect, reason);
  }
  const replicas = (value: Tree): unknown => tree(value.spec).replicas;
  if (operation === 'UPDATE' && replicas(object) === 0 && replicas(oldObject) !== 0)
    raise('destructive', 'stops every replica');
  return out;
}

/** What an approval covers: the same person, asking for the same content, in the same place. */
export function admissionProof(request: AdmissionRequest): string {
  const { uid: _uid, dryRun: _dry, oldObject: _old, object, name, ...rest } = request;
  const { status: _status, metadata, ...content } = object;
  const {
    managedFields: _m,
    resourceVersion: _r,
    generation: _g,
    uid: _u,
    creationTimestamp: _c,
    ...kept
  } = tree(metadata);
  // The server invents a new name each time.
  const generated = Boolean(str(kept.generateName));
  if (generated) delete kept.name;
  return createHash('sha256')
    .update(
      stable({ ...rest, name: generated ? '' : name, object: { ...content, metadata: kept } }),
    )
    .digest('hex');
}
