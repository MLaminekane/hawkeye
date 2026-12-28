/**
 * Answers a Kubernetes API server before it stores a change.
 *
 * The shims see the commands of an agent. This sees the writes of any program, compiled or not, on
 * any machine. An API server waits a few seconds at most, so nobody is asked during the request: it
 * is refused, and the same request goes through once a person agreed.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, RequestListener } from 'node:http';
import {
  admissionAgent,
  admissionProof,
  classifyAdmission,
  govern,
  readAdmissionReview,
  resolveTarget,
  type AdmissionRequest,
  type Classification,
} from '@mklamine/hawkeye-core/governor';
import { fingerprint, type AuditInput, type GuardStore } from '@mklamine/hawkeye-core/protection';
import type { Guard } from '../guard.js';
import { approverNames } from './approvers.js';
import { activePolicy } from './policy-store.js';

const HOUR = 60 * 60_000;
/** Time for a command approved in a shim to reach the cluster. */
const SHIM_WINDOW = 2 * 60_000;
/** An object and its previous version, 1.5 MB each at most in etcd. */
const MAX_BODY = 8 * 1024 * 1024;
const PATH_KEY = 'admission:path:';
const USED = 'admission:used:';

export interface AdmissionAnswer {
  allowed: boolean;
  message?: string;
  warnings?: string[];
}

/** Part of the address only the API server knows: others cannot send false requests. */
export function admissionPath(store: GuardStore, cluster: string): string {
  const key = `${PATH_KEY}${cluster}`;
  const known = store.unseal(key);
  if (known) return known;
  const path = `/validate/${randomBytes(24).toString('base64url')}`;
  store.seal(key, path);
  return path;
}

const WORDS = {
  CREATE: ['create', 'apply', 'run', 'expose', 'replace'],
  DELETE: ['delete', 'drain'],
};

/** A person already agreed in a shim of this machine: do not ask twice. Counts once per object. */
function approvedInShim(store: GuardStore, request: AdmissionRequest, resource: string): boolean {
  const since = new Date(Date.now() - SHIM_WINDOW).toISOString();
  for (const entry of store.entries({
    kind: 'decision',
    decisions: ['allow'],
    since,
    limit: 200,
  })) {
    const detail = entry.detail as {
      verb?: string;
      effect?: string;
      resources?: string[];
      facts?: Record<string, string>;
      would?: string;
    } | null;
    if (entry.tool !== 'kubectl' || !detail || detail.would || detail.effect === 'read') continue;
    const verb = detail.verb?.split(' ')[0] ?? '';
    const known =
      request.operation === 'CREATE' || request.operation === 'DELETE'
        ? WORDS[request.operation].includes(verb)
        : !WORDS.DELETE.includes(verb);
    const space = request.namespace && request.kind !== 'namespace' ? request.namespace : '';
    const names = space
      ? [`${resource} (${space})`, ...(detail.facts?.namespace === space ? [resource] : [])]
      : [resource];
    if (!known || !detail.resources?.some((r) => names.includes(r))) continue;
    const key = `${USED}${entry.seq}:${request.operation}:${space}/${resource}`;
    if (store.get(key)) continue;
    store.set(key, String(Date.now()));
    return true;
  }
  return false;
}

