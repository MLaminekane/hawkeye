/**
 * What the control room says about this machine: one state, why, since when, what protects, what
 * does not, and one next step. No input or output here, so that every sentence can be tested.
 */

import {
  EFFECTS,
  govern,
  type Effect,
  type GovernorPolicy,
  type Passport,
} from '@mklamine/hawkeye-core/governor';
import type { StopOrder } from '@mklamine/hawkeye-core/protection';

export type Level = 'protected' | 'observing' | 'frozen' | 'degraded';

export interface RoomState {
  level: Level;
  title: string;
  reason: string;
  /** When this state began. `null` when nobody recorded it: the page says so. */
  since: string | null;
}

export type PostureState = 'on' | 'partial' | 'off' | 'problem';

export interface PostureItem {
  id: string;
  label: string;
  state: PostureState;
  /** What it does now, in one sentence. */
  detail: string;
  /** What is not covered, when something is not. */
  gap?: string;
  /** What to do about it: a command for the terminal, or a page. */
  command?: string;
  page?: string;
}

export interface NextStep {
  title: string;
  why: string;
  command?: string;
  page?: string;
}

export interface RoomFacts {
  frozen: StopOrder | null;
  stopped: StopOrder | null;
  audit: { ok: boolean; entries: number; problem: string | null };
  settingsProblem: string | null;
  untrusted: string[];
  failMode: 'closed' | 'open';
  hooks: { target: string; guards: boolean; failsClosed: boolean; problem: string | null }[];
  /** Tools with a shim, and whether the real tool is on this machine. */
  shims: { tool: string; found: boolean }[];
  policy: {
    mode: 'observe' | 'enforce';
    version: number | null;
    by: string | null;
    time: string | null;
    signedBy: string | null;
    altered: string | null;
    twoPeople: string[];
  };
  approvers: string[];
  pending: number;
  /** Contained sessions started during the last seven days. */
  contained: { count: number; last: string | null; supported: boolean };
  /** Changes a cluster asked about during the last seven days. */
  admission: { count: number; last: string | null };
  team:
    | { role: 'server'; machines: number; broken: string[]; last: string | null }
    | { role: 'member'; name: string; last: string | null; problem: string | null }
    | null;
  monitor: boolean;
  alerts: number;
  outboxFailing: number;
  honeytokens: number;
  inventoryAccepted: boolean;
  /** Commands let through during the last seven days that the policy would have held. */
  wouldHold: number;
  /** Last time a person lifted a freeze or a stop. */
  resumed: string | null;
}

const AGENTS: Record<string, string> = { claude: 'Claude Code', codex: 'Codex' };
export const agentName = (target: string): string => AGENTS[target] ?? target;
const plural = (n: number, one: string, more = `${one}s`): string => `${n} ${n === 1 ? one : more}`;
const list = (values: string[]): string => values.join(', ');
const latest = (...times: (string | null)[]): string | null =>
  times
    .filter((t) => t !== null)
    .sort()
    .at(-1) ?? null;

const guarded = (facts: RoomFacts): string[] => [
  ...new Set(facts.hooks.filter((h) => h.guards && !h.problem).map((h) => agentName(h.target))),
];

