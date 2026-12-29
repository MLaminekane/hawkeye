/**
 * What the control room says about this machine: one state, why, since when, what protects, what
 * does not, and one next step. No input or output here, so that every sentence can be tested.
 */

import type { StopOrder } from '@mklamine/hawkeye-core/protection';

/** `partial`: an agent of this machine is checked, and another one is not. */
export type Level = 'protected' | 'partial' | 'frozen' | 'degraded';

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
  approvers: string[];
  pending: number;
  monitor: boolean;
  alerts: number;
  outboxFailing: number;
  honeytokens: number;
  /** Last time a person lifted a freeze or a stop. */
  resumed: string | null;
}

const AGENTS: Record<string, string> = { claude: 'Claude Code', codex: 'Codex' };
export const agentName = (target: string): string => AGENTS[target] ?? target;
const plural = (n: number, one: string, more = `${one}s`): string => `${n} ${n === 1 ? one : more}`;
const list = (values: string[]): string => values.join(', ');

const guarded = (facts: RoomFacts): string[] => [
  ...new Set(facts.hooks.filter((h) => h.guards && !h.problem).map((h) => agentName(h.target))),
];
/** Agents of this machine without a working hook. */
const unguarded = (facts: RoomFacts): string[] => {
  const agents = guarded(facts);
  return [
    ...new Set([...facts.hooks.map((h) => h.target), ...facts.agentsHere].map(agentName)),
  ].filter((name) => !agents.includes(name));
};

export function roomState(facts: RoomFacts): RoomState {
  const { audit, stopped, frozen } = facts;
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
  const agents = guarded(facts);
  if (agents.length === 0) {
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
  const others = unguarded(facts);
  if (others.length > 0)
    return {
      level: 'partial',
      title: `Only some agents are checked: ${list(agents)}`,
      reason: `${list(others)} acts without asking Hawkeye.`,
      since: facts.resumed,
    };
  return {
    level: 'protected',
    title: `Protected: ${list(agents)}`,
    reason: 'Dangerous actions are blocked or wait for a person. See below what is not covered.',
    since: facts.resumed,
  };
}

/** `held`: blocked or asked about. `none`: not even seen. */
export type Cover = 'held' | 'none';

export interface Coverage {
  covers: { id: string; label: string; state: Cover; detail: string }[];
  /** What Hawkeye does not see or cannot stop on this machine, as it is set up now. */
  blind: string[];
}

/** What is really held today. */
export function coverage(facts: RoomFacts): Coverage {
  const agents = guarded(facts);
  const others = unguarded(facts);
  const open = facts.hooks.filter((h) => h.guards && !h.problem && !h.failsClosed);
  const everywhere = guarded({ ...facts, hooks: facts.hooks.filter((h) => h.everywhere) });
  const onlyHere = agents.filter((name) => !everywhere.includes(name));
  return {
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
        id: 'programs',
        label: 'Programs started by an agent',
        state: 'none',
        detail: 'Nothing limits a program once it runs. Use the sandbox of the agent as well.',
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
      'What you type yourself, and agents that are not listed here, are not checked by the hooks.',
      'An attack that looks like ordinary work can pass.',
    ],
  };
}

export function posture(facts: RoomFacts): PostureItem[] {
  const { approvers } = facts;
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
  out.push({
    id: 'approvers',
    label: 'People who approve',
    state: approvers.length === 0 ? 'partial' : 'on',
    detail:
      approvers.length === 0
        ? 'Anyone at a terminal of this account, or signed in here.'
        : `${list(approvers)}.`,
    ...(approvers.length === 0
      ? { gap: 'No personal code: an answer proves an account, not a person.' }
      : {}),
    command: 'hawkeye approvers add <name>',
  });
  out.push({
    id: 'monitor',
    label: 'Monitor',
    state: facts.monitor ? 'on' : 'partial',
    detail: facts.monitor
      ? `Running: it watches the hooks, and retries the alerts.`
      : 'Not running. The hooks still protect; nobody notices if they disappear.',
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
  if (guarded(facts).length === 0)
    return {
      title: 'Install the hooks',
      why: 'Without them, no action of an agent is checked.',
      command: 'hawkeye hooks install',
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
      command: 'hawkeye monitor',
    };
  return {
    title: 'Nothing to do',
    why: 'Come back when an agent asks, or read the report of the week.',
    page: '/journal',
  };
}
