import { useState } from 'react';
import { api } from '../api';
import { useProtection } from '../state';
import { Sign } from './icons';
import { Button, ConfirmButton, INPUT } from './ui';

/** Refuses every change of every agent, with a reason that the agents and the journal receive. */
export function FreezeButton() {
  const { home, can, run } = useProtection();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  if (!can('operator') || home?.stopped || home?.frozen) return null;
  if (!open)
    return (
      <Button look="danger" onClick={() => setOpen(true)}>
        Freeze changes
      </Button>
    );
  return (
    <form
      className="flex w-full flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        setOpen(false);
        void run(() => api.freeze(reason.trim()));
        setReason('');
      }}
    >
      <input
        autoFocus
        aria-label="Reason of the freeze"
        placeholder="Why? Written in the journal"
        maxLength={300}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        className={`${INPUT} min-w-40 flex-1`}
      />
      <Button type="submit" look="danger">
        Freeze every change
      </Button>
      <Button onClick={() => setOpen(false)}>Cancel</Button>
    </form>
  );
}

export function StopButton() {
  const { home, can, run } = useProtection();
  if (!can('operator') || home?.stopped) return null;
  return (
    <ConfirmButton question="Refuse every action?" onConfirm={() => void run(() => api.stop('*'))}>
      Stop every agent
    </ConfirmButton>
  );
}

/** Seen on every page, because it changes the meaning of everything else. */
export function HoldBar() {
  const { home, can, run } = useProtection();
  const order = home?.stopped ?? home?.frozen;
  if (!order) return null;
  const stopped = Boolean(home?.stopped);
  return (
    <div
      role="alert"
      className="bar sticky top-0 z-30 flex flex-wrap items-center justify-between gap-3 border-b border-hawk-border-subtle px-4 py-2.5 text-sm text-hawk-text sm:px-8"
    >
      <span className="flex min-w-0 items-center gap-2.5">
        <Sign tone={stopped ? 'bad' : 'warn'} />
        <span className="min-w-0 break-words">
          <strong>{stopped ? 'Every agent is stopped' : 'Every change is frozen'}</strong> by{' '}
          {order.by}: {order.reason}
          {!stopped &&
            '. Agents can still read files and the web, and run a few read-only commands.'}
        </span>
      </span>
      {can('operator') && (
        <ConfirmButton
          look="plain"
          question="Let agents act again?"
          onConfirm={() => void run(() => (stopped ? api.resume('*') : api.unfreeze()))}
        >
          {stopped ? 'Let them continue' : 'Allow changes again'}
        </ConfirmButton>
      )}
    </div>
  );
}
