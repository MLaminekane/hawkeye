import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, type SessionComparisonData, type SessionData } from '../../api';
import { Button, Empty, Failure, Head, Loading, Panel, Tag } from '../../components/ui';
import { count, moment } from '../../protection';
import { filterSessions } from '../sessions/list';
import { NOT_MEASURED, costText, shortId, usageSource } from '../sessions/measures';
import { comparable, conditions, METRICS, toCsv, winners, type Condition } from './metrics';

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
      <Head title="Compare sessions">
        The same facts side by side. They only say something about the agents when the sessions had
        the same task in the same project.
      </Head>
      {error && <Failure message={error} onRetry={() => setAttempt(attempt + 1)} />}

      {runs.length > 1 && <Conditions list={conditions(runs)} />}

      {runs.length > 1 && (
        <Panel
          title="Side by side"
          aside={<Button onClick={copy}>{copied ?? 'Copy as CSV'}</Button>}
        >
          <div className="overflow-x-auto">
            <table className="w-full min-w-[36rem] text-sm">
              <thead>
                <tr className="border-b border-hawk-border-subtle align-bottom">
                  <td className="w-36 px-5 py-2.5" />
                  {runs.map((run) => (
                    <th key={run.session.id} scope="col" className="px-5 py-2.5 text-left">
                      <Link
                        to={`/session/${run.session.id}`}
                        className="line-clamp-2 font-medium text-hawk-text hover:underline"
                      >
                        {run.session.objective}
                      </Link>
                      <span className="block text-xs font-normal text-hawk-text2">
                        {[
                          moment(run.session.started_at),
                          run.session.git_branch && `branch ${run.session.git_branch}`,
                          shortId(run.session.id),
                        ]
                          .filter(Boolean)
                          .join(', ')}
                      </span>
                      <span className="block text-xs font-normal text-hawk-text2">
                        {[
                          run.session.agent,
                          run.session.model,
                          run.session.forked_from && `copy of ${shortId(run.session.forked_from)}`,
                        ]
                          .filter(Boolean)
                          .join(', ')}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {METRICS.map((metric) => {
                  const values = runs.map(metric.value);
                  const best = comparable(runs) ? winners(values, metric.best) : [];
                  return (
                    <tr
                      key={metric.id}
                      className="border-b border-hawk-border-subtle last:border-b-0"
                    >
                      <th
                        scope="row"
                        className="w-64 px-5 py-2.5 text-left text-sm font-normal text-hawk-text"
                      >
                        {metric.label}
                        <span className="block text-xs text-hawk-text3">{metric.source}</span>
                      </th>
                      {values.map((value, index) => (
                        <td
                          key={runs[index]!.session.id}
                          className={`px-5 py-2 align-top tabular-nums ${value === null ? 'text-hawk-text2' : best.includes(index) ? 'font-semibold text-hawk-green' : 'text-hawk-text'}`}
                        >
                          {value === null ? NOT_MEASURED : metric.text(value)}
                          {best.includes(index) && (
                            <span className="text-xs font-normal"> best</span>
                          )}
                        </td>
                      ))}
                    </tr>
                  );
                })}
                <tr className="align-top">
                  <th
                    scope="row"
                    className="px-5 py-2 text-left text-sm font-normal text-hawk-text2"
                  >
                    About the cost
                  </th>
                  {runs.map(({ session }) => (
                    <td key={session.id} className="px-5 py-2 text-xs leading-5 text-hawk-text2">
                      {usageSource(session)}
                      {session.usage.last_at && ` Last count: ${moment(session.usage.last_at)}.`}
                      {session.status === 'recording' && ' This session still runs.'}
                    </td>
                  ))}
                </tr>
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
            <div className="border-b border-hawk-border-subtle px-5 py-2.5">
              <input
                type="search"
                aria-label="Search the sessions"
                placeholder="Objective, agent, branch, person or id"
                value={words}
                onChange={(e) => setWords(e.target.value)}
                className="w-full rounded-[10px] border border-hawk-border-subtle bg-hawk-bg px-3 py-2 text-sm text-hawk-text placeholder:text-hawk-text3"
              />
            </div>
            {shown.length === 0 && <Empty title="No session matches" />}
            {shown.map((session) => {
              const chosen = picked.includes(session.id);
              const full = !chosen && picked.length >= MOST;
              return (
                <label
                  key={session.id}
                  className={`flex items-center gap-3 row px-5 py-2.5 ${full ? 'opacity-50' : 'cursor-pointer hover:bg-hawk-surface2'}`}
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
                      {[
                        moment(session.started_at),
                        session.git_branch && `branch ${session.git_branch}`,
                        shortId(session.id),
                        session.agent,
                        session.model,
                        session.status === 'recording' && 'still runs',
                        session.forked_from && 'copy',
                      ]
                        .filter(Boolean)
                        .join(', ')}
                    </span>
                  </span>
                  <span className="text-xs tabular-nums text-hawk-text2">
                    {session.usage.cost_usd === null
                      ? 'Cost not measured'
                      : costText(session.usage.cost_usd)}
                    , {count(session.total_actions, 'action')}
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

const STATES: Record<Condition['state'], { tone: 'good' | 'warn' | 'neutral'; label: string }> = {
  yes: { tone: 'good', label: 'Yes' },
  no: { tone: 'warn', label: 'No' },
  unknown: { tone: 'neutral', label: 'Not known' },
};

/** Said before the numbers: a lower cost means nothing when the work was not the same. */
export function Conditions({ list }: { list: Condition[] }) {
  const lacking = list.filter(({ needed, state }) => needed && state !== 'yes');
  return (
    <Panel title="Can they be compared?">
      <p className="border-b border-hawk-border-subtle px-5 py-3 text-sm text-hawk-text">
        {lacking.length === 0
          ? 'Yes, for what is recorded. The best value of a line is marked.'
          : `Read the numbers one by one: no value is called the best. Lacking: ${lacking
              .map(({ label }) => label.toLowerCase())
              .join(', ')}.`}
      </p>
      <ul>
        {list.map(({ id, label, state, detail }) => (
          <li key={id} className="row flex flex-wrap items-baseline gap-x-4 gap-y-1 px-5 py-2.5">
            <span className="w-24 shrink-0">
              <Tag tone={STATES[state].tone}>{STATES[state].label}</Tag>
            </span>
            <span className="w-44 shrink-0 text-sm font-medium text-hawk-text">{label}</span>
            <span className="min-w-0 flex-1 basis-64 break-words text-sm text-hawk-text2">
              {detail}
            </span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
