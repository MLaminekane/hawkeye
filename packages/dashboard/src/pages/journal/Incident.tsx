import { useEffect, useState } from 'react';
import { api, ApiError, type AuditEntry } from '../../api';
import { Entry } from '../../components/Entry';
import { Button, Choice, Failure, INPUT, Labelled, Loading, Panel } from '../../components/ui';
import { count, moment } from '../../protection';
import { useLoad, useProtection } from '../../state';

/** What happened around one entry, so that nobody has to guess. */
export function Incident({
  event,
  onChoose,
}: {
  event: string;
  onChoose: (event: string) => void;
}) {
  const [wanted, setWanted] = useState(event);
  useEffect(() => setWanted(event), [event]);
  return (
    <Panel
      title={event ? `Incident around entry ${event}` : 'Rebuild an incident'}
      aside={event && <Button onClick={() => onChoose('')}>Close</Button>}
    >
      <form
        className="flex flex-wrap items-end gap-3 px-4 py-3"
        onSubmit={(e) => {
          e.preventDefault();
          onChoose(wanted.replace(/^#/, '').trim());
        }}
      >
        <Labelled label="Number of an entry, or id of an approval">
          <input
            className={INPUT}
            value={wanted}
            placeholder="1284"
            onChange={(e) => setWanted(e.target.value)}
          />
        </Labelled>
        <Button type="submit" look={event ? 'plain' : 'primary'} disabled={!wanted.trim()}>
          Show what happened
        </Button>
        {!event && (
          <p className="basis-full text-xs text-hawk-text2">
            Every line of the activity also has a link to its incident.
          </p>
        )}
      </form>
      {event && <Around key={event} event={event} />}
    </Panel>
  );
}

function Around({ event }: { event: string }) {
  const [minutes, setMinutes] = useState(15);
  const { data, error, reload } = useLoad(
    () => api.incident(event, minutes),
    `${event} ${minutes}`,
    false,
  );
  if (error) return <Failure message={error} onRetry={() => void reload()} />;
  if (!data) return <Loading lines={4} />;
  const { found, related } = data;
  return (
    <div className="border-t border-hawk-border-subtle">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm text-hawk-text2">
        <span>
          {count(related.length, 'entry', 'entries')} linked to it: same run or approval, and within{' '}
          {minutes} minutes of {moment(found.time)} the same session, the stops, the policy and the
          accesses.
        </span>
        <Choice
          label="How far around"
          value={minutes}
          options={[5, 15, 60].map((value) => ({ value, label: `${value} min` }))}
          onChange={setMinutes}
        />
      </div>
      {related.map((entry) => (
        <div
          key={entry.seq}
          className={entry.seq === found.seq ? 'border-l-4 border-l-hawk-orange' : ''}
        >
          <Entry entry={entry} open={entry.seq === found.seq} />
        </div>
      ))}
      <Explain entry={found} />
    </div>
  );
}

type Told = Awaited<ReturnType<typeof api.explain>>;

/** The text of a model helps a person to read. Nothing in Hawkeye reads it. */
function Explain({ entry }: { entry: AuditEntry }) {
  const { can } = useProtection();
  const [told, setTold] = useState<Told | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Where the facts would go, when the chosen model is not on this machine. */
  const [cloud, setCloud] = useState<{ why: string; postMortem: boolean } | null>(null);
  if (!can('operator')) return null;

  const ask = async (postMortem: boolean, accepted = false) => {
    setBusy(true);
    setError(null);
    setCloud(null);
    try {
      setTold(await api.explain({ id: String(entry.seq), postMortem, cloud: accepted }));
    } catch (cause) {
      const message = (cause as Error).message;
      if (cause instanceof ApiError && cause.status === 409) setCloud({ why: message, postMortem });
      else setError(message);
    }
    setBusy(false);
  };

  return (
    <div className="space-y-3 border-t border-hawk-border-subtle px-4 py-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={busy} onClick={() => void ask(false)}>
          Explain it simply
        </Button>
        <Button disabled={busy} onClick={() => void ask(true)}>
          Draft a post-mortem
        </Button>
        <span className="text-xs text-hawk-text2">
          {busy
            ? 'The model is writing'
            : 'Written by a model, for you only. It never decides, and it can be wrong.'}
        </span>
      </div>
      {cloud && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-hawk-text">
          <span className="min-w-0 flex-1 basis-72">{cloud.why}.</span>
          <Button look="primary" onClick={() => void ask(cloud.postMortem, true)}>
            Send these facts
          </Button>
          <Button onClick={() => setCloud(null)}>Keep them here</Button>
        </div>
      )}
      {error && (
        <Failure
          message={`${error} The facts above stay complete without a model.`}
          label="Close"
          onRetry={() => setError(null)}
        />
      )}
      {told && (
        <div role="status" className="grid gap-4 md:grid-cols-2">
          <section>
            <h3 className="font-semibold text-hawk-text">Facts, from the journal</h3>
            <ul className="mt-1 list-disc space-y-1 pl-5 text-hawk-text">
              {told.facts.map((fact) => (
                <li key={fact} className="break-words">
                  {fact}
                </li>
              ))}
            </ul>
          </section>
          <section>
            <h3 className="font-semibold text-hawk-text">Words of {told.model}</h3>
            <p className="mt-1 whitespace-pre-wrap break-words leading-6 text-hawk-text">
              {told.text}
            </p>
            <p className="mt-2 text-xs text-hawk-text2">{told.warning}</p>
          </section>
        </div>
      )}
    </div>
  );
}