export function roomState(facts: RoomFacts): RoomState {
  const { policy, audit, stopped, frozen, team } = facts;
  if (!audit.ok)
    return {
      level: 'degraded',
      title: 'The journal was changed from outside',
      reason: `${audit.problem ?? 'It no longer matches'}. What it says cannot be relied on.`,
      since: null,
    };
  if (stopped)
    return {
      level: 'frozen',
      title: 'Every agent is stopped',
      reason: `${stopped.by}: ${stopped.reason}`,
      since: stopped.time,
    };
  if (frozen)
    return {
      level: 'frozen',
      title: 'Every change is frozen',
      reason: `${frozen.by}: ${frozen.reason}. Agents can still read.`,
      since: frozen.time,
    };
  if (policy.altered)
    return {
      level: 'degraded',
      title: 'The policy was changed behind your back',
      reason: `${policy.altered}. Strict defaults apply until a person applies a policy again.`,
      since: null,
    };
  const agents = guarded(facts);
  const server = team?.role === 'server';
  if (agents.length === 0 && !server) {
    const problem = facts.hooks.find((h) => h.problem)?.problem;
    return {
      level: 'degraded',
      title: 'No agent is checked in this project',
      reason: problem ?? 'No hook is installed: agents act without asking Hawkeye.',
      since: null,
    };
  }
  if (facts.settingsProblem)
    return {
      level: 'degraded',
      title: 'Your own rules cannot be read',
      reason: `${facts.settingsProblem}. Only the built-in protections apply.`,
      since: null,
    };
  const since = latest(policy.time, facts.resumed);
  if (server) {
    if (team.broken.length > 0)
      return {
        level: 'degraded',
        title: `The log of ${list(team.broken)} was changed`,
        reason: 'It no longer matches what that machine sent before.',
        since: null,
      };
    return {
      level: policy.mode === 'enforce' ? 'protected' : 'observing',
      title: `Following ${plural(team.machines, 'machine')}`,
      reason:
        policy.mode === 'enforce'
          ? 'Their dangerous commands wait for a person here.'
          : 'The policy they receive only observes.',
      since,
    };
  }
  if (facts.shims.length > 0 && policy.mode === 'observe')
    return {
      level: 'observing',
      title: 'Infrastructure commands are only observed',
      reason: `${list(agents)}: dangerous actions are blocked by the hooks. ${list(facts.shims.map((s) => s.tool))}: recorded, never blocked.`,
      since,
    };
  return {
    level: 'protected',
    title: `Protected: ${list(agents)}`,
    reason:
      facts.shims.length > 0
        ? 'Dangerous actions are blocked or wait for a person.'
        : 'The hooks block dangerous actions. Infrastructure tools are not governed.',
    since,
  };
}