export function judgeAdmission(
  guard: Guard,
  cluster: string,
  request: AdmissionRequest,
): AdmissionAnswer {
  const { store } = guard;
  const { policy, version, altered } = activePolicy(store);
  const agent = admissionAgent(policy.admission, request.user);
  // A dry run changes nothing, and Kubernetes forbids side effects for it.
  if (agent === null || request.dryRun) return { allowed: true };

  const call: Classification = classifyAdmission(request);
  const facts: Record<string, string> = {
    cluster,
    ...(request.kind === 'namespace'
      ? { namespace: request.name }
      : request.namespace
        ? { namespace: request.namespace }
        : {}),
    user: request.user,
  };
  // The user is a label for people. Its name must not decide which environment this is.
  const { user: _user, ...where } = facts;
  const target = { ...resolveTarget(policy, where, call.resources), facts };
  const session = `cluster:${cluster}:${request.user}`;
  const project = `cluster:${cluster}`;
  const action = `${call.verb} ${request.namespace ? `${request.namespace}/` : ''}${request.name || '(all)'}`;
  const since = new Date(Date.now() - HOUR).toISOString();
  const verdict = govern(policy, {
    classification: call,
    target,
    agent,
    frozen: store.frozen(),
    recentChanges: { agent: store.changesSince(since, agent), all: store.changesSince(since) },
  });
  const entry: Omit<AuditInput, 'kind'> = {
    actor: agent,
    agent,
    session,
    project,
    tool: call.tool,
    action,
  };
  const detail = {
    effect: call.effect,
    verb: call.verb,
    environment: target.environment,
    facts,
    resources: call.resources,
    source: verdict.source,
    policy: version?.number ?? 0,
    uid: request.uid,
  };
  const record = (decision: 'allow' | 'ask' | 'deny', reason: string, more: object = {}): void => {
    const score = { read: 0, write: 0.4, unknown: 0.7, exposure: 0.9, destructive: 0.9 }[
      call.effect
    ];
    const full = { ...entry, decision, reason, score, detail: { ...detail, ...more } };
    store.append({ kind: 'decision', ...full });
    if (decision !== 'allow')
      guard.alert(decision === 'ask' ? 'approval_needed' : 'blocked', { ...full, ...more });
  };
  const admit = (reason: string, more: object = {}): AdmissionAnswer => {
    record('allow', reason, more);
    store.append({ kind: 'result', ...entry, reason: 'Accepted by the admission control' });
    return { allowed: true };
  };
  if (altered) store.append({ kind: 'error', ...entry, reason: `Governor policy: ${altered}` });

  const stop = store.stopped(session);
  if (stop) {
    const reason = `stopped by ${stop.by}: ${stop.reason}`;
    record('deny', reason);
    return { allowed: false, message: reason };
  }
  if (policy.mode === 'observe' && verdict.source !== 'freeze') {
    if (verdict.decision === 'allow') return admit(verdict.reason);
    const would = `Observed only, would ${verdict.decision === 'deny' ? 'refuse' : 'ask'}: ${verdict.reason}`;
    return { ...admit(would, { would: verdict.decision }), warnings: [`hawkeye: ${would}`] };
  }
  if (verdict.decision === 'deny') {
    record('deny', verdict.reason);
    return { allowed: false, message: `${verdict.reason}. Tell the user, do not work around it` };
  }
  if (verdict.decision === 'allow') return admit(verdict.reason);
  if (approvedInShim(store, request, call.resources[0]!)) {
    record('allow', `Already approved for a command: ${verdict.reason}`);
    return { allowed: true };
  }

  const key = fingerprint('admission', admissionProof(request), project);
  const valid = policy.approvals.validSeconds * 1000;
  const scope = store.consumeApproval(key, session, valid);
  if (scope) return admit(`Approved (${scope}): ${verdict.reason}`);
  const refusedAt = store.refusedAt(key);
  if (refusedAt && Date.now() - refusedAt < policy.approvals.retryAfterSeconds * 1000) {
    record('deny', 'a person already refused this exact request');
    return { allowed: false, message: 'a person already refused this exact request' };
  }
  const people = verdict.twoPeople && approverNames(store, policy).length >= 2 ? 2 : 1;
  const serious = call.effect !== 'write';
  const approval = store.requestApproval({
    fingerprint: key,
    project,
    session,
    agent,
    tool: call.tool,
    action,
    reason: verdict.reason,
    score: serious ? 0.9 : 0.5,
    detail: {
      effect: call.effect,
      environment: target.environment,
      facts,
      resources: call.resources,
      preview: '',
      intent: null,
      people,
      onceOnly: serious,
      confirm: serious ? request.name || target.environment : null,
    },
  });
  record('ask', verdict.reason, { approval, approvalId: approval, people });
  return {
    allowed: false,
    message: `${verdict.reason}. ${people === 2 ? 'Two people' : 'A person'} can allow this exact request with \`hawkeye approve ${approval}\`, then it has to be sent again. Tell the user, do not work around it`,
  };
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new Error('the request is too large to be checked');
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

const same = (a: string, b: string): boolean => {
  const hash = (text: string): Buffer => createHash('sha256').update(text).digest();
  return timingSafeEqual(hash(a), hash(b));
};

export function admissionListener(
  guard: Guard,
  cluster: string,
  log: (text: string) => void,
): RequestListener {
  const path = admissionPath(guard.store, cluster);
  return (req, res) => {
    void (async () => {
      if (req.url === '/healthz') return void res.writeHead(200).end('ok');
      const url = (req.url ?? '').split('?')[0]!;
      if (req.method !== 'POST' || !same(url, path)) return void res.writeHead(404).end();
      let uid = '';
      let answer: AdmissionAnswer;
      try {
        const body = await readBody(req);
        uid = String((body as { request?: { uid?: unknown } } | null)?.request?.uid ?? '');
        const request = readAdmissionReview(body);
        answer = judgeAdmission(guard, cluster, request);
        if (!answer.allowed)
          log(`refused ${request.user}: ${request.operation} ${request.kind}/${request.name}`);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        log(`error, refused: ${reason}`);
        answer = { allowed: false, message: `Hawkeye could not check this request (${reason})` };
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          apiVersion: 'admission.k8s.io/v1',
          kind: 'AdmissionReview',
          response: {
            uid,
            allowed: answer.allowed,
            ...(answer.warnings ? { warnings: answer.warnings.map((w) => w.slice(0, 250)) } : {}),
            ...(answer.message
              ? {
                  status: { code: 403, reason: 'Forbidden', message: `hawkeye: ${answer.message}` },
                }
              : {}),
          },
        }),
      );
    })().catch(() => res.destroy());
  };
}

