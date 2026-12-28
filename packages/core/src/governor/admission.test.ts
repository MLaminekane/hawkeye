import { describe, expect, it } from 'vitest';
import {
  admissionAgent,
  admissionProof,
  classifyAdmission,
  readAdmissionReview,
  readGovernorPolicy,
} from './index.js';

const review = (request: Record<string, unknown>) => ({
  apiVersion: 'admission.k8s.io/v1',
  kind: 'AdmissionReview',
  request: {
    uid: 'u1',
    operation: 'CREATE',
    resource: { group: '', version: 'v1', resource: 'configmaps' },
    kind: { group: '', version: 'v1', kind: 'ConfigMap' },
    namespace: 'web',
    userInfo: { username: 'agent' },
    ...request,
  },
});
const judge = (request: Record<string, unknown>) =>
  classifyAdmission(readAdmissionReview(review(request)));
const resource = (name: string) => ({ group: '', version: 'v1', resource: name });

describe('admission', () => {
  it('refuses to read anything else than a complete review', () => {
    for (const bad of [null, 'x', {}, review({ uid: '' }), review({ operation: 'READ' })])
      expect(() => readAdmissionReview(bad)).toThrow();
  });

  it('says what a request does', () => {
    expect(judge({ object: { metadata: { name: 'a' } } })).toMatchObject({
      effect: 'write',
      resources: ['configmap/a'],
    });
    expect(
      judge({ operation: 'DELETE', resource: resource('namespaces'), name: 'production' }),
    ).toMatchObject({ effect: 'destructive', resources: ['namespace/production'] });
    expect(
      judge({ operation: 'CONNECT', resource: resource('pods'), subResource: 'exec', name: 'a' }),
    ).toMatchObject({ effect: 'unknown', verb: 'connect pod/exec' });
    expect(
      judge({ operation: 'CONNECT', resource: resource('pods'), subResource: 'new' }),
    ).toMatchObject({ effect: 'unknown' });
    expect(judge({ resource: resource('clusterrolebindings') }).effect).toBe('exposure');
    expect(judge({ resource: resource('serviceaccounts'), subResource: 'token' }).effect).toBe(
      'exposure',
    );
    expect(judge({ resource: resource('pods'), subResource: 'eviction' }).effect).toBe(
      'destructive',
    );
    expect(
      judge({
        resource: resource('pods'),
        object: { spec: { containers: [{ securityContext: { privileged: true } }] } },
      }).effect,
    ).toBe('exposure');
  });

  it('sees a scale to zero, from the object or from its scale', () => {
    const scale = { operation: 'UPDATE', object: { spec: { replicas: 0 } } };
    for (const subResource of ['', 'scale'])
      expect(
        judge({
          ...scale,
          resource: resource('deployments'),
          subResource,
          oldObject: { spec: { replicas: 3 } },
        }).effect,
      ).toBe('destructive');
    expect(
      judge({ ...scale, resource: resource('deployments'), oldObject: { spec: { replicas: 0 } } })
        .effect,
    ).toBe('write');
  });

  it('leaves the cluster alone and governs the others', () => {
    const settings = {
      agents: { 'system:serviceaccount:agents:*': 'deploy-bot' },
      ignore: ['lea@example.com'],
    };
    const who = (user: string) => admissionAgent(settings, user);
    expect(who('system:node:n1')).toBeNull();
    expect(who('system:serviceaccount:kube-system:namespace-controller')).toBeNull();
    expect(who('system:serviceaccount:agents:a')).toBe('deploy-bot');
    expect(who('lea@example.com')).toBeNull();
    expect(who('kubernetes-admin')).toBe('user:kubernetes-admin');
    // Names that only look like the cluster.
    expect(who('system:admin')).toBe('user:system:admin');
    expect(who('system:anonymous')).toBe('user:system:anonymous');
    expect(who('system:apiserver2')).toBe('user:system:apiserver2');
    expect(who('')).toBe('user:anonymous');
  });

  it('ties an approval to the content and the user, not to server noise', () => {
    const proof = (request: Record<string, unknown>) =>
      admissionProof(readAdmissionReview(review(request)));
    const object = (more: object, data = '1') => ({ metadata: { name: 'a', ...more }, data });
    const base = proof({ object: object({}) });
    expect(proof({ uid: 'u2', object: object({ resourceVersion: '9', uid: 'x' }) })).toBe(base);
    expect(proof({ object: object({}, '2') })).not.toBe(base);
    expect(proof({ object: object({}), userInfo: { username: 'other' } })).not.toBe(base);
    expect(proof({ object: object({}), namespace: 'other' })).not.toBe(base);
    expect(proof({ object: { metadata: { generateName: 'a-', name: 'a-1' } } })).toBe(
      proof({ object: { metadata: { generateName: 'a-', name: 'a-2' } } }),
    );
  });

  it('checks its settings', () => {
    const read = (admission: unknown) => readGovernorPolicy({ version: 1, admission });
    expect(read({ agents: { bot: 'b' }, ignore: ['lea'] })).toMatchObject({
      errors: [],
      policy: { admission: { agents: { bot: 'b' }, ignore: ['lea'] } },
    });
    expect(read({ agents: { bot: 3 } }).errors).toHaveLength(1);
    expect(read({ users: [] }).errors).toHaveLength(1);
    expect(read({ ignore: ['*'] }).warnings.join()).toContain('only the users');
  });
});
