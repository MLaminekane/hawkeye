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
  Loading,
  Panel,
  Tag,
} from '../../components/ui';
import { ago, count } from '../../protection';
import { useProtection } from '../../state';
import { duration, filterSessions, STATUS, type SortKey, type StatusFilter } from './list';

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
      {error && <Failure message={error} onRetry={() => void load()} />}
      <Panel
        title="Sessions"
        aside={
          stats && (
            <span className="text-sm text-hawk-text2">
              {count(stats.total_sessions, 'session')}, {count(stats.total_actions, 'action')}, $
              {stats.total_cost_usd.toFixed(2)}
            </span>
          )
        }
      >
        <div className="flex flex-wrap items-center gap-2 border-b border-hawk-border-subtle px-4 py-2.5">
          <input
            type="search"
            aria-label="Search the sessions"
            placeholder="Objective, agent, branch, person or id"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="min-w-48 flex-1 rounded-lg border border-hawk-border bg-hawk-bg px-3 py-1.5 text-sm text-hawk-text placeholder:text-hawk-text3 focus-visible:outline-2 focus-visible:outline-hawk-orange"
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
                className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-hawk-border-subtle px-4 py-2.5 last:border-b-0 hover:bg-hawk-surface2"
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
                    {[session.agent, session.developer, session.git_branch, ago(session.started_at)]
                      .filter(Boolean)
                      .join(', ')}
                  </span>
                </div>
                <span className="text-right text-xs tabular-nums leading-5 text-hawk-text2">
                  <span className="block text-hawk-text">
                    ${session.total_cost_usd.toFixed(2)}, {count(session.total_actions, 'action')}
                  </span>
                  {duration(session)}
                  {session.final_drift_score !== null &&
                    `, on track ${Math.round(session.final_drift_score)}/100`}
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
