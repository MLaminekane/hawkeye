import { useEffect, useState, useMemo, useCallback, useRef } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceArea,
} from 'recharts';
import {
  api,
  hawkeyeWs,
  type SessionData,
  type EventData,
  type DriftSnapshot,
  type RcaResult,
} from '../../api';
import { Button, ConfirmButton, Failure, Loading, Tag } from '../../components/ui';
import { moment } from '../../protection';
import { useLoad, useProtection } from '../../state';
import { TimelineBar } from '../../components/TimelineBar';
import { costText, NOT_MEASURED, usageSource } from '../sessions/measures';
import { CostBreakdown, EventBadge, EventRow, Fact, FilesChanged } from './components';
import {
  formatFullTimestamp,
  formatRelativeTimestamp,
  getDriftColor,
  getDriftLabel,
  getDuration,
} from './utils';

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
  const [typeFilter, setTypeFilter] = useState<string | null>(null);
  const [replayMode, setReplayMode] = useState(false);
  const [replayIndex, setReplayIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState(1);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error'; message: string } | null>(
    null,
  );
  const [breakpoints, setBreakpoints] = useState<Set<number>>(new Set());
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
  const playTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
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

    // Real-time via WebSocket
    const unsub = hawkeyeWs.subscribe((msg) => {
      if (msg.type === 'event' && msg.sessionId === id) {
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
    };
  }, [id]);

  useEffect(() => {
    if (!feedback) return;
    const timeout = window.setTimeout(() => setFeedback(null), 2600);
    return () => window.clearTimeout(timeout);
  }, [feedback]);

  // Replay: auto-advance when playing (breakpoint-aware)
  useEffect(() => {
    if (!isPlaying || !replayMode || events.length === 0) return;
    if (replayIndex >= events.length) {
      setIsPlaying(false);
      return;
    }

    // Pause at breakpoints
    if (breakpoints.has(replayIndex) && replayIndex > 0) {
      setIsPlaying(false);
      return;
    }

    // Compute delay from actual event timestamps for realistic pacing
    let delayMs = 500;
    if (replayIndex + 1 < events.length) {
      const curr = new Date(events[replayIndex].timestamp).getTime();
      const next = new Date(events[replayIndex + 1].timestamp).getTime();
      delayMs = Math.min(Math.max((next - curr) / playbackSpeed, 100), 2000);
    }

    playTimerRef.current = setTimeout(() => {
      setReplayIndex((i) => Math.min(i + 1, events.length));
    }, delayMs);

    return () => {
      if (playTimerRef.current) clearTimeout(playTimerRef.current);
    };
  }, [isPlaying, replayIndex, replayMode, events, playbackSpeed, breakpoints]);

  // Auto-expand current event during step-through
  useEffect(() => {
    if (replayMode && replayIndex > 0 && replayIndex <= events.length) {
      const currentEvent = events[replayIndex - 1];
      if (currentEvent) setExpandedEvent(currentEvent.id);
    }
  }, [replayMode, replayIndex, events]);

  // Keyboard shortcuts for replay
  useEffect(() => {
    if (!replayMode) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      switch (e.key) {
        case 'ArrowRight':
          e.preventDefault();
          setIsPlaying(false);
          setReplayIndex((i) => Math.min(i + 1, events.length));
          break;
        case 'ArrowLeft':
          e.preventDefault();
          setIsPlaying(false);
          setReplayIndex((i) => Math.max(i - 1, 0));
          break;
        case ' ':
          e.preventDefault();
          setIsPlaying((p) => !p);
          break;
        case 'b':
        case 'B':
          // Toggle breakpoint at current position
          if (replayIndex > 0 && replayIndex <= events.length) {
            setBreakpoints((prev) => {
              const next = new Set(prev);
              if (next.has(replayIndex - 1)) next.delete(replayIndex - 1);
              else next.add(replayIndex - 1);
              return next;
            });
          }
          break;
      }
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [replayMode, events.length, replayIndex]);

  const toggleReplay = useCallback(() => {
    if (replayMode) {
      setReplayMode(false);
      setIsPlaying(false);
      setReplayIndex(0);
    } else {
      setReplayMode(true);
      setReplayIndex(0);
      setIsPlaying(false);
    }
  }, [replayMode]);

  // Toggle breakpoint
  const handleToggleBreakpoint = useCallback((index: number) => {
    setBreakpoints((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }, []);

  // Replay from a specific event
  const handleReplayFromHere = useCallback((index: number) => {
    setReplayMode(true);
    setReplayIndex(index + 1);
    setIsPlaying(true);
  }, []);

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

  // Events visible in replay mode (up to replayIndex)
  const visibleEvents = useMemo(() => {
    if (!replayMode) return events;
    return events.slice(0, replayIndex);
  }, [events, replayMode, replayIndex]);

  // Filtered events
  const filteredEvents = useMemo(() => {
    let result = visibleEvents;
    if (typeFilter) {
      result = result.filter((e) => e.type === typeFilter);
    }
    if (search.trim()) {
      const q = search.toLowerCase();
      result = result.filter((e) => {
        const data = e.data.toLowerCase();
        return data.includes(q) || e.type.includes(q);
      });
    }
    return result;
  }, [visibleEvents, typeFilter, search]);

  if (loading) return <Loading lines={5} />;
  if (!session) return <Failure message={loadError ?? 'Session not found'} />;

  const duration = getDuration(session.started_at, session.ended_at);
  const isRecording = session.status === 'recording';

  // Compute event type counts (from visible events in replay mode)
  const typeCounts: Record<string, number> = {};
  visibleEvents.forEach((e) => {
    typeCounts[e.type] = (typeCounts[e.type] || 0) + 1;
  });

  // Find critical drift alerts
  const criticalDrifts = driftSnapshots.filter((d) => d.flag === 'critical');
  const fileChangeCount = (typeCounts['file_write'] || 0) + (typeCounts['file_delete'] || 0);
  const blockedCount =
    (typeCounts['guardrail_trigger'] || 0) + (typeCounts['guardrail_block'] || 0);
  const liveDriftScore =
    driftSnapshots.length > 0
      ? driftSnapshots[driftSnapshots.length - 1].score
      : session.final_drift_score;
  const latestEventTime =
    visibleEvents.length > 0 ? visibleEvents[visibleEvents.length - 1].timestamp : null;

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
      const res = await fetch(`/api/sessions/${session.id}/export-pdf`);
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

  return (
    <div className="space-y-5">
      <Link
        to="/sessions"
        className="inline-block text-sm text-hawk-text2 underline hover:text-hawk-text"
      >
        All sessions
      </Link>

      <section className="space-y-4 rounded-xl border border-hawk-border-subtle bg-hawk-surface p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 max-w-3xl space-y-2">
            <Tag tone={isRecording ? 'neutral' : session.status === 'completed' ? 'good' : 'warn'}>
              {isRecording ? 'Active' : session.status === 'completed' ? 'Finished' : 'Aborted'}
            </Tag>
            <h1 className="text-xl font-semibold text-hawk-text">{session.objective}</h1>
            <p className="text-sm text-hawk-text2">
              {[session.agent, session.model, session.developer, session.git_branch]
                .filter(Boolean)
                .join(', ')}
            </p>
            <p className="text-xs text-hawk-text3">
              Started {formatFullTimestamp(session.started_at)}
              {session.ended_at && `, ended ${formatFullTimestamp(session.ended_at)}`}
              {latestEventTime && `, last action ${formatRelativeTimestamp(latestEventTime)}`}
            </p>
            <p className="break-all font-mono text-xs text-hawk-text3">
              {session.working_dir} ({session.id.slice(0, 8)})
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void handleAnalyze()} disabled={rcaLoading}>
              {rcaLoading ? 'Analyzing…' : 'Analyze'}
            </Button>
            <Button onClick={() => void handleCIReport()} disabled={ciReportLoading}>
              {ciReportLoading ? 'Generating…' : 'Review report'}
            </Button>
            <Button onClick={() => void handleExportPDF()} disabled={pdfLoading}>
              {pdfLoading ? 'Generating…' : 'PDF'}
            </Button>
            <Button onClick={() => void handleExportJSON()}>JSON</Button>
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
          <p
            role="status"
            className={`text-sm ${feedback.tone === 'error' ? 'text-hawk-red' : 'text-hawk-green'}`}
          >
            {feedback.message}
          </p>
        )}

        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-t border-hawk-border-subtle pt-4 sm:grid-cols-4 lg:grid-cols-7">
          <Fact label="Duration">{duration}</Fact>
          <Fact label="Actions">{events.length}</Fact>
          <Fact label="Commands">{typeCounts['command'] || 0}</Fact>
          <Fact label="Files changed">{fileChangeCount}</Fact>
          <Fact label="Blocked" tone={blockedCount > 0 ? 'text-hawk-red' : undefined}>
            {blockedCount}
          </Fact>
          <Fact label="Cost, estimated">{costText(session.usage.cost_usd)}</Fact>
          <Fact label="Drift" tone={getDriftColor(liveDriftScore)}>
            {liveDriftScore != null
              ? `${liveDriftScore}/100, ${getDriftLabel(liveDriftScore).toLowerCase()}`
              : NOT_MEASURED}
          </Fact>
        </dl>
        <p className="text-xs leading-5 text-hawk-text2">
          {usageSource(session)}
          {session.usage.last_at && ` Last answer read: ${moment(session.usage.last_at)}.`}
        </p>
      </section>

      {/* ─── Time Travel Debugger ─── */}
      {events.length > 1 && !isRecording && (
        <div className="mb-6 overflow-hidden rounded-xl border border-hawk-border-subtle bg-hawk-surface">
          <div className="border-b border-hawk-border-subtle bg-hawk-bg/35 px-4 py-3">
            <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="font-display text-base font-semibold text-hawk-text">
                  Time Travel Debugger
                </h2>
                <p className="text-xs text-hawk-text2">
                  Step through the session chronologically, pause on breakpoints, and fork from an
                  exact moment.
                </p>
              </div>
              <span className="text-xs text-hawk-text3">{events.length} events</span>
            </div>
          </div>
          <div className="px-4 py-3 space-y-3">
            {/* Top bar: toggle + transport controls */}
            <div className="flex flex-wrap items-center gap-3">
              {/* Toggle replay mode */}
              <button
                onClick={toggleReplay}
                className={`rounded-lg px-3 py-1.5 font-mono text-xs font-semibold transition-all ${
                  replayMode
                    ? 'bg-hawk-orange/20 text-hawk-orange border border-hawk-orange/30'
                    : 'bg-hawk-surface2 text-hawk-text3 hover:text-hawk-text border border-hawk-border'
                }`}
              >
                {replayMode ? 'Exit Replay' : 'Time Travel'}
              </button>

              {replayMode && (
                <>
                  {/* Step Back */}
                  <button
                    onClick={() => {
                      setIsPlaying(false);
                      setReplayIndex((i) => Math.max(i - 1, 0));
                    }}
                    className="rounded-lg bg-hawk-surface2 px-2 py-1.5 font-mono text-xs text-hawk-text hover:bg-hawk-surface3 transition-colors border border-hawk-border"
                    title="Step back (←)"
                  >
                    ⏮
                  </button>

                  {/* Play/Pause */}
                  <button
                    onClick={() => {
                      if (replayIndex >= events.length) setReplayIndex(0);
                      setIsPlaying(!isPlaying);
                    }}
                    className="rounded-lg bg-hawk-surface2 px-3 py-1.5 font-mono text-xs text-hawk-text hover:bg-hawk-surface3 transition-colors border border-hawk-border"
                    title="Play/Pause (Space)"
                  >
                    {isPlaying ? '⏸ Pause' : '▶ Play'}
                  </button>

                  {/* Step Forward */}
                  <button
                    onClick={() => {
                      setIsPlaying(false);
                      setReplayIndex((i) => Math.min(i + 1, events.length));
                    }}
                    className="rounded-lg bg-hawk-surface2 px-2 py-1.5 font-mono text-xs text-hawk-text hover:bg-hawk-surface3 transition-colors border border-hawk-border"
                    title="Step forward (→)"
                  >
                    ⏭
                  </button>

                  {/* Speed control */}
                  <div className="flex items-center gap-1 font-mono text-xs text-hawk-text3">
                    {[1, 2, 5, 10].map((s) => (
                      <button
                        key={s}
                        onClick={() => setPlaybackSpeed(s)}
                        className={`rounded-sm px-1.5 py-0.5 transition-colors ${
                          playbackSpeed === s
                            ? 'bg-hawk-orange/20 text-hawk-orange'
                            : 'hover:bg-hawk-surface3'
                        }`}
                      >
                        {s}x
                      </button>
                    ))}
                  </div>

                  {/* Breakpoint count */}
                  {breakpoints.size > 0 && (
                    <span className="font-mono text-xs text-hawk-red flex items-center gap-1">
                      <span className="inline-block w-1.5 h-1.5 bg-hawk-red rounded-xs rotate-45" />
                      {breakpoints.size} breakpoint{breakpoints.size > 1 ? 's' : ''}
                    </span>
                  )}

                  {/* Fork button */}
                  {replayIndex > 0 && (
                    <button
                      onClick={() => handleForkFromHere(replayIndex - 1)}
                      disabled={forkLoading}
                      className="ml-auto rounded-lg border border-hawk-border bg-hawk-surface2 px-3 py-1.5 font-mono text-xs text-hawk-text3 hover:text-hawk-orange hover:border-hawk-orange/30 transition-colors disabled:opacity-50"
                      title="Fork session from this point"
                    >
                      {forkLoading ? 'Forking...' : 'Fork from here'}
                    </button>
                  )}

                  {/* Current time */}
                  {replayIndex > 0 && replayIndex <= events.length && (
                    <span className="font-mono text-xs text-hawk-text3 shrink-0">
                      {new Date(
                        events[Math.min(replayIndex - 1, events.length - 1)].timestamp,
                      ).toLocaleTimeString()}
                    </span>
                  )}
                </>
              )}
            </div>

            {/* Interactive SVG Timeline */}
            {replayMode && (
              <div className="border-t border-hawk-border/50 pt-3">
                <TimelineBar
                  events={events}
                  currentIndex={replayIndex > 0 ? replayIndex - 1 : 0}
                  breakpoints={breakpoints}
                  onSeek={(i) => {
                    setReplayIndex(i + 1);
                    setIsPlaying(false);
                  }}
                  onToggleBreakpoint={handleToggleBreakpoint}
                  onReplayFromHere={handleReplayFromHere}
                  onForkFromHere={handleForkFromHere}
                />
                <div className="flex items-center justify-between mt-1.5 font-mono text-[9px] text-hawk-text3">
                  <span>
                    ← / → step &nbsp; Space play/pause &nbsp; B toggle breakpoint &nbsp; Right-click
                    for menu
                  </span>
                  <span>
                    {replayIndex} / {events.length}
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ─── Drift Alert Banner ─── */}
      {criticalDrifts.length > 0 && (
        <div className="mb-6 rounded-xl border border-hawk-red/30 bg-hawk-red/5 p-3">
          <div className="flex items-start gap-3">
            <span className="text-hawk-red text-lg mt-0.5">⚠</span>
            <div className="flex-1">
              <h3 className="font-display font-semibold text-hawk-red mb-1">
                DriftDetect — Critical Divergence
              </h3>
              <p className="text-sm text-hawk-text2">
                {criticalDrifts[criticalDrifts.length - 1].reason}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* ─── Root Cause Analysis ─── */}
      {rcaResult && (
        <div className="mb-6 overflow-hidden rounded-xl border border-hawk-border-subtle bg-hawk-surface">
          <div className="flex items-center justify-between border-b border-hawk-border-subtle bg-hawk-bg/35 px-4 py-3">
            <div className="flex items-center gap-2">
              <h2 className="font-display text-base font-semibold text-hawk-text">
                Root Cause Analysis
              </h2>
              <span
                className={`rounded-sm px-1.5 py-0.5 font-mono text-xs font-bold uppercase ${
                  rcaResult.outcome === 'success'
                    ? 'bg-hawk-green/15 text-hawk-green'
                    : rcaResult.outcome === 'failure'
                      ? 'bg-hawk-red/15 text-hawk-red'
                      : rcaResult.outcome === 'partial'
                        ? 'bg-hawk-amber/15 text-hawk-amber'
                        : 'bg-hawk-text3/15 text-hawk-text3'
                }`}
              >
                {rcaResult.outcome}
              </span>
              <span
                className={`font-mono text-xs ${
                  rcaResult.confidence === 'high'
                    ? 'text-hawk-green'
                    : rcaResult.confidence === 'medium'
                      ? 'text-hawk-amber'
                      : 'text-hawk-red'
                }`}
              >
                {rcaResult.confidence} confidence
              </span>
            </div>
            <button
              onClick={() => setRcaResult(null)}
              className="text-hawk-text3 hover:text-hawk-text text-xs"
            >
              ✕
            </button>
          </div>

          <div className="px-4 py-4 space-y-4">
            {/* Summary */}
            <div>
              <div className="text-xs font-medium text-hawk-text2 mb-1">Summary</div>
              <p className="text-sm text-hawk-text2 font-mono">{rcaResult.summary}</p>
            </div>

            {/* Primary Error */}
            {rcaResult.primaryError && (
              <div>
                <div className="text-xs font-medium text-hawk-text2 mb-1">
                  Primary Error{' '}
                  <span className="text-hawk-text3">
                    — event #{rcaResult.primaryError.sequence}
                  </span>
                </div>
                <div className="rounded-sm bg-hawk-red/5 border border-hawk-red/20 px-3 py-2">
                  <span className="text-sm text-hawk-red font-mono">
                    {rcaResult.primaryError.description}
                  </span>
                  <div className="text-xs text-hawk-text3 mt-1">
                    {new Date(rcaResult.primaryError.timestamp).toLocaleTimeString()} —{' '}
                    {rcaResult.primaryError.type}
                  </div>
                </div>
              </div>
            )}

            {/* Causal Chain */}
            {rcaResult.causalChain.length > 0 && (
              <div>
                <div className="text-xs font-medium text-hawk-text2 mb-1">Causal Chain</div>
                <div className="space-y-1">
                  {rcaResult.causalChain.map((step, i) => (
                    <div key={i} className="flex items-start gap-2 font-mono text-xs">
                      <span
                        className={`shrink-0 mt-0.5 w-2 h-2 rounded-full ${
                          step.relevance === 'root_cause'
                            ? 'bg-hawk-red'
                            : step.relevance === 'contributing'
                              ? 'bg-hawk-amber'
                              : step.relevance === 'effect'
                                ? 'bg-hawk-text3'
                                : 'bg-blue-400'
                        }`}
                      />
                      <span className="text-hawk-text3 shrink-0 w-8">#{step.sequence}</span>
                      <span className="text-hawk-text">{step.description}</span>
                      {step.explanation && (
                        <span className="text-hawk-text3 ml-auto shrink-0">
                          — {step.explanation}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Error Patterns */}
            {rcaResult.errorPatterns.length > 0 && (
              <div>
                <div className="text-xs font-medium text-hawk-text2 mb-1">Error Patterns</div>
                <div className="space-y-1">
                  {rcaResult.errorPatterns.slice(0, 5).map((pat, i) => (
                    <div key={i} className="flex items-center gap-2 font-mono text-xs">
                      <span className="text-hawk-red font-bold shrink-0">{pat.count}x</span>
                      <span className="text-hawk-text">{pat.pattern}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Drift Analysis */}
            {rcaResult.driftAnalysis && (
              <div>
                <div className="text-xs font-medium text-hawk-text2 mb-1">Drift Analysis</div>
                <div className="font-mono text-xs text-hawk-text2">
                  Trend:{' '}
                  <span
                    className={
                      rcaResult.driftAnalysis.trend === 'declining'
                        ? 'text-hawk-red'
                        : rcaResult.driftAnalysis.trend === 'volatile'
                          ? 'text-hawk-amber'
                          : 'text-hawk-green'
                    }
                  >
                    {rcaResult.driftAnalysis.trend}
                  </span>
                  {' · '}Score: {rcaResult.driftAnalysis.lowestScore} –{' '}
                  {rcaResult.driftAnalysis.highestScore}
                  {rcaResult.driftAnalysis.inflectionPoint && (
                    <span className="text-hawk-text3">
                      {' '}
                      · Inflection at #{rcaResult.driftAnalysis.inflectionPoint.sequence} (
                      {rcaResult.driftAnalysis.inflectionPoint.scoreBefore} →{' '}
                      {rcaResult.driftAnalysis.inflectionPoint.scoreAfter})
                    </span>
                  )}
                </div>
              </div>
            )}

            {/* Suggestions */}
            {rcaResult.suggestions.length > 0 && (
              <div>
                <div className="text-xs font-medium text-hawk-text2 mb-1">Suggestions</div>
                <ol className="list-decimal list-inside space-y-1">
                  {rcaResult.suggestions.map((s, i) => (
                    <li key={i} className="text-sm text-hawk-text2 font-mono">
                      {s}
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ─── CI Report ─── */}
      {ciReport && (
        <div className="mb-6 overflow-hidden rounded-xl border border-hawk-border-subtle bg-hawk-surface">
          <div className="flex items-center justify-between border-b border-hawk-border-subtle bg-hawk-bg/35 px-4 py-3">
            <div className="flex items-center gap-2">
              <h2 className="font-display text-base font-semibold text-hawk-text">CI Report</h2>
              <span
                className={`rounded-sm px-1.5 py-0.5 font-mono text-xs font-bold uppercase ${
                  ciReport.passed
                    ? 'bg-hawk-green/15 text-hawk-green'
                    : 'bg-hawk-red/15 text-hawk-red'
                }`}
              >
                {ciReport.passed ? 'passed' : 'failed'}
              </span>
              <span
                className={`rounded-sm px-1.5 py-0.5 font-mono text-xs font-bold uppercase ${
                  ciReport.risk === 'critical'
                    ? 'bg-hawk-red/15 text-hawk-red'
                    : ciReport.risk === 'high'
                      ? 'bg-hawk-amber/15 text-hawk-amber'
                      : ciReport.risk === 'medium'
                        ? 'bg-blue-500/15 text-blue-400'
                        : 'bg-hawk-green/15 text-hawk-green'
                }`}
              >
                {ciReport.risk} risk
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => {
                  navigator.clipboard.writeText(ciReport.markdown).then(
                    () => {
                      /* copied */
                    },
                    () => {
                      /* fallback: user can select text manually */
                    },
                  );
                }}
                className="rounded-lg border border-hawk-border-subtle bg-hawk-bg/55 px-2 py-1 font-mono text-xs text-hawk-text3 hover:text-hawk-orange hover:border-hawk-orange/30 transition-colors"
              >
                Copy Markdown
              </button>
              <button
                onClick={() => setCiReport(null)}
                className="text-hawk-text3 hover:text-hawk-text text-xs"
              >
                ✕
              </button>
            </div>
          </div>

          <div className="px-4 py-4 space-y-3">
            {/* Flags */}
            {ciReport.flags.length > 0 && (
              <div>
                <div className="text-xs font-medium text-hawk-text2 mb-1">Flags</div>
                <div className="flex flex-wrap gap-1.5">
                  {ciReport.flags.map((flag) => (
                    <span
                      key={flag}
                      className="rounded-full bg-hawk-amber/15 border border-hawk-amber/30 px-2 py-0.5 font-mono text-xs text-hawk-amber"
                    >
                      {flag}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Markdown Preview */}
            <div>
              <div className="text-xs font-medium text-hawk-text2 mb-1">Report Preview</div>
              <pre className="max-h-[400px] overflow-auto rounded-lg bg-hawk-bg/60 border border-hawk-border-subtle p-3 font-mono text-xs text-hawk-text2 whitespace-pre-wrap">
                {ciReport.markdown}
              </pre>
            </div>
          </div>
        </div>
      )}

      {/* ─── Drift Chart ─── */}
      {driftSnapshots.length > 0 && (
        <div className="mb-6 rounded-xl border border-hawk-border-subtle bg-hawk-surface p-3">
          <h2 className="font-display text-base font-semibold text-hawk-text mb-3">Drift Score</h2>
          <ResponsiveContainer width="100%" height={180}>
            <LineChart data={driftSnapshots.map((s, i) => ({ ...s, idx: i + 1 }))}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--hawk-border)" />
              <XAxis dataKey="idx" tick={{ fontSize: 10, fill: 'var(--hawk-text3)' }} />
              <YAxis domain={[0, 100]} tick={{ fontSize: 10, fill: 'var(--hawk-text3)' }} />
              <Tooltip
                contentStyle={{
                  background: '#111117',
                  border: '1px solid #242430',
                  borderRadius: 8,
                  fontSize: 12,
                  fontFamily: 'monospace',
                }}
                formatter={(value) => [`${value}/100`, 'Score']}
              />
              <ReferenceArea y1={0} y2={40} fill="#ef4444" fillOpacity={0.06} />
              <ReferenceArea y1={40} y2={70} fill="#f0a830" fillOpacity={0.06} />
              <ReferenceArea y1={70} y2={100} fill="#22c55e" fillOpacity={0.06} />
              <Line
                type="monotone"
                dataKey="score"
                stroke="#ff5f1f"
                strokeWidth={2}
                dot={{ fill: '#ff5f1f', r: 3 }}
                activeDot={{ r: 5 }}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}

      {/* ─── Cost Breakdown + Files Changed ─── */}
      {visibleEvents.length > 0 && (
        <div className="mb-6 grid grid-cols-1 gap-3 md:grid-cols-2">
          {/* Cost Breakdown */}
          <CostBreakdown events={visibleEvents} />
          {/* Files Changed */}
          <FilesChanged
            events={visibleEvents}
            onToggle={(id) => setExpandedEvent(expandedEvent === id ? null : id)}
          />
        </div>
      )}

      {/* ─── Timeline ─── */}
      <div className="overflow-hidden rounded-xl border border-hawk-border-subtle bg-hawk-surface">
        {/* Header with search + filter */}
        <div className="border-b border-hawk-border-subtle px-4 py-3">
          <div className="flex items-center justify-between mb-2">
            <h2 className="font-display text-base font-semibold text-hawk-text">Timeline</h2>
            <span className="font-mono text-xs text-hawk-text3">
              {replayMode
                ? `${filteredEvents.length} / ${events.length} events (replay)`
                : filteredEvents.length === events.length
                  ? `${events.length} events`
                  : `${filteredEvents.length} / ${events.length} events`}
            </span>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            {/* Search bar */}
            <input
              type="text"
              placeholder="Search events..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="flex-1 rounded-sm bg-hawk-surface2 border border-hawk-border px-3 py-1.5 font-mono text-xs text-hawk-text placeholder-hawk-text3 outline-hidden focus:border-hawk-orange/50 transition-colors"
            />
            {/* Type filter badges */}
            <div className="flex items-center gap-1 overflow-x-auto scrollbar-hide">
              {Object.entries(typeCounts).map(([type, count]) => (
                <button
                  key={type}
                  onClick={() => setTypeFilter(typeFilter === type ? null : type)}
                  className={`flex items-center gap-1 rounded-sm px-1.5 py-1 transition-all ${
                    typeFilter === type ? 'ring-1 ring-hawk-orange' : 'opacity-60 hover:opacity-100'
                  }`}
                >
                  <EventBadge type={type} />
                  <span className="font-mono text-xs text-hawk-text3">{count}</span>
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Event list */}
        {filteredEvents.length === 0 ? (
          <div className="px-5 py-8 text-center text-hawk-text3 text-sm">
            {events.length === 0
              ? isRecording
                ? 'Waiting for events...'
                : 'No events recorded.'
              : 'No events match your filter.'}
          </div>
        ) : (
          <div className="divide-y divide-hawk-border/50">
            {filteredEvents.map((event) => (
              <EventRow
                key={event.id}
                event={event}
                expanded={expandedEvent === event.id}
                onToggle={() => setExpandedEvent(expandedEvent === event.id ? null : event.id)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
