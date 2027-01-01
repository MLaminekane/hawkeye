import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceLine,
} from 'recharts';
import {
  api,
  hawkeyeWs,
  placed,
  type SessionData,
  type EventData,
  type DriftSnapshot,
  type RcaResult,
} from '../../api';
import {
  Button,
  ConfirmButton,
  Copy,
  Empty,
  Failure,
  Folder,
  INPUT,
  Loading,
  More,
  Panel,
  Tag,
} from '../../components/ui';
import { Sign } from '../../components/icons';
import { DRIFT_CHECK, DRIFT_LEVELS } from '@mklamine/hawkeye-core/drift-levels';
import { count, moment } from '../../protection';
import { useLoad, useProtection } from '../../state';
import { MoreActions } from './More';
import { costText, NOT_MEASURED, recorded, shortId, usageSource } from '../sessions/measures';
import { CostBreakdown, EventRow, Fact, FilesChanged } from './components';
import { isLeftOut } from './details';
import { ReplayPanel } from './Replay';
import { RootCause } from './RootCause';
import { useReplay } from './useReplay';
import {
  formatFullTimestamp,
  formatRelativeTimestamp,
  getDriftColor,
  getDriftLabel,
  getDuration,
  kindOf,
} from './utils';

/** A choice of the filter that is not a kind of step. */
const LEFT_OUT = 'Left out of the cost';

