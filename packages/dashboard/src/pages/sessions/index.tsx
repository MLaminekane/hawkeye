import { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, hawkeyeWs, type GlobalStatsData, type SessionData } from '../../api';
import {
  Button,
  Choice,
  Code,
  ConfirmButton,
  Empty,
  Failure,
  Head,
  Loading,
  Panel,
  Tag,
} from '../../components/ui';
import { count, moment } from '../../protection';
import { useProtection } from '../../state';
import {
  costText,
  NOT_MEASURED,
  scoreText,
  shortId,
  tokensText,
  totalsSource,
  usageSource,
} from './measures';
import { duration, filterSessions, STATUS, type SortKey, type StatusFilter } from './list';
import { Working } from './Working';

const STEP = 100;

const SORTS: { value: SortKey; label: string }[] = [
  { value: 'date', label: 'Latest' },
  { value: 'cost', label: 'Cost' },
  { value: 'actions', label: 'Actions' },
  { value: 'drift', label: 'Drifting' },
];

export function SessionsPage() {
  const { can, run } = useProtection();
  const [sessions, setSessions] = useState<SessionData[] | null>(null);
  const [stats, setStats] = useState<GlobalStatsData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [limit, setLimit] = useState(STEP);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [sort, setSort] = useState<SortKey>('date');
  const words = useDeferredValue(search);

  const load = useCallback(async () => {
    try {
      const [list, totals] = await Promise.all([api.listSessions(limit), api.getStats()]);
      setSessions(list);
      setStats(totals);
      setError(null);
    } catch (cause) {
      setError((cause as Error).message);
    }
  }, [limit]);

  useEffect(() => {
    void load();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = hawkeyeWs.subscribe((message) => {
      if (message.type === 'guard') return;
      timer ??= setTimeout(() => {
        timer = null;
        void load();
      }, 2000);
    });
    return () => {
      unsubscribe();
      if (timer) clearTimeout(timer);
    };
  }, [load]);

  const shown = useMemo(
    () => filterSessions(sessions ?? [], { words, status, sort }),
    [sessions, words, status, sort],
  );

  if (!sessions)
    return error ? (
      <Failure message={error} onRetry={() => void load()} />
    ) : (
      <Panel title="Sessions">
        <Loading lines={6} />
      </Panel>
    );

  return (
    <>
      <Head title="Sessions">
        What agents did, step by step. To look back: the decisions are in the activity.
      </Head>
      {error && <Failure message={error} onRetry={() => void load()} />}
      <Working />
      {stats && stats.total_sessions > 0 && <Totals stats={stats} />}
      <Panel title="Recorded sessions">
        <div className="flex flex-wrap items-center gap-2 border-b border-hawk-border-subtle px-5 py-2.5">
          <input
            type="search"
            aria-label="Search the sessions"
            placeholder="Objective, agent, branch, person or id"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="min-w-48 flex-1 rounded-[10px] border border-hawk-border-subtle bg-hawk-bg px-3 py-2 text-sm text-hawk-text placeholder:text-hawk-text3"
          />
          <Choice
            label="Status"
            value={status}
            options={[
              { value: 'all', label: 'All' },
              { value: 'recording', label: 'Active' },
              { value: 'completed', label: 'Finished' },
              { value: 'aborted', label: 'Aborted' },
            ]}
            onChange={setStatus}
          />
          <Choice label="Order" value={sort} options={SORTS} onChange={setSort} />
        </div>

        {sessions.length === 0 ? (
          <Empty title="No session yet">
            Install the hooks with <Code>hawkeye hooks install</Code>, then use Claude Code or Codex
            as usual. Start any other program with <Code>hawkeye record</Code>.
          </Empty>
        ) : (
          shown.length === 0 && <Empty title="No session matches" />
        )}
        <ul>
          {shown.map((session) => {
            const { tone, label } = STATUS[session.status] ?? STATUS.completed!;
            return (
              <li
                key={session.id}
                className="flex flex-wrap items-center gap-x-4 gap-y-2 row px-5 py-2.5 hover:bg-hawk-surface2/60"
              >
                <span className="w-24">
                  <Tag tone={tone}>{label}</Tag>
                </span>
                <div className="min-w-0 flex-1 basis-64">
                  <Link
                    to={`/session/${session.id}`}
                    className="block truncate text-sm font-medium text-hawk-text hover:underline"
                  >
                    {session.objective}
                  </Link>
                  <span className="block truncate text-xs text-hawk-text2">
                    {[
                      session.agent,
                      session.developer,
                      session.git_branch,
                      moment(session.started_at),
                      session.forked_from && 'copy',
                      shortId(session.id),
                    ]
                      .filter((word) => word && word !== 'unknown')
                      .join(', ')}
                  </span>
                </div>
                <span
                  className="text-right text-xs tabular-nums leading-5 text-hawk-text2"
                  title={usageSource(session)}
                >
                  <span className="block text-hawk-text">
                    {session.usage.cost_usd === null
                      ? 'Cost not measured'
                      : costText(session.usage.cost_usd)}
                    , {count(session.total_actions, 'action')}
                  </span>
                  {duration(session)}
                  {session.final_drift_score !== null &&
                    `, on track ${scoreText(session.final_drift_score)}`}
                </span>
                {can('admin') && session.status !== 'recording' && (
                  <ConfirmButton
                    question="Delete its recording?"
                    onConfirm={() =>
                      void run(async () => {
                        await api.deleteSession(session.id);
                        await load();
                      })
                    }
                  >
                    Delete
                  </ConfirmButton>
                )}
              </li>
            );
          })}
        </ul>
        {stats && sessions.length < stats.total_sessions && (
          <div className="p-3 text-center">
            <Button onClick={() => setLimit(limit + STEP)}>Older sessions</Button>
          </div>
        )}
      </Panel>
    </>
  );
}

/** Four numbers, and what they are about. A total of a few sessions must not look like all. */
export function Totals({ stats }: { stats: GlobalStatsData }) {
  const unknown = stats.measured_sessions === 0;
  const tiles: [string, string, string][] = [
    ['Sessions', stats.total_sessions.toLocaleString(), `${stats.active_sessions} active now`],
    [
      'Cost, estimated',
      unknown ? NOT_MEASURED : costText(stats.total_cost_usd),
      `${stats.measured_sessions} of ${stats.total_sessions} sessions`,
    ],
    [
      'Tokens',
      unknown ? NOT_MEASURED : tokensText(stats.total_tokens),
      unknown ? 'No usage was read' : `${tokensText(stats.cached_tokens)} from the cache`,
    ],
    [
      'On track, average',
      scoreText(stats.avg_drift_score),
      stats.scored_sessions === 0
        ? 'No session has a score'
        : `${stats.scored_sessions} of ${stats.total_sessions} sessions`,
    ],
  ];
  return (
    <section aria-label="Totals" className="card px-5 py-4">
      <dl className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {tiles.map(([name, value, about]) => (
          <div key={name}>
            <dt className="text-xs text-hawk-text2">{name}</dt>
            <dd
              className={`text-lg tabular-nums ${value === NOT_MEASURED ? 'text-hawk-text2' : 'font-semibold text-hawk-text'}`}
            >
              {value}
            </dd>
            <dd className="text-xs text-hawk-text2">{about}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-xs leading-5 text-hawk-text2">
        {stats.first_session && `Since ${moment(stats.first_session)}. `}
        {totalsSource(stats)}
      </p>
    </section>
  );
}
