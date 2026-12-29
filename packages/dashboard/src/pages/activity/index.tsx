import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, type AuditEntry } from '../../api';
import { Entry } from '../../components/Entry';
import {
  Button,
  Choice,
  Empty,
  Failure,
  Head,
  INPUT,
  Labelled,
  Loading,
  Panel,
} from '../../components/ui';
import { categoryName, toolName } from '../../protection';
import { useLoad } from '../../state';
import { readFilter, SHOW } from './filters';

const PAGE = 50;

export function ActivityPage() {
  const [params, setParams] = useSearchParams();
  const { show, query } = readFilter(params);
  const key = JSON.stringify(query);
  // Older pages, read once: what is written there does not change.
  const [older, setOlder] = useState<{ key: string; entries: AuditEntry[]; more: boolean } | null>(
    null,
  );
  const [problem, setProblem] = useState<string | null>(null);
  const { data, error, reload } = useLoad(() => api.activity({ ...query, limit: PAGE }), key);
  const extra = older?.key === key ? older : null;
  const first = data?.entries ?? [];
  const known = new Set(first.map((e) => e.seq));
  const entries = [...first, ...(extra?.entries ?? []).filter((e) => !known.has(e.seq))];
  const more = extra ? extra.more : (data?.more ?? false);

  const change = (name: string, value: string) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (value) next.set(name, value);
        else next.delete(name);
        return next;
      },
      { replace: true },
    );
  const [words, setWords] = useState(params.get('q') ?? '');
  useEffect(() => {
    if (words === (params.get('q') ?? '')) return;
    const timer = setTimeout(() => change('q', words.trim()), 300);
    return () => clearTimeout(timer);
  });

  const next = async () => {
    try {
      const page = await api.activity({ ...query, limit: PAGE, before: entries.at(-1)?.seq });
      setOlder({ key, entries: [...(extra?.entries ?? []), ...page.entries], more: page.more });
      setProblem(null);
    } catch (cause) {
      setProblem((cause as Error).message);
    }
  };

  const chosen = ['session', 'rule'].filter((name) => params.get(name));
  return (
    <>
      <Head title="Activity">
        What agents tried, what decided, and what happened next. New lines arrive by themselves.
      </Head>
      {(error ?? problem) && (
        <Failure message={(error ?? problem)!} onRetry={() => void reload()} />
      )}
      {!query.session && <Week />}
      <Panel title="Journal of decisions">
        <div className="space-y-3 border-b border-hawk-border-subtle px-4 py-3">
          <Choice
            label="Show"
            value={show}
            options={Object.entries(SHOW).map(([value, { label }]) => ({ value, label }))}
            onChange={(value) => change('show', value)}
          />
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Labelled label="Words">
              <input
                type="search"
                className={INPUT}
                placeholder="Command, file, host, person"
                value={words}
                onChange={(event) => setWords(event.target.value)}
              />
            </Labelled>
            <Pick
              label="Agent"
              value={params.get('agent') ?? ''}
              options={(data?.facets.agents ?? []).map((v) => [v, v])}
              onChange={(value) => change('agent', value)}
            />
            <Pick
              label="Tool"
              value={params.get('tool') ?? ''}
              options={(data?.facets.tools ?? []).map((v) => [v, toolName(v)])}
              onChange={(value) => change('tool', value)}
            />
            <Pick
              label="Risk"
              value={params.get('risk') ?? ''}
              options={[
                ['0.5', 'Medium and high'],
                ['0.85', 'High only'],
              ]}
              onChange={(value) => change('risk', value)}
            />
          </div>
          {chosen.map((name) => (
            <Button key={name} onClick={() => change(name, '')}>
              {name === 'session' ? 'Session' : 'Rule'} {params.get(name)!.slice(0, 40)}{' '}
              <span aria-hidden="true">✕</span>
              <span className="sr-only">Remove this filter</span>
            </Button>
          ))}
        </div>
        {!data && !error && <Loading lines={6} />}
        {data && entries.length === 0 && (
          <Empty title="No entry matches">
            Choose another filter. Plain actions without any risk are kept with their session, not
            here.
          </Empty>
        )}
        {entries.map((entry) => (
          <Entry key={entry.seq} entry={entry} />
        ))}
        {more && (
          <div className="p-3 text-center">
            <Button onClick={() => void next()}>Older entries</Button>
          </div>
        )}
      </Panel>
    </>
  );
}

/** How often it stepped in, and why. Counted in the journal, for every project. */
function Week() {
  const { data } = useLoad(() => api.overview(7, 'all'));
  if (!data) return null;
  const { denied, asked, injections, allowed, byCategory } = data.counts;
  const reasons = Object.entries(byCategory)
    .sort(([, a], [, b]) => b - a)
    .slice(0, 4);
  return (
    <p className="text-sm leading-6 text-hawk-text">
      <span className="text-hawk-text2">In 7 days: </span>
      <span className="tabular-nums">
        {denied.toLocaleString()} blocked, {asked.toLocaleString()} asked,{' '}
        {injections.toLocaleString()} injections reported, {allowed.toLocaleString()} allowed and
        noted.
      </span>
      {reasons.length > 0 && (
        <>
          <span className="text-hawk-text2"> Mostly about </span>
          {reasons.map(([id, times], i) => (
            <span key={id}>
              {i > 0 && ', '}
              <Link to={`/activity?rule=${encodeURIComponent(id)}`} className="underline">
                {categoryName(id).toLowerCase()}
              </Link>{' '}
              ({times.toLocaleString()})
            </span>
          ))}
          .
        </>
      )}
    </p>
  );
}

function Pick({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: string[][];
  onChange: (value: string) => void;
}) {
  return (
    <Labelled label={label}>
      <select className={INPUT} value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">Any</option>
        {/* A link can name a value that is not recent enough to be listed. */}
        {value && !options.some(([v]) => v === value) && <option value={value}>{value}</option>}
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </Labelled>
  );
}
