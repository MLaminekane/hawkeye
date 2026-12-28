import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  classify,
  DEFAULT_GOVERNOR_POLICY,
  govern,
  onlyReads,
  publicKeyText,
  readGovernorPolicy,
  readManifests,
  readPlan,
  resolveTarget,
  verifyJournal,
  writeJournal,
  type GovernorPolicy,
  type GovernorRequest,
} from './index.js';

const where = (facts: Record<string, string>, resources: string[] = []) => {
  const { environment, assumed } = resolveTarget(DEFAULT_GOVERNOR_POLICY, facts, resources);
  return assumed ? `${environment}?` : environment;
};

const enforce: GovernorPolicy = { ...DEFAULT_GOVERNOR_POLICY, mode: 'enforce' };

function decide(
  line: string,
  environment: string,
  policy = enforce,
  more: Partial<GovernorRequest> = {},
) {
  const [tool = '', ...args] = line.split(' ');
  return govern(policy, {
    classification: classify(tool, args),
    target: { environment, assumed: false, facts: {} },
    agent: 'claude-code',
    ...more,
  });
}

describe('resolveTarget', () => {
  it('recognises the usual names', () => {
    expect(where({ context: 'eks-prod-eu' })).toBe('production');
    expect(where({ context: 'preprod-eu' })).toBe('staging');
    expect(where({ context: 'nonprod' })).toBe('staging');
    expect(where({ context: 'kind-demo' })).toBe('development');
    expect(where({ profile: 'acme-dev' })).toBe('development');
  });

  it('treats an unknown place as production', () => {
    expect(where({})).toBe('production?');
    expect(where({ context: 'cluster-7' })).toBe('production?');
  });

  it('keeps the most serious place when several are named', () => {
    expect(where({ context: 'dev-cluster', namespace: 'production' })).toBe('production');
    expect(where({ context: 'kind-demo' }, ['namespace/production'])).toBe('production');
  });

  it('does not trust a name the caller chose to look harmless', () => {
    expect(where({ context: 'cluster-7' }, ['deployment/test-api'])).toBe('production?');
    expect(where({ host: 'db.acme.com', database: 'test' })).toBe('production?');
    expect(where({ workspace: 'default', directory: '/repo/infra/dev' })).toBe('production?');
    expect(where({ workspace: 'staging', directory: '/repo/envs/prod' })).toBe('production');
  });

  it('accepts a directory when a person wrote its path in the policy', () => {
    const policy = structuredClone(DEFAULT_GOVERNOR_POLICY);
    policy.environments.development!.push('*/envs/dev');
    expect(resolveTarget(policy, { directory: '/repo/envs/dev' })).toMatchObject({
      environment: 'development',
      assumed: false,
    });
  });
});

describe('govern', () => {
  it('lets reads through and asks for the rest in production', () => {
    expect(decide('kubectl get pods', 'production').decision).toBe('allow');
    expect(decide('kubectl apply -f a.yaml', 'production').decision).toBe('approve');
    expect(decide('kubectl apply -f a.yaml', 'staging').decision).toBe('allow');
  });

  it('always asks for a destructive, exposing or unknown action, everywhere', () => {
    for (const line of [
      'kubectl delete namespace web',
      'aws iam create-user --user-name x',
      'kubectl frobnicate',
    ])
      for (const place of ['production', 'staging', 'development'])
        expect(decide(line, place).decision).toBe('approve');
    expect(decide('kubectl delete ns web', 'production').twoPeople).toBe(true);
    expect(decide('kubectl delete ns web', 'development').twoPeople).toBe(false);
  });

  it('cannot be told to allow them, even by a policy built by hand', () => {
    const policy: GovernorPolicy = {
      ...enforce,
      defaults: { ...enforce.defaults, destructive: 'allow' },
      rules: [{ name: 'all', decision: 'allow' }],
    };
    expect(decide('terraform destroy', 'development', policy).decision).toBe('approve');
  });

  it('freezes every change and nothing else', () => {
    const frozen = { by: 'lea', reason: 'incident 12' };
    expect(decide('kubectl get pods', 'production', enforce, { frozen }).decision).toBe('allow');
    expect(decide('kubectl apply -f a', 'development', enforce, { frozen })).toMatchObject({
      decision: 'deny',
      source: 'freeze',
    });
  });

  it('applies the limits of an agent', () => {
    const policy: GovernorPolicy = {
      ...enforce,
      agents: { 'claude*': { tools: ['kubectl'], environments: ['staging'], changesPerHour: 2 } },
    };
    expect(decide('aws s3 ls', 'staging', policy).decision).toBe('deny');
    expect(decide('kubectl get pods', 'production', policy).decision).toBe('deny');
    expect(decide('kubectl apply -f a', 'staging', policy).decision).toBe('allow');
    const recentChanges = { agent: 2, all: 2 };
    expect(decide('kubectl apply -f a', 'staging', policy, { recentChanges }).decision).toBe(
      'deny',
    );
    expect(decide('kubectl get pods', 'staging', policy, { recentChanges }).decision).toBe('allow');
  });

  it('asks before the first change in a place this agent does not know', () => {
    const newPlace = 'account 42';
    expect(decide('helm upgrade a b', 'staging', enforce, { newPlace })).toMatchObject({
      decision: 'approve',
      source: 'first time here',
    });
    expect(decide('helm list', 'staging', enforce, { newPlace }).decision).toBe('allow');
  });

  it('uses the first rule that matches', () => {
    const policy: GovernorPolicy = {
      ...enforce,
      rules: [
        { name: 'no database', resources: ['db-*/*'], decision: 'deny' },
        { name: 'api', effects: ['write'], resources: ['deployment/api*'], decision: 'allow' },
      ],
    };
    expect(
      decide('aws rds delete-db-instance --db-instance-identifier main', 'staging', policy)
        .decision,
    ).toBe('deny');
    expect(decide('kubectl scale deploy/api --replicas=3', 'production', policy).decision).toBe(
      'allow',
    );
    // One resource outside the rule is enough to ask.
    expect(
      decide('kubectl scale deploy/api deploy/db --replicas=3', 'production', policy).decision,
    ).toBe('approve');
  });
});

