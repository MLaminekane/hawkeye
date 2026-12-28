import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type Approval, type HealthCheck, type Machine, type OverviewData } from '../../api';
import { Entry } from '../../components/Entry';
import {
  Button,
  Choice,
  Code,
  ConfirmButton,
  Empty,
  Failure,
  Loading,
  Panel,
  Tag,
  type Tone,
} from '../../components/ui';
import { ago, categoryName, count, headline, toolName } from '../../protection';
import { useProtection } from '../../state';

const BORDERS: Record<Tone, string> = {
  good: 'border-l-hawk-green',
  warn: 'border-l-hawk-amber',
  bad: 'border-l-hawk-red',
  neutral: 'border-l-hawk-border',
};

export function SecurityPage() {
  const { data, error, reload, days, setDays, everyProject, setEveryProject } = useProtection();

  if (!data)
    return error ? (
      <Failure message={error} onRetry={() => void reload()} />
    ) : (
      <Panel title="Security">
        <Loading lines={5} />
      </Panel>
    );

  return (
    <>
      {error && <Failure message={error} onRetry={() => void reload()} />}
      <Status data={data} />
      {data.approvals.length > 0 && <Approvals list={data.approvals} />}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        {data.team?.length ? (
          <span className="text-sm text-hawk-text2">Every machine</span>
        ) : (
          <Choice
            label="Projects"
            value={everyProject ? 'all' : 'one'}
            options={[
              { value: 'one', label: 'This project' },
              { value: 'all', label: 'Every project' },
            ]}
            onChange={(value) => setEveryProject(value === 'all')}
          />
        )}
        <Choice
          label="Period"
          value={days}
          options={[
            { value: 1, label: '24 hours' },
            { value: 7, label: '7 days' },
            { value: 30, label: '30 days' },
          ]}
          onChange={setDays}
        />
      </div>
      <Counters data={data} />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Recent data={data} showProject={everyProject} />
        <div className="space-y-4">
          {data.team && data.team.length > 0 ? (
            <Machines list={data.team} />
          ) : (
            <Sessions data={data} />
          )}
          <Categories byCategory={data.counts.byCategory} />
          <Health />
        </div>
      </div>
    </>
  );
}

