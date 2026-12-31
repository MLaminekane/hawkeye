import { useEffect, useState } from 'react';
import { api, type Waiting } from '../api';
import { ago, blast, left, offerQuestion, plain, risk, toolName } from '../protection';
import { useProtection } from '../state';
import { Icon } from './icons';
import { Button, Facts, Folder, INPUT, Labelled, Tag } from './ui';

/** Counts down while the command waits. Afterwards it says what a yes still changes. */
export function TimeLeft({ item, at }: { item: Waiting; at?: number }) {
  const [now, setNow] = useState(at ?? Date.now());
  useEffect(() => {
    if (at !== undefined) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [at]);
  const time = left(item.waitsUntil, now);
  if (time)
    return (
      <Tag tone="warn">
        <span className="tabular-nums">Refused in {time}</span>
      </Tag>
    );
  return (
    <Tag tone="neutral">
      {item.waitsUntil ? 'The command stopped waiting' : 'Already refused, can be allowed'}
    </Tag>
  );
}

/**
 * Everything a person needs before answering, with the answer under it. What would happen comes
 * first, in words: the command is for those who read commands.
 */
export function Request({ item, at, open = true }: { item: Waiting; at?: number; open?: boolean }) {
  const { can, run } = useProtection();
  const [busy, setBusy] = useState(false);
  const [word, setWord] = useState('');
  const [note, setNote] = useState('');
  const [more, setMore] = useState<'note' | 'longer' | null>(null);
  const { detail } = item;
  const would = blast(detail);
  const danger = risk(item.score);
  const votes = item.votes ?? [];
  const confirmed = !detail?.confirm || word.trim() === detail.confirm;
  const waits = left(item.waitsUntil, at ?? Date.now()) !== null;

  const decide = async (approve: boolean, scope?: 'once' | 'session' | 'always' | 'project') => {
    setBusy(true);
    await run(() =>
      api.decide(item.id, approve, scope, {
        ...(word.trim() ? { confirm: word.trim() } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      }),
    );
    setBusy(false);
  };

  return (
    <article aria-label={`Request ${item.id}`} className="row">
      <details open={open}>
        <summary className="flex cursor-pointer items-start gap-3 px-5 py-4 transition-colors hover:bg-hawk-surface2/60 focus-visible:-outline-offset-3">
          <span className="min-w-0 flex-1">
            <span className="block break-words text-[1.0625rem] font-semibold leading-6 tracking-tight text-hawk-text">
              {would?.line ?? plain(item.reason)}
            </span>
            <span className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[0.8125rem] text-hawk-text2">
              <Tag tone={danger.tone}>{danger.label}</Tag>
              <TimeLeft item={item} at={at} />
              <span>{ago(item.created, at)}</span>
            </span>
          </span>
          <Icon name="chevron" className="chevron mt-1 h-4 w-4 text-hawk-text3" />
        </summary>
        <div className="space-y-5 px-5 pb-6">
          <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-hawk-surface2 px-4 py-3 font-mono text-[0.8125rem] leading-6 text-hawk-text">
            {item.action}
          </pre>
          <Facts
            rows={[
              [
                'It says',
                detail && !detail.retry
                  ? (detail.intent ?? <span className="text-hawk-text2">Nothing was declared</span>)
                  : null,
              ],
              ['Held because', would && plain(item.reason)],
              [
                'It touches',
                would && would.resources.length > 1
                  ? `${would.resources.slice(0, 20).join(', ')}${would.resources.length > 20 ? `, and ${would.resources.length - 20} more` : ''}`
                  : null,
              ],
              ['Where', would?.place],
              ['Agent', `${item.agent}, ${toolName(item.tool)}`],
              ['Project', <Folder path={item.project} />],
              [
                'People',
                (detail?.people ?? 1) > 1
                  ? `${detail!.people} different people must agree${votes.length > 0 ? `. Already: ${votes.map((v) => v.by).join(', ')}` : ''}`
                  : null,
              ],
            ]}
          />
          {detail && (
            <div>
              <p className="text-[0.8125rem] font-medium text-hawk-text">
                {detail.retry ? 'Why Hawkeye hesitates' : 'What the dry run showed'}
              </p>
              <pre className="mt-1.5 max-h-60 overflow-auto whitespace-pre-wrap break-words font-mono text-xs leading-5 text-hawk-text2">
                {detail.preview ||
                  'No dry run: this tool or this command cannot show its effect first.'}
              </pre>
            </div>
          )}
          {item.offers.length > 0 && (
            <div className="rounded-xl border border-hawk-border px-4 py-3 text-sm text-hawk-text">
              <p className="font-medium">{offerQuestion(item.offers)}</p>
              <ul className="mt-2 max-h-60 space-y-1 overflow-auto">
                {item.offers.map((o) => (
                  <li key={o.value} className="break-words font-mono text-xs leading-5">
                    {o.label}
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-[0.8125rem] text-hawk-text2">
                If yes, Hawkeye stops asking about it in this project for 30 days. Anything else is
                still checked.
              </p>
              {can('operator') && (
                <div className="mt-3">
                  <Button disabled={busy} onClick={() => void decide(true, 'project')}>
                    Yes, in this project
                  </Button>
                </div>
              )}
            </div>
          )}
          {can('operator') ? (
            <div className="space-y-4">
              {detail?.confirm && (
                <div className="max-w-sm">
                  <Labelled label={`Type ${detail.confirm} to allow it`}>
                    <input
                      className={`${INPUT} font-mono`}
                      value={word}
                      autoComplete="off"
                      spellCheck={false}
                      onChange={(event) => setWord(event.target.value)}
                    />
                  </Labelled>
                </div>
              )}
              {more === 'note' && (
                <Labelled label="Why, for the journal">
                  <input
                    autoFocus
                    className={INPUT}
                    value={note}
                    maxLength={300}
                    onChange={(event) => setNote(event.target.value)}
                  />
                </Labelled>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <Button look="danger" disabled={busy} onClick={() => void decide(false)}>
                  Refuse
                </Button>
                <Button
                  look="primary"
                  disabled={busy || !confirmed}
                  onClick={() => void decide(true)}
                >
                  Allow once
                </Button>
                {more === 'longer' && (
                  <>
                    <Button disabled={busy} onClick={() => void decide(true, 'session')}>
                      Allow for this session
                    </Button>
                    <Button disabled={busy} onClick={() => void decide(true, 'always')}>
                      Always allow in this project
                    </Button>
                  </>
                )}
                <span className="flex gap-4 px-2">
                  {more !== 'note' && (
                    <button type="button" className="link" onClick={() => setMore('note')}>
                      Add a note
                    </button>
                  )}
                  {/* A lasting yes is one step further than a yes. */}
                  {!detail?.onceOnly && more !== 'longer' && (
                    <button type="button" className="link" onClick={() => setMore('longer')}>
                      Allow for longer
                    </button>
                  )}
                </span>
              </div>
              <p className="text-[0.8125rem] text-hawk-text2">
                It covers this exact action only.{' '}
                {waits
                  ? 'After a yes, the command goes on by itself.'
                  : 'After a yes, tell the agent to try again.'}
              </p>
            </div>
          ) : (
            <p className="text-sm text-hawk-text2">Your role can read, not decide.</p>
          )}
        </div>
      </details>
    </article>
  );
}
