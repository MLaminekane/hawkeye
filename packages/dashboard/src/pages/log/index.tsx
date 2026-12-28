import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, type AuditEntry, type AuditQuery } from '../../api';
import { Entry } from '../../components/Entry';
import { Button, Choice, Code, Empty, Failure, Loading, Panel } from '../../components/ui';
import { useProtection } from '../../state';

const PAGE = 100;

const FILTERS: Record<string, { label: string; query: AuditQuery }> = {
  important: { label: 'Blocked and asked', query: { decision: 'deny,ask' } },
  deny: { label: 'Blocked', query: { decision: 'deny' } },
  ask: { label: 'Asked', query: { decision: 'ask' } },
  injection: { label: 'Injections', query: { kind: 'injection' } },
  allow: { label: 'Allowed', query: { kind: 'decision', decision: 'allow' } },
  approval: { label: 'Approvals', query: { kind: 'approval' } },
  all: { label: 'Everything', query: {} },
};

export function LogPage() {
  const { data } = useProtection();
  const [params, setParams] = useSearchParams();
  const session = params.get('session') ?? undefined;
  const show = params.get('show') ?? (session ? 'all' : 'important');
  const every = params.get('scope') === 'all';
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const turn = useRef(0);

  const load = useCallback(
    async (before?: number) => {
      const mine = ++turn.current;
      try {
        const page = await api.audit({
          ...(FILTERS[show] ?? FILTERS.all!).query,
          session,
          before,
          limit: PAGE,
          scope: every ? 'all' : undefined,
        });
        if (mine !== turn.current) return;
        setEntries((known) => (before ? [...(known ?? []), ...page] : page));
        setMore(page.length === PAGE);
        setError(null);
      } catch (cause) {
        if (mine === turn.current) setError(cause instanceof Error ? cause.message : String(cause));
      }
    },
    [show, session, every],
  );

  useEffect(() => {
    setEntries(null);
    void load();
  }, [load]);

  const change = (key: string, value: string | null) =>
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (value === null) next.delete(key);
      else next.set(key, value);
      return next;
    });

  // Entries that arrive while someone reads would move the page: they ask for them.
  const newest = data?.recent[0]?.seq ?? 0;
  const [seen, setSeen] = useState(0);
  useEffect(() => {
    if (seen === 0 && newest > 0) setSeen(newest);
  }, [newest, seen]);

  return (
    <Panel
      title="Audit log"
      aside={
        <div className="flex flex-wrap items-center gap-2">
          {newest > seen && seen > 0 && (
            <Button
              onClick={() => {
                setSeen(newest);
                void load();
              }}
            >
              Show new entries
            </Button>
          )}
          <Choice
            label="Projects"
            value={every ? 'all' : 'one'}
            options={[
              { value: 'one', label: 'This project' },
              { value: 'all', label: 'Every project' },
            ]}
            onChange={(value) => change('scope', value === 'all' ? 'all' : null)}
          />
        </div>
      }
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-hawk-border-subtle px-4 py-2.5">
        <Choice
          label="Show"
          value={show}
          options={Object.entries(FILTERS).map(([value, { label }]) => ({ value, label }))}
          onChange={(value) => change('show', value)}
        />
        {session && (
          <Button onClick={() => change('session', null)}>
            Session {session.slice(0, 8)} <span aria-hidden="true">✕</span>
            <span className="sr-only">Show every session</span>
          </Button>
        )}
      </div>
      {error && (
        <div className="p-4">
          <Failure message={error} onRetry={() => void load()} />
        </div>
      )}
      {!entries && !error && <Loading lines={6} />}
      {entries?.length === 0 && (
        <Empty title="No entry matches">
          Choose another filter, or read the log in a terminal with <Code>hawkeye audit list</Code>.
        </Empty>
      )}
      {entries?.map((entry) => (
        <Entry key={entry.seq} entry={entry} showProject={every} />
      ))}
      {more && (
        <div className="p-3 text-center">
          <Button onClick={() => void load(entries?.at(-1)?.seq)}>Older entries</Button>
        </div>
      )}
      <p className="border-t border-hawk-border-subtle px-4 py-2 text-xs text-hawk-text2">
        Each entry is chained to the one before. Check the chain with{' '}
        <Code>hawkeye audit verify</Code>, export it with <Code>hawkeye audit export</Code>. Routine
        actions without any clue are recorded in the session, not here.
      </p>
    </Panel>
  );
}
