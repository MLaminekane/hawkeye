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

/** `partial`: something protects, and a whole part of what agents can do is not covered. */
export type Level = 'protected' | 'partial' | 'observing' | 'frozen' | 'degraded';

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
  hooks: {
    target: string;
    /** Installed for every project of this account, not only for this one. */
    everywhere: boolean;
    guards: boolean;
    failsClosed: boolean;
    problem: string | null;
  }[];
  /** Agents used on this machine, with or without a hook. */
  agentsHere: string[];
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
  machine: {
    /** The monitor reads processes, connections and startup files. */
    watching: boolean;
    /** Share of the last 24 hours. `null`: never watched. */
    watched: number | null;
    /** Incidents nobody answered, the most serious first. */
    open: { title: string; urgent: boolean }[];
  };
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
      reason: `${frozen.by}: ${frozen.reason}. Agents can still read files and the web, and run a few read-only commands.`,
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
  if (facts.shims.length === 0)
    return {
      level: 'partial',
      title: `Only the hooks protect: ${list(agents)}`,
      reason:
        'They block dangerous actions in this project. Infrastructure tools are not governed: kubectl, terraform, aws and the others run without preview or approval, whatever the policy says.',
      since,
    };
  return {
    level: 'protected',
    title: `Protected: ${list(agents)}`,
    reason: 'Dangerous actions are blocked or wait for a person. See below what is not covered.',
    since,
  };
}

/** `held`: blocked or asked about. `watched`: written down, never stopped. `none`: not even seen. */
export type Cover = 'held' | 'watched' | 'none';

export interface Coverage {
  /** What the policy does today, in one sentence. */
  mode: string;
  covers: { id: string; label: string; state: Cover; detail: string }[];
  /** What Hawkeye does not see or cannot stop on this machine, as it is set up now. */
  blind: string[];
}

/** What is really held today. An option that is installed but only watches does not count as held. */
export function coverage(facts: RoomFacts): Coverage {
  const { policy, shims, contained, admission } = facts;
  const agents = guarded(facts);
  const enforced = policy.mode === 'enforce' && !policy.altered;
  const governed = shims.filter((s) => s.found).map((s) => s.tool);
  const others = [
    ...new Set(
      [...facts.hooks.map((h) => h.target), ...facts.agentsHere]
        .map(agentName)
        .filter((name) => !agents.includes(name)),
    ),
  ];
  const open = facts.hooks.filter((h) => h.guards && !h.problem && !h.failsClosed);
  const everywhere = guarded({ ...facts, hooks: facts.hooks.filter((h) => h.everywhere) });
  const onlyHere = agents.filter((name) => !everywhere.includes(name));
  const infrastructure: Cover = governed.length === 0 ? 'none' : enforced ? 'held' : 'watched';
  return {
    mode:
      shims.length === 0
        ? 'The policy decides about nothing: no infrastructure tool goes through Hawkeye.'
        : enforced
          ? 'The policy is enforced: it asks and refuses for real.'
          : policy.altered
            ? 'The stored policy was changed: strict defaults apply.'
            : 'The policy only observes: it writes what it would have held, and holds nothing.',
    covers: [
      {
        id: 'actions',
        label: 'Actions of the agents',
        state: agents.length > 0 ? 'held' : 'none',
        detail:
          agents.length > 0
            ? `${list(agents)}: commands, files and tools are checked before they run. What is dangerous is refused or asked about.${onlyHere.length > 0 ? ` ${list(onlyHere)}: only in this project.` : ''}`
            : 'No agent asks Hawkeye before it acts in this project.',
      },
      {
        id: 'infrastructure',
        label: 'Infrastructure commands',
        state: policy.altered && governed.length > 0 ? 'held' : infrastructure,
        detail:
          governed.length === 0
            ? shims.length === 0
              ? 'No tool is governed.'
              : 'The governed tools are not on this machine.'
            : enforced || policy.altered
              ? `${list(governed)}: shown, asked about or refused before they run.`
              : `${list(governed)}: written down, never stopped. ${plural(facts.wouldHold, 'command')} in 7 days would have been held.`,
      },
      {
        id: 'programs',
        label: 'Programs started by an agent',
        state: contained.count > 0 ? 'held' : 'none',
        detail:
          contained.count > 0
            ? `Only in contained sessions: ${contained.count} in 7 days. In the others, nothing limits a program once it runs.`
            : 'No contained session in 7 days: nothing limits a program once it runs.',
      },
      {
        id: 'cluster',
        label: 'Changes sent to a cluster',
        state: admission.count > 0 ? (enforced ? 'held' : 'watched') : 'none',
        detail:
          admission.count > 0
            ? `${plural(admission.count, 'change')} checked by admission control in 7 days.`
            : 'No cluster asked in 7 days.',
      },
      {
        id: 'machine',
        label: 'Other programs of this machine',
        // Never `held`: nothing is stopped here without a person.
        state: facts.machine.watching ? 'watched' : 'none',
        detail: facts.machine.watching
          ? `Programs, connections and startup files are read all the time${facts.machine.watched !== null && facts.machine.watched < 0.99 ? `, ${Math.floor(facts.machine.watched * 100)}% of the last 24 hours` : ''}. What looks wrong is reported, never stopped by itself.`
          : 'Nobody watches. “This machine” can look once, when you ask.',
      },
    ],
    blind: [
      ...(onlyHere.length > 0
        ? [
            `Your other projects: ${list(onlyHere)} is only checked where the hooks are installed. For every project: hawkeye hooks install --scope user`,
          ]
        : []),
      ...(others.length > 0 ? [`${list(others)}: no working hook, so nothing is checked.`] : []),
      ...(open.length > 0
        ? [
            `If the hook itself fails, ${list([...new Set(open.map((h) => agentName(h.target)))])} runs the action anyway.`,
          ]
        : []),
      ...(facts.failMode === 'open'
        ? ['failMode is open: when Hawkeye cannot answer, the action runs.']
        : []),
      ...(shims.length > 0
        ? [
            'A tool called by its full path, or its API called directly, does not meet the governor.',
          ]
        : []),
      'What you type yourself, and agents that are not listed here, are not checked by the hooks.',
      'An attack that looks like ordinary work can pass: see the missed ones in the intrusion tests.',
    ],
  };
}

