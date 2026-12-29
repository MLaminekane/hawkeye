import { useState, type ReactNode } from 'react';
import { api, type EventData } from '../../api';
import { Icon, Sign } from '../../components/icons';
import { Button, Choice, ConfirmButton, Empty, Facts, Panel, Tag } from '../../components/ui';
import { count } from '../../protection';
import { costText, NOT_MEASURED } from '../sessions/measures';
import { detailsOf, read, type Details } from './details';
import {
  computeSimpleDiff,
  formatBytes,
  getEventInfo,
  kindOf,
  parseDiffText,
  shortenPath,
  type DiffLine,
} from './utils';

export function Fact({
  label,
  tone = 'text-hawk-text',
  children,
}: {
  label: string;
  tone?: string;
  children: ReactNode;
}) {
  return (
    <div>
      <dt className="text-[0.8125rem] text-hawk-text2">{label}</dt>
      <dd className={`mt-0.5 text-[0.9375rem] font-semibold tabular-nums ${tone}`}>{children}</dd>
    </div>
  );
}

/** The word of an action, always as wide, so that the texts line up. */
function Kind({ type }: { type: string }) {
  const { label, tone } = kindOf(type);
  return (
    <span className="flex w-20 shrink-0 items-center gap-1.5 text-[0.8125rem] font-medium first-letter:uppercase">
      {tone && <Sign tone={tone} className="h-3.5 w-3.5" />}
      <span className={tone ? 'text-hawk-text' : 'text-hawk-text2'}>{label}</span>
    </span>
  );
}

export function EventRow({
  event,
  expanded,
  onToggle,
}: {
  event: EventData;
  expanded: boolean;
  onToggle: () => void;
}) {
  const time = new Date(event.timestamp).toLocaleTimeString('en-GB');
  const parsed = read(event);
  const isRule = event.type === 'guardrail_trigger' || event.type === 'guardrail_block';
  const hasDiff =
    (event.type === 'file_write' || event.type === 'guardrail_trigger') &&
    (parsed.contentBefore != null || parsed.contentAfter != null || parsed.diff != null);
  const details = isRule ? null : detailsOf(event, parsed);
  // An arrow is a promise: a line with nothing more to show does not have one.
  const opens = isRule || hasDiff || details !== null;
  const open = expanded && opens;

  const line = (
    <>
      <span className="shrink-0 text-[0.8125rem] tabular-nums text-hawk-text2">{time}</span>
      <Kind type={event.type} />
      <span
        className={`order-last w-full min-w-0 text-sm text-hawk-text sm:order-none sm:w-auto sm:flex-1 ${
          open ? 'break-words' : 'truncate'
        }`}
      >
        {getEventInfo(event.type, parsed)}
      </span>
      <span className="ml-auto flex shrink-0 items-center gap-4 text-[0.8125rem] tabular-nums text-hawk-text2">
        {parsed.leftOut === true && <Tag tone="warn">Left out</Tag>}
        {event.cost_usd > 0 && <span>{costText(event.cost_usd)}</span>}
        {event.drift_score != null && (
          <span className="flex items-center gap-1.5">
            {event.drift_flag === 'critical' && <Sign tone="bad" className="h-3.5 w-3.5" />}
            {event.drift_flag === 'warning' && <Sign tone="warn" className="h-3.5 w-3.5" />}
            Drift {event.drift_score}/100
          </span>
        )}
        {opens ? (
          <Icon
            name="chevron"
            className={`chevron h-5 w-5 text-hawk-text ${open ? 'rotate-90' : ''}`}
          />
        ) : (
          <span className="w-5" />
        )}
      </span>
    </>
  );
  const shape = 'flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 sm:flex-nowrap';

  return (
    <li id={`event-${event.id}`} className={`row ${expanded ? 'bg-hawk-text/4' : ''}`}>
      {opens ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className={`${shape} text-left transition-colors hover:bg-hawk-text/4 focus-visible:-outline-offset-2`}
        >
          {line}
        </button>
      ) : (
        <div className={shape}>{line}</div>
      )}

      {open && (
        <div className="space-y-3 px-5 pb-4">
          {isRule && <Rule parsed={parsed} blocked={event.type === 'guardrail_block'} />}
          {details && <Recorded details={details} missing={!hasDiff} />}
          {hasDiff && (
            <FileDiff
              before={parsed.contentBefore as string | undefined}
              after={parsed.contentAfter as string | undefined}
              diffText={parsed.diff as string | undefined}
              path={String(parsed.path || '')}
              eventId={event.id}
              canRevert={event.type === 'file_write' && parsed.path != null}
            />
          )}
        </div>
      )}
    </li>
  );
}

