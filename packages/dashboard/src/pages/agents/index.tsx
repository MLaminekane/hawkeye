import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  api,
  type AgentRow,
  type AgentsData,
  type OverviewData,
  type PassportRow,
} from '../../api';
import {
  Button,
  Code,
  Command,
  ConfirmButton,
  Empty,
  Facts,
  Failure,
  Head,
  INPUT,
  Labelled,
  Loading,
  Panel,
  Tag,
} from '../../components/ui';
import { ago, count, moment } from '../../protection';
import { useLoad, useProtection } from '../../state';
import { costText, scoreText, shortId } from '../sessions/measures';
import { missing, newDraft, standing, startCommand, toPassport } from './passport';

export function AgentsPage() {
  const { can } = useProtection();
  const { data, error, reload } = useLoad(api.agents);
  const overview = useLoad(() => api.overview(1));
  const [creating, setCreating] = useState(false);
  return (
    <>
      <Head
        title="Agents and passports"
        aside={
          can('admin') &&
          !creating && (
            <Button look="primary" onClick={() => setCreating(true)}>
              Send an agent
            </Button>
          )
        }
      >
        A passport says who sent an agent, to do what, with which rights, how much it may spend and
        until when. It is signed, and it can end in one click.
      </Head>
      {error && <Failure message={error} onRetry={() => void reload()} />}
      {!data && !error && (
        <Panel title="Passports">
          <Loading lines={5} />
        </Panel>
      )}
      {data && creating && <NewPassport data={data} onClose={() => setCreating(false)} />}
      {data && <Passports data={data} />}
      {overview.data && <Working data={overview.data} />}
      {data && <Agents list={data.agents} />}
      {data && <Limits data={data} />}
      {overview.data?.team && overview.data.team.length > 0 && (
        <Machines list={overview.data.team} />
      )}
    </>
  );
}

// ── Send an agent ──