describe('onlyReads', () => {
  const reads = (command: string) => onlyReads(command, { cwd: '/p', home: '/h' });
  it.each([
    'ls -la && cat a.txt | grep x 2>/dev/null',
    'git status',
    'kubectl get pods 2>&1 | head',
    'echo $(date)',
  ])('%s', (command) => expect(reads(command)).toBe(true));
  it.each([
    'echo x > file',
    'rm a',
    'ls; kubectl delete ns web',
    'echo $(rm a)',
    'git -c core.pager=x log',
    'git push',
    'X=1 ls',
    'find . -delete',
    'node -e 1',
    'unknown-tool',
    '',
  ])('not %s', (command) => expect(reads(command)).toBe(false));
});

describe('readGovernorPolicy', () => {
  it('accepts a complete file', () => {
    const { policy, errors } = readGovernorPolicy({
      version: 1,
      mode: 'enforce',
      environments: { live: ['*live*', 123456789012], test: ['*test*'] },
      defaults: { write: { live: 'approve', test: 'allow' } },
      rules: [{ name: 'x', tools: ['helm'], decision: 'deny' }],
      approvals: { waitSeconds: 10, twoPeople: [] },
      agents: { codex: { changesPerHour: 5 } },
      slack: { channel: '#ops', approvers: { U0123456: 'lea' } },
    });
    expect(errors).toEqual([]);
    expect(policy.unmatchedEnvironment).toBe('live');
    expect(policy.environments.live).toContain('123456789012');
    expect(policy.approvals).toMatchObject({ waitSeconds: 10, twoPeople: [], validSeconds: 900 });
  });

  it.each([
    [{}, 'version must be 1'],
    [{ version: 1, mode: 'on' }, 'mode must be'],
    [{ version: 1, rulez: [] }, 'rulez is not a setting'],
    [{ version: 1, defaults: { destructive: 'allow' } }, 'always need a person'],
    [{ version: 1, defaults: { unknown: { production: 'allow' } } }, 'always need a person'],
    [{ version: 1, defaults: { write: 'yes' } }, 'defaults.write must be one of'],
    [{ version: 1, rules: [{ name: 'a', decision: 'allow' }] }, 'must say which effects'],
    [
      { version: 1, rules: [{ name: 'a', effects: ['exposure'], decision: 'allow' }] },
      'always need',
    ],
    [
      { version: 1, rules: [{ name: 'a', environments: ['prd'], decision: 'deny' }] },
      '"prd" is not',
    ],
    [{ version: 1, rules: 'none' }, 'rules must be a list'],
    [{ version: 1, unmatchedEnvironment: 'x' }, 'is not in environments'],
    [{ version: 1, approvals: { waitSeconds: -1 } }, 'must be a number'],
    [{ version: 1, slack: { channel: '#a' } }, 'slack.approvers'],
    ['text', 'must be a list of names'],
  ])('refuses %j', (raw, message) => {
    expect(readGovernorPolicy(raw).errors.join('\n')).toContain(message);
  });

  it('warns about a rule that can never apply', () => {
    const { warnings } = readGovernorPolicy({
      version: 1,
      rules: [
        { name: 'a', tools: ['kubectl'], decision: 'deny' },
        { name: 'b', tools: ['kubectl'], effects: ['write'], decision: 'allow' },
      ],
    });
    expect(warnings.join('\n')).toContain('"b" never applies');
  });
});