/** What the recording holds, then what it does not hold and why. */
export function Recorded({ details, missing }: { details: Details; missing: boolean }) {
  return (
    <>
      {details.facts.length > 0 && <Facts rows={details.facts} />}
      {details.text && (
        <div>
          <p className="pb-1.5 text-sm text-hawk-text2">{details.text.title}</p>
          <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-xl bg-hawk-surface2 px-4 py-3 font-mono text-xs leading-5 text-hawk-text">
            {details.text.body}
          </pre>
        </div>
      )}
      {missing && details.missing && <p className="text-sm text-hawk-text2">{details.missing}</p>}
    </>
  );
}

export function CostBreakdown({ events }: { events: EventData[] }) {
  const byModel = new Map<string, { cost: number; tokens: number; calls: number }>();
  for (const event of events) {
    if (event.type !== 'llm_call' || !(event.cost_usd > 0)) continue;
    const data = read(event);
    const name = String(data.model || 'Model not named');
    const sum = byModel.get(name) ?? { cost: 0, tokens: 0, calls: 0 };
    byModel.set(name, {
      cost: sum.cost + event.cost_usd,
      tokens: sum.tokens + (Number(data.totalTokens) || 0),
      calls: sum.calls + 1,
    });
  }

  return (
    <Panel title="Cost by model">
      {byModel.size === 0 ? (
        <Empty title={NOT_MEASURED}>No answer of the model has a cost in this recording.</Empty>
      ) : (
        <ul>
          {[...byModel].map(([model, { cost, tokens, calls }]) => (
            <li key={model} className="row flex items-center justify-between gap-4 px-5 py-3">
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium text-hawk-text">{model}</span>
                <span className="block text-[0.8125rem] tabular-nums text-hawk-text2">
                  {count(calls, 'count')},{' '}
                  {tokens > 0 ? `${tokens.toLocaleString('en-US')} tokens` : 'tokens not measured'}
                </span>
              </span>
              <span className="text-sm font-medium tabular-nums text-hawk-text">
                {costText(cost)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

export function FilesChanged({
  events,
  onOpen,
}: {
  events: EventData[];
  onOpen: (id: string) => void;
}) {
  const files = new Map<string, { event: EventData; size: unknown; times: number }>();
  for (const event of events) {
    if (!['file_write', 'file_delete', 'file_rename'].includes(event.type)) continue;
    const data = read(event);
    if (!data.path) continue;
    const times = (files.get(String(data.path))?.times ?? 0) + 1;
    files.set(String(data.path), { event, size: data.sizeAfter ?? data.sizeBytes, times });
  }
  const writes = [...files.values()].reduce((sum, { times }) => sum + times, 0);

  return (
    <Panel
      title="Files changed"
      aside={
        files.size > 0 && (
          <span className="text-sm tabular-nums text-hawk-text2">
            {count(files.size, 'file')}, {count(writes, 'write')}
          </span>
        )
      }
    >
      {files.size === 0 ? (
        <Empty title="No file changed">
          Hawkeye saw no file tool write, delete or rename. A command can still have changed files.
        </Empty>
      ) : (
        <ul className="max-h-72 overflow-auto">
          {[...files].map(([path, { event, size, times }]) => (
            <li key={path} className="row">
              <button
                type="button"
                title={path}
                onClick={() => onOpen(event.id)}
                className="flex w-full items-center justify-between gap-4 px-5 py-3 text-left transition-colors hover:bg-hawk-text/4 focus-visible:-outline-offset-2"
              >
                <span className="min-w-0 truncate text-sm text-hawk-text">{shortenPath(path)}</span>
                <span className="shrink-0 text-[0.8125rem] tabular-nums text-hawk-text2">
                  {event.type === 'file_delete'
                    ? 'Deleted'
                    : event.type === 'file_rename'
                      ? 'Renamed'
                      : typeof size === 'number' && size > 0
                        ? formatBytes(size)
                        : 'Written'}
                  {times > 1 && `, ${times} times`}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function Rule({ parsed, blocked }: { parsed: Record<string, unknown>; blocked: boolean }) {
  const text = (value: unknown) => (value ? String(value) : null);
  // The same reading as the counts of the server.
  const stopped =
    blocked ||
    ['block', 'blocked'].includes(String(parsed.actionTaken ?? parsed.severity ?? 'block'));
  return (
    <Facts
      rows={[
        ['Result', stopped ? 'Blocked' : 'Warning, the action went on'],
        ['Rule', text(parsed.ruleName)],
        ['Why', text(parsed.description)],
        ['Action', text(parsed.blockedAction ?? parsed.originalType)],
        ['File', text(parsed.path)],
      ]}
    />
  );
}

function FileDiff({
  before,
  after,
  diffText,
  path,
  eventId,
  canRevert,
}: {
  before?: string;
  after?: string;
  diffText?: string;
  path: string;
  eventId: string;
  canRevert: boolean;
}) {
  const [viewMode, setViewMode] = useState<'unified' | 'split'>('unified');
  const [revertStatus, setRevertStatus] = useState<'idle' | 'loading' | 'done' | 'error'>('idle');
  const [revertMsg, setRevertMsg] = useState('');

  const hasSideBySide = before != null || after != null;
  const beforeLines = (before || '').split('\n');
  const afterLines = (after || '').split('\n');
  const diff = hasSideBySide
    ? computeSimpleDiff(beforeLines, afterLines)
    : parseDiffText(diffText || '');
  const added = diff.filter((d) => d.type === 'add').length;
  const removed = diff.filter((d) => d.type === 'remove').length;

  const handleRevert = async () => {
    setRevertStatus('loading');
    setRevertMsg('');
    try {
      const result = await api.revertFile(eventId);
      if (result.ok) {
        setRevertStatus('done');
        setRevertMsg(`Reverted ${shortenPath(path)}`);
      } else {
        setRevertStatus('error');
        setRevertMsg(result.error || 'Revert failed');
      }
    } catch (err) {
      setRevertStatus('error');
      const msg = String(err);
      if (msg.includes('404') || msg.includes('Failed to fetch')) {
        setRevertMsg('The server does not answer. Start hawkeye serve, then try again.');
      } else {
        setRevertMsg(msg);
      }
    }
  };

  return (
    <div className="overflow-hidden rounded-xl bg-hawk-surface2">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
        <span className="min-w-0 text-[0.8125rem] text-hawk-text">
          <span className="font-medium">{shortenPath(path)}</span>
          <span className="ml-3 tabular-nums text-hawk-text2">
            {added} added, {removed} removed
          </span>
        </span>
        <div className="flex flex-wrap items-center gap-2">
          {hasSideBySide && (
            <Choice
              label="Layout of the change"
              value={viewMode}
              onChange={setViewMode}
              options={[
                { value: 'unified', label: 'Unified' },
                { value: 'split', label: 'Side by side' },
              ]}
            />
          )}
          {canRevert && (revertStatus === 'idle' || revertStatus === 'loading') && (
            <ConfirmButton
              look="plain"
              disabled={revertStatus === 'loading'}
              question="Put the old content back?"
              onConfirm={() => void handleRevert()}
            >
              {revertStatus === 'loading' ? 'Reverting…' : 'Revert'}
            </ConfirmButton>
          )}
          {revertStatus === 'error' && (
            <Button onClick={() => setRevertStatus('idle')}>Try again</Button>
          )}
        </div>
      </div>
      {revertMsg && (
        <p role="status" className="flex items-center gap-2 px-4 pb-2.5 text-sm text-hawk-text">
          <Sign tone={revertStatus === 'done' ? 'good' : 'bad'} />
          {revertMsg}
        </p>
      )}

      {viewMode === 'unified' || !hasSideBySide ? (
        <UnifiedDiffView diff={diff} />
      ) : (
        <SplitDiffView beforeLines={beforeLines} afterLines={afterLines} />
      )}
    </div>
  );
}

function UnifiedDiffView({ diff }: { diff: DiffLine[] }) {
  return (
    <div className="max-h-96 overflow-auto border-t border-hawk-border-subtle">
      {diff.slice(0, 300).map((line, i) => (
        <div
          key={i}
          className={`flex font-mono text-xs leading-5 ${
            line.type === 'add'
              ? 'bg-hawk-green/10 text-hawk-green'
              : line.type === 'remove'
                ? 'bg-hawk-red/10 text-hawk-red'
                : 'text-hawk-text2'
          }`}
        >
          <span className="w-8 shrink-0 select-none pr-2 text-right">{line.lineNum || ''}</span>
          <span className="w-4 shrink-0 select-none text-center">
            {line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' '}
          </span>
          <span className="flex-1 break-all whitespace-pre-wrap pr-2">{line.content}</span>
        </div>
      ))}
      {diff.length > 300 && (
        <div className="px-4 py-2 text-xs text-hawk-text2">{diff.length - 300} more lines</div>
      )}
    </div>
  );
}

function SplitDiffView({
  beforeLines,
  afterLines,
}: {
  beforeLines: string[];
  afterLines: string[];
}) {
  const maxLines = Math.max(beforeLines.length, afterLines.length);
  const limit = Math.min(maxLines, 300);
  const beforeSet = new Set(beforeLines);
  const afterSet = new Set(afterLines);

  return (
    <div className="max-h-96 overflow-auto border-t border-hawk-border-subtle">
      <div className="flex">
        <div className="min-w-0 flex-1 border-r border-hawk-border-subtle">
          <div className="border-b border-hawk-border-subtle px-3 py-1 text-xs font-medium text-hawk-text2">
            Before
          </div>
          {beforeLines.slice(0, limit).map((line, i) => {
            const isRemoved = !afterSet.has(line);
            return (
              <div
                key={i}
                className={`flex font-mono text-xs leading-5 ${isRemoved ? 'bg-hawk-red/10' : ''}`}
              >
                <span className="w-8 shrink-0 select-none pr-2 text-right text-hawk-text2">
                  {i + 1}
                </span>
                <span
                  className={`flex-1 break-all whitespace-pre-wrap pr-2 ${isRemoved ? 'text-hawk-red' : 'text-hawk-text2'}`}
                >
                  {line}
                </span>
              </div>
            );
          })}
        </div>
        <div className="min-w-0 flex-1">
          <div className="border-b border-hawk-border-subtle px-3 py-1 text-xs font-medium text-hawk-text2">
            After
          </div>
          {afterLines.slice(0, limit).map((line, i) => {
            const isAdded = !beforeSet.has(line);
            return (
              <div
                key={i}
                className={`flex font-mono text-xs leading-5 ${isAdded ? 'bg-hawk-green/10' : ''}`}
              >
                <span className="w-8 shrink-0 select-none pr-2 text-right text-hawk-text2">
                  {i + 1}
                </span>
                <span
                  className={`flex-1 break-all whitespace-pre-wrap pr-2 ${isAdded ? 'text-hawk-green' : 'text-hawk-text2'}`}
                >
                  {line}
                </span>
              </div>
            );
          })}
        </div>
      </div>
      {maxLines > limit && (
        <div className="px-4 py-2 text-xs text-hawk-text2">{maxLines - limit} more lines</div>
      )}
    </div>
  );
}