function Status({ data }: { data: OverviewData }) {
  const { tone, title, problems } = headline(data);
  return (
    <section
      className={`rounded-xl border border-l-4 border-hawk-border-subtle bg-hawk-surface px-4 py-3 ${BORDERS[tone]}`}
    >
      <div className="flex flex-wrap items-center gap-3">
        <Tag tone={tone}>{tone === 'good' ? 'On' : tone === 'warn' ? 'Check' : 'Act now'}</Tag>
        <h1 className="text-lg font-semibold text-hawk-text">{title}</h1>
        <span className="truncate font-mono text-xs text-hawk-text3">{data.project}</span>
      </div>
      {problems.length > 0 && (
        <ul className="mt-2 space-y-1.5 text-sm text-hawk-text">
          {problems.map((problem) => (
            <li key={problem.text}>
              {problem.text} {problem.command && <Code>{problem.command}</Code>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const SHOWN = 4;

function Approvals({ list }: { list: Approval[] }) {
  const { can } = useProtection();
  const [all, setAll] = useState(false);
  return (
    <Panel
      title={`Blocked until a person allows it (${list.length})`}
      aside={
        !can('operator') && (
          <span className="text-xs text-hawk-text2">Your role can read, not decide.</span>
        )
      }
    >
      {(all ? list : list.slice(0, SHOWN)).map((item) => (
        <Request key={item.id} item={item} />
      ))}
      {!all && list.length > SHOWN && (
        <div className="px-4 py-2">
          <Button onClick={() => setAll(true)}>Show {list.length - SHOWN} more</Button>
        </div>
      )}
    </Panel>
  );
}

/** Where the command would act and what its dry run showed. */
function Governed({
  detail,
  votes,
}: {
  detail: NonNullable<Approval['detail']>;
  votes: { by: string }[];
}) {
  const facts = Object.entries(detail.facts).map(([name, value]) => `${name} ${value}`);
  return (
    <div className="space-y-2 text-sm text-hawk-text">
      <p className="break-words">
        <span className="font-medium">
          {detail.effect} in {detail.environment}
        </span>
        {facts.length > 0 && <span className="text-hawk-text2"> ({facts.join(', ')})</span>}
      </p>
      {detail.preview && (
        <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words border-l-2 border-hawk-border pl-3 font-mono text-sm text-hawk-text">
          {detail.preview}
        </pre>
      )}
      <p className="text-hawk-text2">
        {detail.intent ? `Declared intent, not verified: ${detail.intent}` : 'No declared intent.'}
        {detail.people > 1 &&
          ` ${detail.people} different people must agree${votes.length > 0 ? `, ${votes.map((v) => v.by).join(', ')} did` : ''}.`}
      </p>
    </div>
  );
}

/** The choices to allow stay closed: reading comes before clicking. */
function Request({ item }: { item: Approval }) {
  const { can, run } = useProtection();
  const [busy, setBusy] = useState(false);
  const [word, setWord] = useState('');
  const { detail } = item;
  const confirmed = !detail?.confirm || word.trim() === detail.confirm;
  const decide = async (approve: boolean, scope?: 'once' | 'session' | 'always') => {
    setBusy(true);
    await run(() => api.decide(item.id, approve, scope, word.trim()));
    setBusy(false);
  };
  return (
    <details className="border-b border-hawk-border-subtle last:border-b-0">
      <summary className="flex cursor-pointer items-start gap-3 px-4 py-2.5 hover:bg-hawk-surface2">
        <span className="min-w-0 flex-1">
          <span className="block truncate font-mono text-sm text-hawk-text">{item.action}</span>
          <span className="block truncate text-sm text-hawk-text2">{item.reason}</span>
        </span>
        <span className="whitespace-nowrap text-xs leading-6 text-hawk-text3">
          {ago(item.created)}
        </span>
        {can('operator') && (
          <span className="text-sm font-medium text-hawk-text underline">Decide</span>
        )}
      </summary>
      <div className="space-y-3 bg-hawk-surface2/50 px-4 py-3">
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-sm text-hawk-text">
          {item.action}
        </pre>
        <p className="text-sm text-hawk-text">{item.reason}</p>
        {detail && <Governed detail={detail} votes={item.votes ?? []} />}
        <p className="text-xs text-hawk-text3">
          {item.agent}, {toolName(item.tool)}, risk {item.score.toFixed(2)},{' '}
          <span className="break-all font-mono">{item.project}</span>
        </p>
        {can('operator') && (
          <>
            {detail?.confirm && (
              <label className="block text-sm text-hawk-text">
                Type <span className="font-mono font-medium">{detail.confirm}</span> to allow it
                <input
                  className="mt-1 block w-full max-w-xs rounded border border-hawk-border bg-hawk-surface px-2 py-1 font-mono text-sm text-hawk-text"
                  value={word}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => setWord(e.target.value)}
                />
              </label>
            )}
            <div className="flex flex-wrap gap-2">
              <Button look="danger" disabled={busy} onClick={() => void decide(false)}>
                Keep it blocked
              </Button>
              <Button disabled={busy || !confirmed} onClick={() => void decide(true)}>
                Allow once
              </Button>
              {!detail?.onceOnly && (
                <>
                  <Button disabled={busy} onClick={() => void decide(true, 'session')}>
                    Allow for this session
                  </Button>
                  <Button disabled={busy} onClick={() => void decide(true, 'always')}>
                    Always allow in this project
                  </Button>
                </>
              )}
            </div>
            <p className="text-xs text-hawk-text2">
              It covers this exact action only.{' '}
              {detail
                ? 'The command goes on by itself if it still waits. Otherwise, tell the agent to try again.'
                : 'Then tell the agent to try again.'}
            </p>
          </>
        )}
      </div>
    </details>
  );
}

function Counters({ data }: { data: OverviewData }) {
  const { denied, asked, injections, allowed } = data.counts;
  const items = [
    { label: 'Blocked', value: denied, to: '/log?show=deny' },
    { label: 'Asked a person', value: asked, to: '/log?show=ask' },
    { label: 'Injections found', value: injections, to: '/log?show=injection' },
    { label: 'Allowed, but noted', value: allowed, to: '/log?show=allow' },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
      {items.map(({ label, value, to }) => (
        <Link
          key={label}
          to={to}
          className="rounded-xl border border-hawk-border-subtle bg-hawk-surface px-4 py-3 hover:border-hawk-border"
        >
          <span className="block text-sm text-hawk-text2">{label}</span>
          <span className="block text-2xl font-semibold text-hawk-text">
            {value.toLocaleString()}
          </span>
        </Link>
      ))}
    </div>
  );
}

function Recent({ data, showProject }: { data: OverviewData; showProject: boolean }) {
  // Routine entries stay in the log: here a person looks for what went wrong.
  const entries = data.recent.filter((e) => e.decision !== 'allow' || e.kind !== 'decision');
  return (
    <Panel
      title="What happened"
      aside={
        <Link to="/log" className="text-sm text-hawk-text2 underline hover:text-hawk-text">
          Full log
        </Link>
      }
    >
      {entries.length > 0 ? (
        entries
          .slice(0, 20)
          .map((entry) => <Entry key={entry.seq} entry={entry} showProject={showProject} />)
      ) : (
        <Empty title="Nothing was blocked in this period">
          To see a decision without running anything:{' '}
          <Code>hawkeye policy test -- cat ~/.ssh/id_rsa</Code>
        </Empty>
      )}
    </Panel>
  );
}

function Machines({ list }: { list: Machine[] }) {
  return (
    <Panel title={`Machines (${list.length})`}>
      <ul>
        {list.map(({ name, seen, mode, broken }) => (
          <li
            key={name}
            className="flex items-center justify-between gap-3 border-b border-hawk-border-subtle px-4 py-3 last:border-b-0"
          >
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

function Sessions({ data }: { data: OverviewData }) {
  const { can, run } = useProtection();
  const stopped = new Map(data.stops.map((s) => [s.target, s]));
  // A stopped session can be missing from the active ones.
  const others = data.stops.filter(
    (s) => s.target !== '*' && !data.sessions.some((session) => session.id === s.target),
  );
  return (
    <Panel title={`Active sessions (${data.sessions.length})`}>
      {data.sessions.length === 0 && others.length === 0 && (
        <Empty title="No agent is working here">
          Sessions appear on their own once the hooks are installed.
        </Empty>
      )}
      <ul>
        {data.sessions.map((session) => (
          <li
            key={session.id}
            className="space-y-1.5 border-b border-hawk-border-subtle px-4 py-3 last:border-b-0"
          >
            <Link
              to={`/session/${session.hawkeyeId}`}
              className="line-clamp-2 text-sm font-medium text-hawk-text hover:underline"
            >
              {session.objective}
            </Link>
            <p className="text-xs text-hawk-text2">
              {ago(session.lastActivityAt)}, ${session.costUsd.toFixed(2)}
              {session.drift !== null && `, on track ${Math.round(session.drift)}/100`}
            </p>
            {stopped.has(session.id) ? (
              <Stopped target={session.id} reason={stopped.get(session.id)!.reason} />
            ) : (
              can('operator') && (
                <ConfirmButton
                  question="Stop this session?"
                  onConfirm={() => void run(() => api.stop(session.id))}
                >
                  Stop
                </ConfirmButton>
              )
            )}
          </li>
        ))}
        {others.map((stop) => (
          <li
            key={stop.target}
            className="border-b border-hawk-border-subtle px-4 py-3 last:border-b-0"
          >
            <span className="font-mono text-xs text-hawk-text2">{stop.target}</span>
            <Stopped target={stop.target} reason={stop.reason} />
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function Stopped({ target, reason }: { target: string; reason: string }) {
  const { can, run } = useProtection();
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm text-hawk-text">
      <Tag tone="bad">Stopped</Tag> {reason}
      {can('operator') && (
        <Button onClick={() => void run(() => api.resume(target))}>Let it continue</Button>
      )}
    </div>
  );
}

function Categories({ byCategory }: { byCategory: Record<string, number> }) {
  const rows = Object.entries(byCategory).sort(([, a], [, b]) => b - a);
  if (rows.length === 0) return null;
  const top = rows[0]![1];
  return (
    <Panel title="Why it stepped in">
      <ul className="space-y-2.5 px-4 py-3">
        {rows.slice(0, 6).map(([id, n]) => (
          <li key={id} className="text-sm">
            <span className="flex justify-between gap-3 text-hawk-text">
              <span>{categoryName(id)}</span>
              <span className="tabular-nums">{n.toLocaleString()}</span>
            </span>
            <span className="mt-1 block h-1.5 rounded-r bg-hawk-surface3">
              <span
                className="block h-full rounded-r bg-hawk-text3"
                style={{ width: `${Math.max(3, (n / top) * 100)}%` }}
              />
            </span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

const STATES = { ok: 'good', warning: 'warn', error: 'bad' } as const;

/** Same checks as `hawkeye doctor`. They read the whole audit log, so only on demand. */
function Health() {
  const [open, setOpen] = useState(false);
  const [checks, setChecks] = useState<HealthCheck[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    if (!open) return;
    let current = true;
    setChecks(null);
    setError(null);
    api
      .health()
      .then((list) => current && setChecks(list))
      .catch((cause: Error) => current && setError(cause.message));
    return () => {
      current = false;
    };
  }, [open, turn]);
  return (
    <Panel
      title="Health"
      aside={
        <Button onClick={() => (open ? setTurn(turn + 1) : setOpen(true))}>
          {open ? 'Check again' : 'Check now'}
        </Button>
      }
    >
      {!open && (
        <p className="px-4 py-3 text-sm text-hawk-text2">
          Tests the hooks, the rules, the audit log and the alerts, like <Code>hawkeye doctor</Code>
          .
        </p>
      )}
      {error && <Empty title={error} />}
      {open && !checks && !error && <Loading />}
      {checks && (
        <ul className="px-4 py-2">
          {checks.map((check, i) => (
            <li key={i} className="flex gap-3 py-1.5 text-sm">
              <span className="w-24 shrink-0">
                <Tag tone={STATES[check.state]}>{check.name}</Tag>
              </span>
              <span className="min-w-0 break-words text-hawk-text2">{check.detail}</span>
            </li>
          ))}
          <li className="pt-1 text-xs text-hawk-text3">
            {count(checks.filter((c) => c.state !== 'ok').length, 'point')} to look at
          </li>
        </ul>
      )}
    </Panel>
  );
}