/** What the cluster must be told. `Fail`: when Hawkeye does not answer, changes are refused. */
export function admissionManifest(options: {
  cluster: string;
  url: string;
  ca: string;
  observe: boolean;
}): object {
  return {
    apiVersion: 'admissionregistration.k8s.io/v1',
    kind: 'ValidatingWebhookConfiguration',
    metadata: { name: 'hawkeye' },
    webhooks: [
      {
        name: 'admission.hawkeye.dev',
        admissionReviewVersions: ['v1'],
        sideEffects: 'NoneOnDryRun',
        timeoutSeconds: 10,
        failurePolicy: options.observe ? 'Ignore' : 'Fail',
        matchPolicy: 'Equivalent',
        clientConfig: { url: options.url, caBundle: Buffer.from(options.ca).toString('base64') },
        rules: [
          {
            apiGroups: ['*'],
            apiVersions: ['*'],
            operations: ['CREATE', 'UPDATE', 'DELETE', 'CONNECT'],
            resources: ['*/*'],
            scope: '*',
          },
        ],
        // Without these, a stopped Hawkeye would also stop the cluster itself.
        matchConditions: [
          {
            name: 'not-the-cluster',
            expression:
              "!(request.userInfo.username.startsWith('system:node:') || request.userInfo.username.startsWith('system:kube-') || request.userInfo.username == 'system:apiserver' || request.userInfo.username.startsWith('system:serviceaccount:kube-system:'))",
          },
          {
            name: 'not-a-heartbeat',
            expression:
              "!(request.resource.resource in ['leases', 'events', 'tokenreviews', 'subjectaccessreviews', 'selfsubjectaccessreviews', 'selfsubjectreviews', 'localsubjectaccessreviews', 'selfsubjectrulesreviews'])",
          },
        ],
      },
    ],
  };
}