export function SessionDetailPage() {
  const { id } = useParams<{ id: string }>();
  const [session, setSession] = useState<SessionData | null>(null);
  const [events, setEvents] = useState<EventData[]>([]);
  const [driftSnapshots, setDriftSnapshots] = useState<DriftSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const { can, run } = useProtection();
  const { data: overview } = useLoad(() => api.overview(1));
  const active = overview?.sessions.find((s) => s.hawkeyeId === id);
  const [expandedEvent, setExpandedEvent] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState('');
  const replay = useReplay(events);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error'; message: string } | null>(
    null,
  );
  const [forkLoading, setForkLoading] = useState(false);
  const [rcaResult, setRcaResult] = useState<RcaResult | null>(null);
  const [rcaLoading, setRcaLoading] = useState(false);
  const [ciReport, setCiReport] = useState<{
    markdown: string;
    risk: string;
    passed: boolean;
    flags: string[];
  } | null>(null);
  const [ciReportLoading, setCiReportLoading] = useState(false);
  const navigate = useNavigate();

  useEffect(() => {
    if (!id) return;
    // Initial fetch
    Promise.all([api.getSession(id), api.getEvents(id), api.getDriftSnapshots(id)])
      .then(([s, e, d]) => {
        setSession(s);
        setEvents(e);
        setDriftSnapshots(d);
        setLoading(false);
      })
      .catch((cause: Error) => {
        setLoadError(cause.message);
        setLoading(false);
      });

    // The totals are counted by the server. Without this they would stay as old as the page.
    let timer: ReturnType<typeof setTimeout> | null = null;
    const refresh = () => {
      timer ??= setTimeout(() => {
        timer = null;
        api
          .getSession(id)
          .then(setSession)
          .catch(() => {
            // The next event tries again, and the last numbers stay.
          });
      }, 2000);
    };

    // Real-time via WebSocket
    const unsub = hawkeyeWs.subscribe((msg) => {
      if (msg.type === 'event' && msg.sessionId === id) {
        refresh();
        setEvents((prev) => {
          if (prev.some((e) => e.id === msg.event.id)) return prev;
          return [...prev, msg.event];
        });
      }
      if (msg.type === 'drift_update' && msg.sessionId === id) {
        setDriftSnapshots((prev) => [
          ...prev,
          {
            id: `ws-${Date.now()}`,
            score: msg.score,
            flag: msg.flag,
            reason: msg.reason,
            created_at: new Date().toISOString(),
          },
        ]);
      }
    });

    return () => {
      unsub();
      if (timer) clearTimeout(timer);
    };
  }, [id]);

  useEffect(() => {
    if (!feedback) return;
    const timeout = window.setTimeout(() => setFeedback(null), 2600);
    return () => window.clearTimeout(timeout);
  }, [feedback]);

  // The current action of the replay is the one that is open.
  const current = replay.open ? events[replay.shown - 1]?.id : undefined;
  useEffect(() => {
    if (current) setExpandedEvent(current);
  }, [current]);

  // Fork session from a specific event (uses event.sequence for precision)
  const handleForkFromHere = useCallback(
    async (index: number) => {
      if (!session || forkLoading || !events[index]) return;
      setForkLoading(true);
      try {
        const result = await api.forkSession(session.id, events[index].sequence);
        if (result.ok && result.forkedSessionId) {
          navigate(`/session/${result.forkedSessionId}`);
        }
      } catch (cause) {
        setFeedback({ tone: 'error', message: `Fork failed. ${(cause as Error).message}` });
      } finally {
        setForkLoading(false);
      }
    },
    [session, forkLoading, navigate, events],
  );

  const handleAnalyze = useCallback(async () => {
    if (!session || rcaLoading) return;
    setRcaLoading(true);
    try {
      const result = await api.analyzeSession(session.id);
      setRcaResult(result);
    } catch (cause) {
      setFeedback({ tone: 'error', message: `Analysis failed. ${(cause as Error).message}` });
    } finally {
      setRcaLoading(false);
    }
  }, [session, rcaLoading]);

  const handleCIReport = useCallback(async () => {
    if (!session || ciReportLoading) return;
    setCiReportLoading(true);
    try {
      const result = await api.getCIReport(session.id);
      setCiReport(result);
    } catch (cause) {
      setFeedback({ tone: 'error', message: `Report failed. ${(cause as Error).message}` });
    } finally {
      setCiReportLoading(false);
    }
  }, [session, ciReportLoading]);

  const visibleEvents = useMemo(
    () => (replay.open ? events.slice(0, replay.shown) : events),
    [events, replay.open, replay.shown],
  );

  // Filtered events
  const filteredEvents = useMemo(() => {
    let result = visibleEvents;
    if (kind === LEFT_OUT) result = result.filter(isLeftOut);
    else if (kind) result = result.filter((e) => kindOf(e.type).label === kind);
    if (search.trim()) {
      const q = search.toLowerCase();
      result = result.filter((e) => {
        const data = e.data.toLowerCase();
        return data.includes(q) || e.type.includes(q);
      });
    }
    return result;
  }, [visibleEvents, kind, search]);

  if (loading) return <Loading lines={5} />;
  if (!session) return <Failure message={loadError ?? 'Session not found'} />;

  const duration = getDuration(session.started_at, session.ended_at);
  const isRecording = session.status === 'recording';

  const { counts } = session;
  const criticalDrifts = driftSnapshots.filter((d) => d.flag === 'critical');
  const liveDriftScore =
    driftSnapshots.length > 0
      ? driftSnapshots[driftSnapshots.length - 1].score
      : session.final_drift_score;
  const latestEventTime = events.at(-1)?.timestamp;

  // The list may hide the action: the filters would make the click do nothing.
  const showEvent = (event: string) => {
    setSearch('');
    setKind('');
    setExpandedEvent(event);
    requestAnimationFrame(() =>
      document.getElementById(`event-${event}`)?.scrollIntoView({ block: 'center' }),
    );
  };

  const showLeftOut = () => {
    setSearch('');
    setKind(LEFT_OUT);
    requestAnimationFrame(() =>
      document.getElementById('steps')?.scrollIntoView({ block: 'start' }),
    );
  };

  // Export as JSON
  const handleExportJSON = () => {
    const data = {
      session,
      events: events.map((e) => {
        try {
          return { ...e, data: JSON.parse(e.data) };
        } catch {
          return { ...e, data: {} };
        }
      }),
      driftSnapshots,
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `hawkeye-${session.id.slice(0, 8)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setFeedback({ tone: 'success', message: 'JSON exported' });
  };

  // Export as PDF (server-side generation)
  const handleExportPDF = async () => {
    setPdfLoading(true);
    try {
      const res = await fetch(`/api/sessions/${session.id}/export-pdf`, { headers: placed() });
      if (!res.ok) throw new Error('PDF export failed');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `hawkeye-${session.id.slice(0, 8)}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
      setFeedback({ tone: 'success', message: 'PDF exported' });
    } catch {
      setFeedback({ tone: 'error', message: 'PDF export failed' });
    } finally {
      setPdfLoading(false);
    }
  };

  const people = [session.agent, session.model, session.developer].filter(
    (word) => word && word !== 'unknown',
  );
  const kinds = [...new Set(events.map((e) => kindOf(e.type).label))];

  return (
    <div className="space-y-8">
      <header>
        <More to="/sessions">All sessions</More>
        <div className="mt-3 flex flex-wrap items-end justify-between gap-5">
          <div className="min-w-0 max-w-3xl">
            <h1 className="text-3xl font-bold tracking-tight text-hawk-text">
              {session.objective}
            </h1>
            <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[0.9375rem] text-hawk-text2">
              <Tag
                tone={isRecording ? 'neutral' : session.status === 'completed' ? 'good' : 'warn'}
              >
                {isRecording ? 'Active' : session.status === 'completed' ? 'Finished' : 'Aborted'}
              </Tag>
              {people.length > 0 && <span>{people.join(', ')}</span>}
              <span>
                <Folder path={session.working_dir} />
                {session.git_branch && `, branch ${session.git_branch}`}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void handleAnalyze()} disabled={rcaLoading}>
              {rcaLoading ? 'Analyzing…' : 'Find the cause'}
            </Button>
            <Button onClick={() => void handleCIReport()} disabled={ciReportLoading}>
              {ciReportLoading ? 'Writing…' : 'Review report'}
            </Button>
            <Button onClick={() => void handleExportPDF()} disabled={pdfLoading}>
              {pdfLoading ? 'Writing…' : 'Save as PDF'}
            </Button>
            <Button onClick={handleExportJSON}>Save as JSON</Button>
            {isRecording && active && can('operator') && (
              <ConfirmButton
                question="Stop this session?"
                onConfirm={() => void run(() => api.stop(active.id))}
              >
                Stop
              </ConfirmButton>
            )}
          </div>
        </div>
        {feedback && (
          <p role="status" className="mt-3">
            <Tag tone={feedback.tone === 'error' ? 'bad' : 'good'}>{feedback.message}</Tag>
          </p>
        )}
      </header>

      <section className="card space-y-5 p-5">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-4 lg:grid-cols-7">
          <Fact label="Duration">{duration}</Fact>
          <Fact label="Actions">{counts.actions.toLocaleString()}</Fact>
          <Fact label="Commands">{counts.commands.toLocaleString()}</Fact>
          <Fact label="Files changed">{counts.files.toLocaleString()}</Fact>
          <Fact label="Blocked" tone={counts.blocked > 0 ? 'text-hawk-red' : undefined}>
            {counts.blocked.toLocaleString()}
          </Fact>
          <Fact label="Cost, estimated">{costText(session.usage.cost_usd)}</Fact>
          <Fact label="Drift" tone={getDriftColor(liveDriftScore)}>
            {liveDriftScore != null
              ? `${liveDriftScore}/100, ${getDriftLabel(liveDriftScore).toLowerCase()}`
              : NOT_MEASURED}
          </Fact>
        </dl>
        <div className="space-y-1 text-[0.8125rem] leading-5 text-hawk-text2">
          <p>
            Started {formatFullTimestamp(session.started_at)}
            {session.ended_at && `, ended ${formatFullTimestamp(session.ended_at)}`}
            {isRecording &&
              latestEventTime &&
              `, last action ${formatRelativeTimestamp(latestEventTime)}`}
            . Recording {shortId(session.id)}
            {session.forked_from && `, a copy of ${shortId(session.forked_from)}`}.
          </p>
          <p>
            {recorded(session)}
            {counts.writes > counts.files &&
              ` ${count(counts.writes, 'write')} in ${count(counts.files, 'file')}.`}
          </p>
          <p>
            {usageSource(session)}
            {session.usage.last_at && ` Last count: ${moment(session.usage.last_at)}.`}
            {session.usage.left_out > 0 && (
              <>
                {' '}
                <button type="button" className="link" onClick={showLeftOut}>
                  Show what was left out
                </button>
              </>
            )}
          </p>
        </div>
      </section>

      {events.length > 1 &&
        !isRecording &&
        (replay.open ? (
          <ReplayPanel
            replay={replay}
            events={events}
            forking={forkLoading}
            onFork={(index) => void handleForkFromHere(index)}
          />
        ) : (
          <Panel title="Replay">
            <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
              <p className="max-w-xl text-sm text-hawk-text2">
                Go through the {events.length} recorded steps one by one. It only reads the
                recording: nothing runs again.
              </p>
              <Button onClick={replay.toggle}>Start the replay</Button>
            </div>
          </Panel>
        ))}

      {criticalDrifts.length > 0 && (
        <section className="card flex items-start gap-3 p-5">
          <Sign tone="bad" className="mt-1 h-4 w-4" />
          <div>
            <h2 className="text-[0.9375rem] font-semibold text-hawk-text">
              {criticalDrifts.length} of {count(driftSnapshots.length, 'drift check')} critical
            </h2>
            <p className="mt-0.5 text-sm text-hawk-text2">
              {criticalDrifts.at(-1)?.reason}
              {/* The score is an average: say why it can look better than a check. */}
              {(liveDriftScore ?? 0) >= DRIFT_LEVELS.critical &&
                '. The score above is the average of all checks, where the latest weigh more: it moves slower than one check.'}
            </p>
          </div>
        </section>
      )}

      {rcaResult && <RootCause result={rcaResult} onClose={() => setRcaResult(null)} />}

      {ciReport && (
        <Panel
          title="Review report"
          aside={
            <span className="flex gap-2">
              <Copy text={ciReport.markdown} label="Copy as Markdown" />
              <Button onClick={() => setCiReport(null)}>Close</Button>
            </span>
          }
        >
          <div className="space-y-4 p-5">
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              <Tag tone={ciReport.passed ? 'good' : 'bad'}>
                {ciReport.passed ? 'Passed' : 'Failed'}
              </Tag>
              <span className="text-[0.8125rem] text-hawk-text2">Risk: {ciReport.risk}</span>
            </div>
            {ciReport.flags.length > 0 && (
              <ul className="space-y-1.5">
                {ciReport.flags.map((flag) => (
                  <li key={flag}>
                    <Tag tone="warn">{flag}</Tag>
                  </li>
                ))}
              </ul>
            )}
            <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-xl bg-hawk-surface2 p-4 font-mono text-xs leading-5 text-hawk-text">
              {ciReport.markdown}
            </pre>
          </div>
        </Panel>
      )}

      {driftSnapshots.length > 1 && (
        <Panel title="Drift score">
          <div className="space-y-3 p-5">
            <p className="text-sm text-hawk-text2">
              100 is on task. Under {DRIFT_LEVELS.warning} needs attention, under{' '}
              {DRIFT_LEVELS.critical} is critical. With the hooks, local rules check the latest{' '}
              {DRIFT_CHECK.events} events every {DRIFT_CHECK.every} actions; each point is the
              average of the checks so far, where the latest weigh more.
            </p>
            <ResponsiveContainer width="100%" height={200}>
              <LineChart
                data={driftSnapshots.map((s, i) => ({ ...s, idx: i + 1 }))}
                margin={{ top: 8, right: 8, bottom: 0, left: -20 }}
              >
                <CartesianGrid vertical={false} stroke="var(--hawk-border-subtle)" />
                <XAxis
                  dataKey="idx"
                  tickLine={false}
                  axisLine={false}
                  tick={{ fontSize: 12, fill: 'var(--hawk-text2)' }}
                />
                <YAxis
                  domain={[0, 100]}
                  ticks={[0, DRIFT_LEVELS.critical, DRIFT_LEVELS.warning, 100]}
                  tickLine={false}
                  axisLine={false}
                  tick={{ fontSize: 12, fill: 'var(--hawk-text2)' }}
                />
                <Tooltip
                  contentStyle={{
                    background: 'var(--hawk-surface2)',
                    border: 'none',
                    borderRadius: 12,
                    color: 'var(--hawk-text)',
                    fontSize: 13,
                  }}
                  itemStyle={{ color: 'var(--hawk-text)' }}
                  labelFormatter={(check) => `Check ${check}`}
                  formatter={(value) => [`${value}/100`, 'Score']}
                />
                <ReferenceLine
                  y={DRIFT_LEVELS.warning}
                  stroke="var(--sign-warn)"
                  strokeDasharray="4 4"
                />
                <ReferenceLine
                  y={DRIFT_LEVELS.critical}
                  stroke="var(--sign-bad)"
                  strokeDasharray="4 4"
                />
                <Line
                  type="linear"
                  dataKey="score"
                  stroke="var(--hawk-text)"
                  strokeWidth={2}
                  dot={{ fill: 'var(--hawk-text)', r: 3, strokeWidth: 0 }}
                  activeDot={{ r: 5 }}
                  isAnimationActive={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </Panel>
      )}

      {!replay.open && events.length > 0 && (
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
          <CostBreakdown events={events} />
          <FilesChanged events={events} onOpen={showEvent} />
        </div>
      )}

      <MoreActions session={session} />

      <div id="steps" className="scroll-mt-20">
        <Panel
          title="Recorded steps"
          aside={
            <span className="text-sm tabular-nums text-hawk-text2">
              {filteredEvents.length === events.length
                ? events.length
                : `${filteredEvents.length} of ${events.length}`}
            </span>
          }
        >
          {events.length > 0 && (
            <div className="flex flex-col gap-2 border-b border-hawk-border-subtle p-3 sm:flex-row">
              <input
                type="search"
                aria-label="Search the steps"
                placeholder="Search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className={INPUT}
              />
              <select
                aria-label="Kind of step"
                value={kind}
                onChange={(e) => setKind(e.target.value)}
                className={`${INPUT} sm:w-52`}
              >
                <option value="">Every kind</option>
                {kinds.map((name) => (
                  <option key={name}>{name}</option>
                ))}
                {session.usage.left_out > 0 && <option>{LEFT_OUT}</option>}
              </select>
            </div>
          )}
          {filteredEvents.length === 0 ? (
            <Empty
              title={
                events.length > 0
                  ? 'No step matches'
                  : isRecording
                    ? 'Waiting for the first step'
                    : 'Nothing recorded'
              }
            />
          ) : (
            <ul>
              {filteredEvents.map((event) => (
                <EventRow
                  key={event.id}
                  event={event}
                  expanded={expandedEvent === event.id}
                  onToggle={() => setExpandedEvent(expandedEvent === event.id ? null : event.id)}
                />
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}