function NewPassport({ data, onClose }: { data: AgentsData; onClose: () => void }) {
  const { me, run } = useProtection();
  const [draft, setDraft] = useState(() => newDraft(data.choices));
  const [tried, setTried] = useState(false);
  const [given, setGiven] = useState<{ token: string; id: string; expires: string } | null>(null);
  const set = (patch: Partial<typeof draft>) => setDraft({ ...draft, ...patch });
  const wrong = missing(draft, data.needsCode);
  const toggle = (key: 'environments' | 'effects', name: string) =>
    set({
      [key]: draft[key].includes(name)
        ? draft[key].filter((v) => v !== name)
        : [...draft[key], name],
    });

  if (given)
    return (
      <Panel
        title={`Passport ${given.id} is ready`}
        aside={<Button onClick={onClose}>Done</Button>}
      >
        <div className="space-y-4 px-5 py-4 text-sm text-hawk-text">
          <p>
            Start the agent in a terminal, in its project. The token is shown once: this page cannot
            show it again.
          </p>
          <Command>{startCommand(given.token, false)}</Command>
          <p className="text-hawk-text2">
            On a Mac, the system itself can also keep it away from your credentials and from other
            hosts:
          </p>
          <Command>{startCommand(given.token, true)}</Command>
          <p className="text-hawk-text2">
            Valid until {moment(given.expires)}. Hawkeye does not start agents by itself.
          </p>
        </div>
      </Panel>
    );
  return (
    <Panel title="Send an agent" aside={<Button onClick={onClose}>Cancel</Button>}>
      <form
        className="space-y-4 px-5 py-4"
        onSubmit={(event) => {
          event.preventDefault();
          setTried(true);
          if (wrong.length > 0) return;
          void run(async () => setGiven(await api.issuePassport(toPassport(draft))));
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Labelled label="Name of the agent">
            <input
              autoFocus
              className={INPUT}
              placeholder="deploy-bot"
              value={draft.agent}
              onChange={(e) => set({ agent: e.target.value })}
            />
          </Labelled>
          <Labelled label="Owner" hint="You answer for it, and for those it sends.">
            <input className={INPUT} value={me.name} disabled />
          </Labelled>
          <div className="sm:col-span-2">
            <Labelled label="Mandate">
              <input
                className={INPUT}
                maxLength={500}
                placeholder="Deploy version 2.3 of the shop to development"
                value={draft.mandate}
                onChange={(e) => set({ mandate: e.target.value })}
              />
            </Labelled>
          </div>
          <Labelled
            label="Tools"
            hint={`Governed: ${data.choices.tools.join(', ')}. MCP: mcp__github__*`}
          >
            <input
              className={`${INPUT} font-mono`}
              value={draft.tools}
              onChange={(e) => set({ tools: e.target.value })}
            />
          </Labelled>
          <Labelled label="Model (declared, not verified)">
            <input
              className={INPUT}
              placeholder="Optional"
              value={draft.model}
              onChange={(e) => set({ model: e.target.value })}
            />
          </Labelled>
          <Boxes
            label="Where it may work"
            options={data.choices.environments}
            chosen={draft.environments}
            onToggle={(name) => toggle('environments', name)}
          />
          <Boxes
            label="What it may do"
            options={data.choices.effects}
            chosen={draft.effects}
            onToggle={(name) => toggle('effects', name)}
          />
          <Labelled label="Budget, in dollars" hint="With everything its own sub-agents spend.">
            <input
              className={INPUT}
              type="number"
              min="0"
              step="any"
              value={draft.budget}
              onChange={(e) => set({ budget: e.target.value })}
            />
          </Labelled>
          <Labelled label="Hours before it ends">
            <input
              className={INPUT}
              type="number"
              min="0"
              step="any"
              value={draft.hours}
              onChange={(e) => set({ hours: e.target.value })}
            />
          </Labelled>
          {data.needsCode && (
            <Labelled label="Your approval code">
              <input
                className={INPUT}
                type="password"
                autoComplete="off"
                value={draft.code}
                onChange={(e) => set({ code: e.target.value })}
              />
            </Labelled>
          )}
        </div>
        <p className="text-sm text-hawk-text2">
          Destructive, exposing and unknown commands still wait for a person, even when the passport
          names them.
        </p>
        {tried && wrong.length > 0 && (
          <ul role="alert" className="text-sm text-hawk-red">
            {wrong.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        )}
        <Button type="submit" look="primary">
          Sign the passport
        </Button>
      </form>
    </Panel>
  );
}

function Boxes({
  label,
  options,
  chosen,
  onToggle,
}: {
  label: string;
  options: string[];
  chosen: string[];
  onToggle: (name: string) => void;
}) {
  return (
    <fieldset>
      <legend className="text-xs text-hawk-text2">{label}</legend>
      <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1.5">
        {options.map((name) => (
          <label key={name} className="flex items-center gap-2 text-sm text-hawk-text">
            <input
              type="checkbox"
              className="h-4 w-4 accent-[var(--hawk-orange)]"
              checked={chosen.includes(name)}
              onChange={() => onToggle(name)}
            />
            {name}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

// ── Passports ──

function Passports({ data }: { data: AgentsData }) {
  const [old, setOld] = useState(false);
  const now = data.passports.filter((p) => !p.problem);
  const ended = data.passports.filter((p) => p.problem);
  return (
    <Panel
      title={`Passports (${now.length} valid)`}
      aside={
        ended.length > 0 && (
          <Button onClick={() => setOld(!old)}>
            {old ? 'Hide' : 'Show'} the {count(ended.length, 'ended one')}
          </Button>
        )
      }
    >
      {data.passportsProblem && (
        <p className="px-5 py-3 text-sm text-hawk-red">
          The passports cannot be read: {data.passportsProblem}. Agents that show one are refused.
        </p>
      )}
      {!data.passportsRequired && (
        <p className="border-b border-hawk-border-subtle px-5 py-2.5 text-sm text-hawk-text2">
          Passports are optional today: an agent without one follows the policy only. To make them
          needed, write <Code>passports: required</Code> in the{' '}
          <Link to="/policy" className="underline">
            policy
          </Link>
          .
        </p>
      )}
      {now.length === 0 && !data.passportsProblem && (
        <Empty title="No agent has a passport">
          Choose “Send an agent”, or type <Code>hawkeye passport issue</Code> in a terminal.
        </Empty>
      )}
      {[...now, ...(old ? ended : [])].map((passport) => (
        <PassportCard key={passport.id} passport={passport} />
      ))}
    </Panel>
  );
}

export function PassportCard({ passport }: { passport: PassportRow }) {
  const { can, run } = useProtection();
  const { tone, label } = standing(passport);
  const { budget, spent } = passport;
  return (
    <article aria-label={`Passport of ${passport.agent}`} className="space-y-3 row px-5 py-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold text-hawk-text">{passport.agent}</h3>
        <Tag tone={tone}>{label}</Tag>
        <span className="text-[0.8125rem] text-hawk-text2">{passport.autonomy.title}</span>
        <span className="ml-auto font-mono text-xs text-hawk-text3">{passport.id}</span>
      </div>
      <p className="break-words text-sm text-hawk-text">{passport.mandate}</p>
      <div className="grid gap-4 md:grid-cols-2">
        <Facts
          rows={[
            ['Owner', passport.owner],
            [
              'Sent by',
              passport.chain.length > 1
                ? passport.chain
                    .slice(0, -1)
                    .map((c) => `${c.agent} (${c.id})`)
                    .join(', then ')
                : `${passport.owner}, directly`,
            ],
            ['Ends', moment(passport.expires)],
            ['Model', passport.model && `${passport.model}, declared`],
            ['Ended because', passport.problem],
          ]}
        />
        <Facts
          rows={[
            ['Tools', passport.tools?.join(', ') ?? 'Any'],
            ['Where', passport.environments?.join(', ') ?? 'Anywhere'],
            ['May', passport.effects?.join(', ') ?? 'Anything the policy lets'],
            [
              'Budget',
              budget === undefined ? (
                'No limit'
              ) : (
                <span className="tabular-nums">
                  {costText(spent)} of {costText(budget)} spent,{' '}
                  {costText(Math.max(0, budget - spent))} left
                </span>
              ),
            ],
          ]}
        />
      </div>
      {!passport.problem && can('operator') && (
        <ConfirmButton
          question="End it now, and those that come from it?"
          onConfirm={() => void run(() => api.revokePassport(passport.id))}
        >
          Revoke
        </ConfirmButton>
      )}
    </article>
  );
}

// ── Sessions that work now ──

function Working({ data }: { data: OverviewData }) {
  const { can, run } = useProtection();
  const stopped = new Map(data.stops.map((s) => [s.target, s]));
  // A stopped session can be missing from the active ones.
  const others = data.stops.filter(
    (s) => s.target !== '*' && !data.sessions.some((session) => session.id === s.target),
  );
  const release = (target: string, reason: string) => (
    <span className="flex flex-wrap items-center gap-2 text-sm text-hawk-text">
      <Tag tone="bad">Stopped</Tag> {reason}
      {can('operator') && (
        <Button onClick={() => void run(() => api.resume(target))}>Let it continue</Button>
      )}
    </span>
  );
  return (
    <Panel title={`Working now in this project (${data.sessions.length})`}>
      {data.sessions.length === 0 && others.length === 0 && (
        <Empty title="No agent is working here">
          Sessions appear by themselves once the hooks are installed:{' '}
          <Code>hawkeye hooks install</Code>
        </Empty>
      )}
      <ul>
        {data.sessions.map((session) => (
          <li
            key={session.id}
            className="flex flex-wrap items-center gap-x-4 gap-y-2 row px-5 py-3"
          >
            <span className="min-w-0 flex-1 basis-64">
              <Link
                to={`/session/${session.hawkeyeId}`}
                className="line-clamp-2 text-sm font-medium text-hawk-text hover:underline"
              >
                {session.objective}
              </Link>
              <span className="block text-xs text-hawk-text2">
                {[
                  session.agent,
                  session.branch,
                  `started ${moment(session.startedAt)}`,
                  shortId(session.hawkeyeId),
                ]
                  .filter(Boolean)
                  .join(', ')}
              </span>
              <span className="block text-xs text-hawk-text2">
                Last action {ago(session.lastActivityAt)}.{' '}
                {session.actions !== null && `${count(session.actions, 'action')}. `}Cost,
                estimated: {costText(session.costUsd).toLowerCase()}. On track:{' '}
                {scoreText(session.drift).toLowerCase()}
              </span>
            </span>
            {stopped.has(session.id)
              ? release(session.id, stopped.get(session.id)!.reason)
              : can('operator') && (
                  <ConfirmButton
                    question="Refuse every action of this session?"
                    onConfirm={() => void run(() => api.stop(session.id))}
                  >
                    Stop
                  </ConfirmButton>
                )}
          </li>
        ))}
        {others.map((stop) => (
          <li key={stop.target} className="space-y-1.5 row px-5 py-3">
            <span className="break-all font-mono text-xs text-hawk-text2">{stop.target}</span>
            {release(stop.target, stop.reason)}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

// ── Agents seen ──

function Agents({ list }: { list: AgentRow[] }) {
  return (
    <Panel
      title="Agents seen in the last 30 days"
      aside={<span className="text-xs text-hawk-text2">Counted in the journal</span>}
    >
      {list.length === 0 ? (
        <Empty title="No agent in the journal yet" />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[44rem] text-left text-sm">
            <thead className="text-xs text-hawk-text2">
              <tr>
                {['Agent', 'Autonomy', 'Sessions', 'Allowed', 'Asked', 'Refused', 'Changes'].map(
                  (name) => (
                    <th key={name} scope="col" className="px-5 py-2 font-medium">
                      {name}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {list.map((agent) => (
                <tr key={agent.name} className="border-t border-hawk-border-subtle align-top">
                  <th
                    scope="row"
                    className="whitespace-nowrap px-5 py-2.5 font-medium text-hawk-text"
                  >
                    <Link
                      to={`/activity?show=all&agent=${encodeURIComponent(agent.name)}`}
                      className="hover:underline"
                    >
                      {agent.name}
                    </Link>
                    <span className="block text-xs font-normal text-hawk-text2">
                      {ago(agent.last)}
                    </span>
                  </th>
                  <td className="px-5 py-2.5 text-hawk-text">
                    {agent.autonomy.title}
                    <span className="block text-xs text-hawk-text2">{agent.autonomy.detail}</span>
                  </td>
                  {[agent.sessions, agent.allowed, agent.asked, agent.refused, agent.changes].map(
                    (value, i) => (
                      <td key={i} className="px-5 py-2.5 tabular-nums text-hawk-text">
                        {value.toLocaleString()}
                      </td>
                    ),
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="border-t border-hawk-border-subtle px-5 py-2 text-xs leading-5 text-hawk-text2">
        Autonomy is read from the policy and the passport. L0 reads only, L1 asks before each
        change, L2 makes ordinary changes alone. Nothing goes further: a dangerous command always
        needs a person.
      </p>
    </Panel>
  );
}

// ── Limits ──

function Limits({ data: { budget, needsCode } }: { data: AgentsData }) {
  const then = { deny: 'stops the agent', ask: 'asks a person', warn: 'only warns' }[budget.action];
  const money = (value: number | null) =>
    value === null ? 'No limit' : `$${value.toFixed(2)}, then Hawkeye ${then}`;
  return (
    <Panel title="Limits for every agent">
      <div className="grid gap-4 px-5 py-4 md:grid-cols-2">
        <Facts
          rows={[
            ['Each session', money(budget.perSession)],
            ['Each hour', money(budget.perHour)],
            [
              'Tokens',
              budget.tokens === null
                ? 'No limit'
                : `${budget.tokens.toLocaleString()} per session, then Hawkeye ${then}`,
            ],
          ]}
        />
        <Facts
          rows={[
            [
              'Changes',
              budget.changesPerHour === null
                ? 'No limit on infrastructure'
                : `${budget.changesPerHour} per hour on infrastructure`,
            ],
            ['Data sent', `${budget.uploadMB} MB to one host, in a contained session`],
            ['Cloud bill', 'Not measured: Hawkeye does not read the bill of your provider'],
          ]}
        />
      </div>
      <p className="border-t border-hawk-border-subtle px-5 py-2 text-xs leading-5 text-hawk-text2">
        Money and tokens come from what the agent writes about itself. An agent that writes nothing
        cannot be stopped this way.{' '}
        <Link to="/settings?part=protection" className="underline">
          Change the limits
        </Link>
        {needsCode ? '' : '. No approval code is registered: a click here proves an account only.'}
      </p>
    </Panel>
  );
}

function Machines({ list }: { list: NonNullable<OverviewData['team']> }) {
  return (
    <Panel title={`Machines of the team (${list.length})`}>
      <ul>
        {list.map(({ name, seen, mode, broken }) => (
          <li key={name} className="flex items-center justify-between gap-3 row px-5 py-3">
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium text-hawk-text">{name}</span>
              <span className="text-xs text-hawk-text2">Last contact {ago(seen)}</span>
            </span>
            {broken ? (
              <Tag tone="bad">Log changed</Tag>
            ) : mode === 'enforce' ? (
              <Tag tone="good">Blocks</Tag>
            ) : (
              <Tag tone="warn">Only observes</Tag>
            )}
          </li>
        ))}
      </ul>
    </Panel>
  );
}
