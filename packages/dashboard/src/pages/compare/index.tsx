import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, type SessionComparisonData, type SessionData } from '../../api';
import { Button, Empty, Failure, Loading, Panel } from '../../components/ui';
import { ago, count } from '../../protection';
import { filterSessions } from '../sessions/list';
import { METRICS, toCsv, winners } from './metrics';

/** More columns than this cannot be read side by side. */
const MOST = 4;

export function ComparePage() {
  const [params, setParams] = useSearchParams();
  const picked = (params.get('ids') ?? '').split(',').filter(Boolean).slice(0, MOST);
  const wanted = picked.join(',');
  const [sessions, setSessions] = useState<SessionData[] | null>(null);
  const [runs, setRuns] = useState<SessionComparisonData[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [words, setWords] = useState('');
  const [copied, setCopied] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    api
      .listSessions(200)
      .then((list) => current && setSessions(list))
      .catch((cause: Error) => current && setError(cause.message));
    return () => {
      current = false;
    };
  }, [attempt]);

  useEffect(() => {
    let current = true;
    const ids = wanted.split(',').filter(Boolean);
    (ids.length < 2 ? Promise.resolve([]) : api.compareSessions(ids))
      .then((result) => {
        if (!current) return;
        setRuns(result);
        setError(null);
      })
      .catch((cause: Error) => current && setError(cause.message));
    return () => {
      current = false;
    };
  }, [wanted, attempt]);

  const shown = useMemo(
    () => filterSessions(sessions ?? [], { words, status: 'all', sort: 'date' }).slice(0, 50),
    [sessions, words],
  );

  const toggle = (id: string) => {
    const next = picked.includes(id) ? picked.filter((other) => other !== id) : [...picked, id];
    setParams(next.length > 0 ? { ids: next.join(',') } : {}, { replace: true });
  };

  const copy = () => {
    navigator.clipboard
      .writeText(toCsv(runs))
      .then(() => setCopied('Copied'))
      .catch(() => setCopied('The browser refused to copy'));
    setTimeout(() => setCopied(null), 3000);
  };

  return (
    <>
      {error && <Failure message={error} onRetry={() => setAttempt(attempt + 1)} />}

      {runs.length > 1 && (
        <Panel
          title="Side by side"
          aside={<Button onClick={copy}>{copied ?? 'Copy as CSV'}</Button>}
        >
          <div className="overflow-x-auto">
            <table className="w-full min-w-[36rem] text-sm">
              <thead>
                <tr className="border-b border-hawk-border-subtle align-bottom">
                  <td className="w-36 px-4 py-2.5" />
                  {runs.map((run) => (
                    <th key={run.session.id} scope="col" className="px-4 py-2.5 text-left">
                      <Link
                        to={`/session/${run.session.id}`}
                        className="line-clamp-2 font-medium text-hawk-text hover:underline"
                      >
                        {run.session.objective}
                      </Link>
                      <span className="text-xs font-normal text-hawk-text2">
                        {[run.session.agent, run.session.model].filter(Boolean).join(', ')}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {METRICS.map((metric) => {
                  const values = runs.map(metric.value);
                  const best = winners(values, metric.best);
                  return (
                    <tr
                      key={metric.id}
                      className="border-b border-hawk-border-subtle last:border-b-0"
                    >
                      <th
                        scope="row"
                        className="px-4 py-2 text-left text-sm font-normal text-hawk-text2"
                      >
                        {metric.label}
                      </th>
                      {values.map((value, index) => (
                        <td
                          key={runs[index]!.session.id}
                          className={`px-4 py-2 tabular-nums ${best.includes(index) ? 'font-semibold text-hawk-green' : 'text-hawk-text'}`}
                        >
                          {value === null ? 'Not measured' : metric.text(value)}
                          {best.includes(index) && <span className="sr-only"> (best)</span>}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      <Panel
        title="Choose sessions to compare"
        aside={
          <span className="text-sm text-hawk-text2">
            {picked.length === 0
              ? `2 to ${MOST} sessions`
              : `${count(picked.length, 'session')} chosen`}
          </span>
        }
      >
        {!sessions ? (
          !error && <Loading lines={5} />
        ) : sessions.length < 2 ? (
          <Empty title="Comparing needs two sessions">
            They appear here as soon as Hawkeye has recorded them.
          </Empty>
        ) : (
          <>
            <div className="border-b border-hawk-border-subtle px-4 py-2.5">
              <input
                type="search"
                aria-label="Search the sessions"
                placeholder="Objective, agent, branch, person or id"
                value={words}
                onChange={(e) => setWords(e.target.value)}
                className="w-full rounded-lg border border-hawk-border bg-hawk-bg px-3 py-1.5 text-sm text-hawk-text placeholder:text-hawk-text3 focus-visible:outline-2 focus-visible:outline-hawk-orange"
              />
            </div>
            {shown.length === 0 && <Empty title="No session matches" />}
            {shown.map((session) => {
              const chosen = picked.includes(session.id);
              const full = !chosen && picked.length >= MOST;
              return (
                <label
                  key={session.id}
                  className={`flex items-center gap-3 border-b border-hawk-border-subtle px-4 py-2.5 last:border-b-0 ${full ? 'opacity-50' : 'cursor-pointer hover:bg-hawk-surface2'}`}
                >
                  <input
                    type="checkbox"
                    checked={chosen}
                    disabled={full}
                    onChange={() => toggle(session.id)}
                    className="h-4 w-4 accent-hawk-orange"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-hawk-text">
                      {session.objective}
                    </span>
                    <span className="block truncate text-xs text-hawk-text2">
                      {[session.agent, session.model, session.git_branch, ago(session.started_at)]
                        .filter(Boolean)
                        .join(', ')}
                    </span>
                  </span>
                  <span className="text-xs tabular-nums text-hawk-text2">
                    ${session.total_cost_usd.toFixed(2)}, {count(session.total_actions, 'action')}
                  </span>
                </label>
              );
            })}
          </>
        )}
      </Panel>
    </>
  );
}