export function posture(facts: RoomFacts): PostureItem[] {
  const { policy, shims, approvers, contained, admission, team } = facts;
  const out: PostureItem[] = [];
  const agents = guarded(facts);
  const broken = facts.hooks.find((h) => h.problem);
  const open = facts.hooks.filter((h) => h.guards && !h.failsClosed);
  out.push(
    broken
      ? {
          id: 'hooks',
          label: 'Agents checked',
          state: 'problem',
          detail: `${agentName(broken.target)}: ${broken.problem}`,
          command: 'hawkeye hooks install',
        }
      : agents.length === 0
        ? {
            id: 'hooks',
            label: 'Agents checked',
            state: 'off',
            detail: 'No agent asks Hawkeye before it acts.',
            command: 'hawkeye hooks install',
          }
        : {
            id: 'hooks',
            label: 'Agents checked',
            state: open.length > 0 || facts.failMode === 'open' ? 'partial' : 'on',
            detail: `${list(agents)}: each action is checked before it runs.`,
            ...(open.length > 0
              ? {
                  gap: `If the hook itself fails, ${list(open.map((h) => agentName(h.target)))} runs the action anyway.`,
                }
              : facts.failMode === 'open'
                ? { gap: 'failMode is open: actions go through when Hawkeye cannot answer.' }
                : {}),
          },
  );
  const missing = shims.filter((s) => !s.found).map((s) => s.tool);
  out.push(
    shims.length === 0
      ? {
          id: 'governor',
          label: 'Infrastructure governor',
          state: 'off',
          detail: 'kubectl, terraform, aws and the others run without preview or approval.',
          command: 'hawkeye governor shims install',
        }
      : {
          id: 'governor',
          label: 'Infrastructure governor',
          state: policy.altered ? 'problem' : policy.mode === 'enforce' ? 'on' : 'partial',
          detail: `${list(shims.filter((s) => s.found).map((s) => s.tool)) || 'No governed tool is installed on this machine'}${policy.mode === 'enforce' ? ': blocks and asks.' : ': watches only.'}`,
          ...(policy.mode === 'observe'
            ? {
                gap: `${plural(facts.wouldHold, 'command')} went through in 7 days that the policy would have held.`,
                page: '/policy',
              }
            : missing.length > 0
              ? { gap: `Not on this machine: ${list(missing)}.` }
              : {}),
        },
  );
  out.push({
    id: 'policy',
    label: 'Policy in force',
    state: policy.altered ? 'problem' : policy.version === null ? 'partial' : 'on',
    detail:
      policy.version === null
        ? 'The built-in one, which only observes. No person applied a policy yet.'
        : `Version ${policy.version}, ${policy.mode === 'enforce' ? 'enforced' : 'observing'}, applied by ${policy.by}. ${policy.signedBy ? `Signed by ${policy.signedBy}.` : 'Sealed on this machine, not signed by another one.'}`,
    page: '/policy',
  });
  const two = policy.twoPeople.length > 0;
  out.push({
    id: 'approvers',
    label: 'People who approve',
    state: approvers.length === 0 ? 'partial' : two && approvers.length < 2 ? 'partial' : 'on',
    detail:
      approvers.length === 0
        ? 'Anyone at a terminal of this account, or signed in here.'
        : `${list(approvers)}.`,
    ...(approvers.length === 0
      ? { gap: 'No personal code: an answer proves an account, not a person.' }
      : two && approvers.length < 2
        ? {
            gap: `Two people are wanted in ${list(policy.twoPeople)}, and only one is registered: one answer is enough today.`,
          }
        : {}),
    command: 'hawkeye approvers add <name>',
  });
  out.push({
    id: 'contained',
    label: 'Contained sessions',
    state: contained.count > 0 ? 'on' : 'off',
    detail:
      contained.count > 0
        ? `${plural(contained.count, 'session')} started in 7 days with the system itself as a limit.`
        : contained.supported
          ? 'None in 7 days. A compiled program started by an agent is not seen.'
          : 'Not available on this system: macOS only in this version.',
    ...(contained.supported ? { command: 'hawkeye run --contain -- claude' } : {}),
  });
  out.push({
    id: 'admission',
    label: 'Kubernetes admission',
    state: admission.count > 0 ? 'on' : 'off',
    detail:
      admission.count > 0
        ? `${plural(admission.count, 'change')} checked in 7 days.`
        : 'No cluster asked in 7 days. A cluster called without kubectl is not covered.',
    command: 'hawkeye admission --help',
  });
  out.push(
    team === null
      ? {
          id: 'team',
          label: 'Team server',
          state: 'off',
          detail: 'Not used. The journal has no copy on another machine.',
          command: 'hawkeye team --help',
        }
      : team.role === 'server'
        ? {
            id: 'team',
            label: 'Team server',
            state: team.broken.length > 0 ? 'problem' : 'on',
            detail: `This machine is the server of ${plural(team.machines, 'machine')}.`,
          }
        : {
            id: 'team',
            label: 'Team server',
            state: team.problem ? 'problem' : 'on',
            detail: team.problem
              ? `${team.name}: ${team.problem}`
              : `Joined ${team.name}, which keeps a copy of the journal.`,
          },
  );
  out.push({
    id: 'monitor',
    label: 'Monitor',
    state: facts.monitor ? 'on' : 'partial',
    detail: facts.monitor
      ? 'Running: it watches the hooks and retries the alerts.'
      : 'Not running. The hooks still protect; nobody notices if they disappear.',
    command: 'hawkeye service install',
  });
  out.push({
    id: 'alerts',
    label: 'Alerts',
    state: facts.outboxFailing > 0 ? 'problem' : facts.alerts > 0 ? 'on' : 'off',
    detail:
      facts.outboxFailing > 0
        ? `${plural(facts.outboxFailing, 'message')} could not be sent yet.`
        : facts.alerts > 0
          ? `${plural(facts.alerts, 'address', 'addresses')} configured.`
          : 'Nobody is told outside of this page.',
    page: '/settings?part=notifications',
  });
  out.push({
    id: 'honeytokens',
    label: 'Honeytokens',
    state: facts.honeytokens > 0 ? 'on' : 'off',
    detail:
      facts.honeytokens > 0
        ? `${plural(facts.honeytokens, 'fake credential')} in place: whoever reads one is stopped.`
        : 'No trap for an agent that collects credentials.',
    command: 'hawkeye honeytokens plant',
  });
  return out;
}

