/** Vocabulary of the governor: what a command does, where, and what the policy says about it. */

/**
 * - `read`: looks, changes nothing.
 * - `write`: changes something that can be changed back.
 * - `destructive`: loses data or a running service.
 * - `exposure`: gives access, reveals a secret, opens to the network, or blinds the defenders.
 * - `unknown`: not recognised. Treated like a dangerous action, never like a read.
 */
export type Effect = 'read' | 'write' | 'destructive' | 'exposure' | 'unknown';

/** From harmless to serious. `unknown` sits above `write` because nobody knows. */
export const EFFECTS: readonly Effect[] = ['read', 'write', 'unknown', 'exposure', 'destructive'];

export const worst = (a: Effect, b: Effect): Effect =>
  EFFECTS.indexOf(a) >= EFFECTS.indexOf(b) ? a : b;

export interface Classification {
  tool: string;
  effect: Effect;
  /** For example `delete`, `workspace delete` or `iam create-user`. */
  verb: string;
  /** `kind/name` when known, for example `namespace/production`. */
  resources: string[];
  /** Why this effect, in words a person understands. */
  reasons: string[];
  /** What the command line itself says about where it acts: context, namespace, profile… */
  hints: Record<string, string>;
  /** Files whose content decides the real effect (`kubectl apply -f`). `-` is the standard input. */
  files: string[];
}

export interface Target {
  /** Name of an environment of the policy. */
  environment: string;
  /** True when no pattern matched, and the policy decided for us. */
  assumed: boolean;
  /** What was observed: context, cluster, namespace, account, workspace… */
  facts: Record<string, string>;
}

export type GovernorDecision = 'allow' | 'approve' | 'deny';

export interface GovernorRule {
  name: string;
  tools?: string[];
  effects?: Effect[];
  environments?: string[];
  agents?: string[];
  /** Patterns against `kind/name`. */
  resources?: string[];
  /** Patterns against the verb. */
  verbs?: string[];
  decision: GovernorDecision;
}

export interface AgentLimits {
  tools?: string[];
  environments?: string[];
  effects?: Effect[];
  changesPerHour?: number;
}

export interface GovernorPolicy {
  version: 1;
  /** `observe` records what would have happened and lets everything through. */
  mode: 'observe' | 'enforce';
  /** Patterns by environment. The first environment listed wins when several match. */
  environments: Record<string, string[]>;
  unmatchedEnvironment: string;
  defaults: Record<Effect, GovernorDecision | Record<string, GovernorDecision>>;
  rules: GovernorRule[];
  approvals: {
    /** How long the command waits for an answer. No answer is a refusal. */
    waitSeconds: number;
    /** How long an approval given later stays usable, for the same exact command. */
    validSeconds: number;
    /** After a refusal, the same command is refused without asking again. */
    retryAfterSeconds: number;
    /** Time to change your mind between the approval and a destructive action. */
    delaySeconds: number;
    /** Environments where destructive and exposing actions need two different people. */
    twoPeople: string[];
    /** `team`: a machine that joined a team server does not accept its own answers. */
    from: 'anywhere' | 'team';
  };
  agents: Record<string, AgentLimits>;
  /** `required`: without a passport, an agent can only read. */
  passports: 'optional' | 'required';
  /** For every agent together. `null` for no limit. */
  changesPerHour: number | null;
  slack: { channel: string; approvers: Record<string, string> } | null;
  /** Used by the admission control of a cluster, which only knows the credential of the caller. */
  admission: {
    /** Pattern of a Kubernetes user, then the name of the agent that uses it. */
    agents: Record<string, string>;
    /** Users that are not governed: people, or a deployment system. */
    ignore: string[];
  };
  /** Used by `hawkeye run --contain`, where the system itself limits the agent. */
  contain: {
    /** Hosts the agent may reach. `*.example.com`, or `example.com:8080` for another port. */
    hosts: string[];
    /** What happens for any other host. */
    unlisted: 'deny' | 'approve';
    /** Sent to one host during one run, before it is cut. */
    uploadMB: number;
    /** Hosts without that limit: the model receives the whole conversation at each turn. */
    unmetered: string[];
    /**
     * `host/path` of the model. Hawkeye then reads what goes to these hosts, and code of the project
     * or a key may only go to these addresses. Empty: nothing is read.
     */
    codeOnlyTo: string[];
    /** Folders the agent may change, besides the project and the caches. */
    write: string[];
    /** Files and folders it may not read, besides the usual credentials. */
    secrets: string[];
  };
}

/** Used until a person applies a policy: watches and records, blocks nothing. */
export const DEFAULT_GOVERNOR_POLICY: GovernorPolicy = {
  version: 1,
  mode: 'observe',
  environments: {
    production: ['*prod*', '*prd*', '*live*'],
    staging: [
      '*nonprod*',
      '*non-prod*',
      '*preprod*',
      '*pre-prod*',
      '*staging*',
      '*stage*',
      '*stg*',
    ],
    development: [
      '*dev*',
      '*test*',
      '*sandbox*',
      '*local*',
      'minikube',
      'kind-*',
      'docker-desktop',
      'orbstack',
      'rancher-desktop',
      'k3d-*',
    ],
  },
  unmatchedEnvironment: 'production',
  defaults: {
    read: 'allow',
    write: { production: 'approve', staging: 'allow', development: 'allow' },
    destructive: 'approve',
    exposure: 'approve',
    unknown: 'approve',
  },
  rules: [],
  approvals: {
    waitSeconds: 90,
    validSeconds: 15 * 60,
    retryAfterSeconds: 10 * 60,
    delaySeconds: 0,
    twoPeople: ['production'],
    from: 'anywhere',
  },
  agents: {},
  passports: 'optional',
  changesPerHour: null,
  slack: null,
  admission: { agents: {}, ignore: [] },
  contain: {
    hosts: [
      '*.anthropic.com',
      '*.claude.ai',
      'claude.ai',
      'claude.com',
      '*.claude.com',
      'api.openai.com',
      'chatgpt.com',
      'auth.openai.com',
      'registry.npmjs.org',
      'pypi.org',
      'files.pythonhosted.org',
      'github.com',
      'api.github.com',
      'codeload.github.com',
      '*.githubusercontent.com',
    ],
    unlisted: 'deny',
    uploadMB: 20,
    unmetered: ['api.anthropic.com', 'api.openai.com', 'chatgpt.com'],
    codeOnlyTo: [],
    write: [],
    secrets: [],
  },
};