describe('readManifests', () => {
  it('sees what a file hides', () => {
    const pod = {
      kind: 'Pod',
      metadata: { name: 'a' },
      spec: { containers: [{ securityContext: { privileged: true } }] },
    };
    expect(readManifests([{ kind: 'ConfigMap', metadata: { name: 'a' } }]).effect).toBe('write');
    expect(readManifests([pod]).effect).toBe('exposure');
    expect(
      readManifests([
        { kind: 'List', items: [{ kind: 'ClusterRoleBinding', metadata: { name: 'x' } }] },
      ]),
    ).toMatchObject({ effect: 'exposure', resources: ['clusterrolebinding/x'] });
    expect(readManifests([{ kind: 'Service', spec: { type: 'LoadBalancer' } }]).effect).toBe(
      'exposure',
    );
    expect(readManifests([{ hello: 1 }]).effect).toBe('unknown');
  });
});

describe('readPlan', () => {
  const change = (address: string, actions: string[], after: unknown = {}) => ({
    address,
    type: address.split('.')[0],
    mode: 'managed',
    change: { actions, after },
  });
  const plan = (...changes: unknown[]) =>
    readPlan({ format_version: '1.2', resource_changes: changes });

  it('tells what a plan does', () => {
    expect(plan().effect).toBe('read');
    expect(plan(change('aws_instance.a', ['no-op'])).effect).toBe('read');
    expect(plan(change('aws_instance.a', ['create'])).effect).toBe('write');
    expect(plan(change('aws_iam_role.a', ['create'])).effect).toBe('exposure');
    expect(
      plan(change('aws_db_instance.a', ['update'], { publicly_accessible: true })).effect,
    ).toBe('exposure');
    expect(plan(change('aws_db_instance.a', ['delete', 'create']))).toMatchObject({
      effect: 'destructive',
      replace: ['aws_db_instance.a'],
    });
    expect(plan(change('aws_x.a', ['explode'])).effect).toBe('unknown');
  });

  it('gives another digest when anything changes', () => {
    const a = plan(change('aws_instance.a', ['create'], { size: 1 })).digest;
    expect(plan(change('aws_instance.a', ['create'], { size: 1 })).digest).toBe(a);
    expect(plan(change('aws_instance.a', ['create'], { size: 2 })).digest).not.toBe(a);
  });

  it('refuses what is not a plan', () => {
    expect(() => readPlan({ hello: 1 })).toThrow('not a Terraform plan');
  });
});

describe('journal files', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const header = { created: '2026-12-28', machine: 'm', source: { ok: true, problem: null } };
  const file = writeJournal(
    [{ seq: 1, action: 'a' }, { seq: 2, action: 'b' }, { seq: 3 }],
    header,
    privateKey,
  );
  const lines = file.trim().split('\n');

  it('verifies', () => {
    expect(verifyJournal(file, publicKeyText(publicKey))).toMatchObject({ ok: true, entries: 3 });
    expect(verifyJournal(writeJournal([], header, privateKey)).ok).toBe(true);
  });

  it('detects a change, a missing line, a cut and another key', () => {
    expect(verifyJournal(file.replace('"b"', '"c"'))).toMatchObject({ ok: false });
    expect(verifyJournal([lines[0], lines[1], lines[3], lines[4]].join('\n')).ok).toBe(false);
    expect(verifyJournal(lines.slice(0, 4).join('\n')).ok).toBe(false);
    expect(verifyJournal(lines.slice(0, 1).join('\n')).ok).toBe(false);
    const other = generateKeyPairSync('ed25519').publicKey;
    expect(verifyJournal(file, publicKeyText(other)).problem).toContain('another key');
    expect(verifyJournal('hello').ok).toBe(false);
  });

  it('detects a file written again with another key', () => {
    const forged = writeJournal([{ seq: 1 }], header, generateKeyPairSync('ed25519').privateKey);
    expect(verifyJournal(forged).ok).toBe(true);
    expect(verifyJournal(forged, publicKeyText(publicKey)).ok).toBe(false);
  });
});
