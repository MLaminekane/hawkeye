import { useEffect, useState } from 'react';
import { api, type Waiting } from '../api';
import { ago, blast, left, risk, toolName } from '../protection';
import { useProtection } from '../state';
import { Button, Facts, INPUT, Labelled, Tag } from './ui';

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

/** Everything a person needs before answering, with the answer under it. */
export function Request({ item, at }: { item: Waiting; at?: number }) {
  const { can, run } = useProtection();
  const [busy, setBusy] = useState(false);
  const [word, setWord] = useState('');
  const [note, setNote] = useState('');
  const { detail } = item;
  const would = blast(detail);
  const danger = risk(item.score);
  const votes = item.votes ?? [];
  const confirmed = !detail?.confirm || word.trim() === detail.confirm;
  const waits = left(item.waitsUntil, at ?? Date.now()) !== null;

  const decide = async (approve: boolean, scope?: 'once' | 'session' | 'always') => {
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
    <article
      aria-label={`Request ${item.id}`}
      className="space-y-3 border-b border-hawk-border-subtle px-4 py-4 last:border-b-0"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Tag tone={danger.tone}>{danger.label}</Tag>
        <TimeLeft item={item} at={at} />
        <span className="ml-auto text-xs text-hawk-text3">{ago(item.created, at)}</span>
      </div>
      <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-[0.95rem] font-medium text-hawk-text">
        {item.action}
      </pre>
      <div className="grid gap-4 md:grid-cols-2">
        <Facts
          rows={[
            [
              'It says',
              detail
                ? (detail.intent ?? <span className="text-hawk-text2">Nothing was declared</span>)
                : null,
            ],
            ['It would do', would && <strong className="font-medium">{would.line}</strong>],
            ['Held because', item.reason],
          ]}
        />
        <Facts
          rows={[
            ['Agent', `${item.agent}, ${toolName(item.tool)}`],
            ['Where', would?.place],
            ['Project', <span className="break-all font-mono text-xs">{item.project}</span>],
            [
              'People',
              (detail?.people ?? 1) > 1
                ? `${detail!.people} different people must agree${votes.length > 0 ? `. Already: ${votes.map((v) => v.by).join(', ')}` : ''}`
                : null,
            ],
          ]}
        />
      </div>
      {would && would.resources.length > 1 && (
        <p className="break-words font-mono text-xs leading-5 text-hawk-text2">
          {would.resources.slice(0, 20).join(', ')}
          {would.resources.length > 20 && `, and ${would.resources.length - 20} more`}
        </p>
      )}
      {detail && (
        <div>
          <p className="text-xs text-hawk-text2">What the dry run showed</p>
          <pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-hawk-surface2 px-3 py-2 font-mono text-xs leading-5 text-hawk-text">
            {detail.preview ||
              'No dry run: this tool or this command cannot show its effect first.'}
          </pre>
        </div>
      )}
      {can('operator') ? (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            {detail?.confirm && (
              <Labelled label={`Type ${detail.confirm} to allow it`}>
                <input
                  className={`${INPUT} font-mono`}
                  value={word}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setWord(event.target.value)}
                />
              </Labelled>
            )}
            <Labelled label="Why, for the journal (optional)">
              <input
                className={INPUT}
                value={note}
                maxLength={300}
                onChange={(event) => setNote(event.target.value)}
              />
            </Labelled>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button look="danger" disabled={busy} onClick={() => void decide(false)}>
              Refuse
            </Button>
            <Button look="primary" disabled={busy || !confirmed} onClick={() => void decide(true)}>
              Allow once
            </Button>
            {!detail?.onceOnly && (
              <>
                <Button disabled={busy} onClick={() => void decide(true, 'session')}>
                  Allow for this session
                </Button>
                <Button disabled={busy} onClick={() => void decide(true, 'always')}>
                  Always allow in this project
                </Button>
              </>
            )}
          </div>
          <p className="text-xs text-hawk-text2">
            It covers this exact action only.{' '}
            {waits
              ? 'After a yes, the command goes on by itself.'
              : 'After a yes, tell the agent to try again.'}
          </p>
        </div>
      ) : (
        <p className="text-sm text-hawk-text2">Your role can read, not decide.</p>
      )}
    </article>
  );
}