/** One step only, the most useful one. A list of ten is a list nobody reads. */
export function nextStep(facts: RoomFacts): NextStep {
  const { policy } = facts;
  if (!facts.audit.ok)
    return {
      title: 'Find out who changed the journal',
      why: 'Somebody with access to this account rewrote it. Export what is left before anything else.',
      page: '/journal',
    };
  if (facts.pending > 0)
    return {
      title: `Answer ${plural(facts.pending, 'request')}`,
      why: 'An agent waits for a person. Without an answer, its action is refused.',
      page: '/approvals',
    };
  if (facts.stopped || facts.frozen)
    return {
      title: 'Decide whether agents can work again',
      why: 'Check in the activity what happened just before, then lift the block.',
      page: '/activity',
    };
  if (guarded(facts).length === 0 && facts.team?.role !== 'server')
    return {
      title: 'Install the hooks',
      why: 'Without them, no action of an agent is checked.',
      command: 'hawkeye hooks install',
    };
  if (policy.altered)
    return {
      title: 'Apply your policy again',
      why: 'The stored one no longer matches its seal.',
      page: '/policy',
    };
  if (facts.settingsProblem)
    return {
      title: 'Repair your settings file',
      why: facts.settingsProblem,
      command: 'hawkeye doctor',
    };
  if (facts.untrusted.length > 0)
    return {
      title: 'Accept or remove settings of this project',
      why: `They would lower the protection, so they are ignored: ${list(facts.untrusted)}.`,
      command: 'hawkeye policy trust',
    };
  if (facts.shims.length === 0)
    return {
      title: 'Govern your infrastructure tools',
      why: 'kubectl, terraform and aws then show what they would change before they run. It starts by observing: nothing is blocked.',
      command: 'hawkeye governor shims install',
    };
  if (policy.version === null)
    return {
      title: 'Apply a first policy',
      why: 'Name your environments, so that production is recognised.',
      page: '/policy',
    };
  if (policy.mode === 'observe')
    return {
      title: 'Decide if the policy can now block',
      why: `In 7 days it would have held ${plural(facts.wouldHold, 'command')}. Look at them, then set mode: enforce.`,
      page: '/policy',
    };
  if (facts.approvers.length === 0)
    return {
      title: 'Give yourself an approval code',
      why: 'Any program of this account can answer today. A code is what an agent does not have.',
      command: 'hawkeye approvers add <name>',
    };
  if (!facts.monitor)
    return {
      title: 'Start the monitor',
      why: 'It notices when a hook disappears and retries the alerts.',
      command: 'hawkeye service install',
    };
  if (facts.alerts === 0)
    return {
      title: 'Choose where alerts go',
      why: 'A request nobody sees is refused when its time is over.',
      page: '/settings?part=notifications',
    };
  if (!facts.inventoryAccepted)
    return {
      title: 'Record the normal state of this machine',
      why: 'Later changes of ports, MCP servers and startup items then stand out.',
      page: '/sentinel',
    };
  return {
    title: 'Nothing to do',
    why: 'Come back when an agent asks, or read the report of the week.',
    page: '/journal',
  };
}

// ── Autonomy ──

export interface Autonomy {
  /** `null`: nothing limits the agent, so no level would be true. */
  level: 0 | 1 | 2 | null;
  title: string;
  detail: string;
}

/**
 * Read from the policy and the passport, never declared. There is no level above 2: a destructive,
 * exposing or unknown command always needs a person, whatever the policy says.
 */
export function autonomy(
  policy: GovernorPolicy,
  agent: string,
  passport: Passport | null = null,
): Autonomy {
  if (policy.mode === 'observe')
    return {
      level: null,
      title: 'Not limited',
      detail: 'The policy only observes: infrastructure commands are recorded, never held.',
    };
  const decide = (effect: Effect, environment: string) =>
    govern(policy, {
      classification: {
        tool: passport?.tools?.[0] ?? 'kubectl',
        effect,
        verb: '',
        resources: [],
        reasons: [],
        hints: {},
        files: [],
      },
      target: { environment, assumed: false, facts: {} },
      agent,
      passport,
    }).decision;
  const places = Object.keys(policy.environments);
  const alone = places.filter((place) => decide('write', place) === 'allow');
  const asks = places.some((place) =>
    EFFECTS.some((e) => e !== 'read' && decide(e, place) === 'approve'),
  );
  if (alone.length > 0)
    return {
      level: 2,
      title: 'L2, ordinary changes alone',
      detail: `Changes by itself in ${list(alone)}. Dangerous commands wait for a person.`,
    };
  if (asks)
    return {
      level: 1,
      title: 'L1, asks before each change',
      detail: 'Reads by itself. Every change waits for a person.',
    };
  return { level: 0, title: 'L0, reads only', detail: 'Every change is refused.' };
}