export interface SetupStep {
  id: string;
  title: string;
  why: string;
  state: 'done' | 'next' | 'later';
  command?: string;
  page?: string;
}

/**
 * From nothing to a policy that blocks, in the order that surprises nobody: watch first, look at
 * what it would have held, know who answers, then enforce. The last step is always a person's.
 */
export function setup(facts: RoomFacts): SetupStep[] {
  const { policy, shims, approvers, wouldHold } = facts;
  const enforced = policy.mode === 'enforce' && !policy.altered;
  const applied = policy.version !== null && !policy.altered;
  const steps: (Omit<SetupStep, 'state'> & { done: boolean })[] = [
    {
      id: 'hooks',
      title: 'Check the agents',
      why: 'Each action of an agent is checked before it runs.',
      done: guarded(facts).length > 0,
      command: 'hawkeye hooks install',
    },
    {
      id: 'shims',
      title: 'Put Hawkeye in front of the infrastructure tools',
      why: 'kubectl, terraform, aws and the others then go through Hawkeye. It starts by observing: nothing is blocked.',
      done: shims.length > 0,
      command: 'hawkeye governor shims install',
    },
    {
      id: 'policy',
      title: 'Name your environments in a first policy',
      why: 'Production is then recognised. Keep mode: observe.',
      done: applied,
      page: '/policy',
    },
    {
      id: 'approvers',
      title: 'Give a code to each person who approves',
      why: 'Without a code, an answer proves an account, not a person.',
      done: approvers.length > 0,
      command: 'hawkeye approvers add <name>',
    },
    {
      id: 'simulate',
      title: 'Look at what it would have held',
      why:
        wouldHold > 0
          ? `${plural(wouldHold, 'command')} in 7 days. In the editor, “Check and simulate” replays the journal against your text.`
          : 'Nothing in 7 days. That can mean a quiet week, or a policy that sees nothing: let the agents work first.',
      done: enforced,
      page: '/activity?show=all&decision=allow',
    },
    {
      id: 'enforce',
      title: 'Decide to enforce',
      why: 'Write mode: enforce, check the effect, then apply. Hawkeye never does it by itself.',
      done: enforced,
      page: '/policy',
    },
  ];
  const next = steps.findIndex((step) => !step.done);
  return steps.map(({ done, ...step }, i) => ({
    ...step,
    state: done ? 'done' : i === next ? 'next' : 'later',
  }));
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
      ? `Running: it watches the hooks${facts.machine.watching ? ' and this machine' : ''}, and retries the alerts.`
      : 'Not running. The hooks still protect; nobody notices if they disappear, or if a program of this machine turns bad.',
    // In a terminal first: a service that stays is another decision.
    command: 'hawkeye monitor',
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
  const urgent = facts.machine.open.filter((i) => i.urgent);
  if (urgent.length > 0)
    return {
      title:
        urgent.length === 1
          ? 'Look at a program or a connection that looks wrong'
          : `Look at ${urgent.length} things that look wrong on this machine`,
      why: `${urgent[0]!.title}. The page says why, and when it is harmless.`,
      page: '/sentinel',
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
  if (facts.approvers.length === 0)
    return {
      title: 'Give yourself an approval code',
      why: 'Any program of this account can answer today. A code is what an agent does not have.',
      command: 'hawkeye approvers add <name>',
    };
  if (policy.mode === 'observe')
    return {
      title: 'Decide if the policy can now block',
      why: `In 7 days it would have held ${plural(facts.wouldHold, 'command')}. Look at them, then set mode: enforce.`,
      page: '/policy',
    };
  if (!facts.monitor)
    return {
      title: 'Start the monitor',
      why: 'It watches this machine, notices when a hook disappears and retries the alerts.',
      command: 'hawkeye monitor',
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
