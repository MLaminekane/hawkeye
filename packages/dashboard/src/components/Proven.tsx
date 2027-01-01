/** A change that lowers the protection: said in full, then confirmed, with the code of the person. */

import { useId, useState, type ReactNode } from 'react';
import { useProtection } from '../state';
import { Button, Copy, INPUT, Labelled } from './ui';

export function ProvenButton({
  children,
  why,
  look = 'plain',
  disabled,
  onConfirm,
}: {
  children: string;
  /** What changes for the person, in one sentence. */
  why: ReactNode;
  look?: 'plain' | 'primary' | 'danger';
  disabled?: boolean;
  /** Tells if it worked. The code is forgotten either way. */
  onConfirm: (code?: string) => Promise<boolean>;
}) {
  const { home } = useProtection();
  const needed = home?.needsCode ?? false;
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const label = useId();
  if (!open)
    return (
      <Button look={look} disabled={disabled} onClick={() => setOpen(true)}>
        {children}
      </Button>
    );
  const go = async () => {
    setBusy(true);
    const worked = await onConfirm(needed ? code : undefined);
    setCode('');
    setBusy(false);
    if (worked) setOpen(false);
  };
  return (
    <form
      aria-labelledby={label}
      className="w-full space-y-3 rounded-xl bg-hawk-text/5 px-4 py-3"
      onSubmit={(event) => {
        event.preventDefault();
        void go();
      }}
    >
      <p id={label} className="text-sm text-hawk-text">
        {why}
      </p>
      {needed && (
        <Labelled label="Your approval code">
          <input
            className={`${INPUT} max-w-xs`}
            type="password"
            autoComplete="off"
            autoFocus
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
        </Labelled>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" look={look} disabled={busy || (needed && code === '')}>
          {busy ? 'Working' : `Yes, ${children.charAt(0).toLowerCase()}${children.slice(1)}`}
        </Button>
        <Button onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </form>
  );
}

/** A secret the server does not keep. Closing the page loses it. */
export function Once({
  title,
  text,
  children,
  onClose,
}: {
  title: string;
  text: string;
  children?: ReactNode;
  onClose: () => void;
}) {
  return (
    <div role="status" className="space-y-2 rounded-xl bg-hawk-text/5 px-4 py-3 text-sm">
      <p className="font-medium text-hawk-text">{title}</p>
      <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-all font-mono text-xs leading-5 text-hawk-text">
        {text}
      </pre>
      {children && <p className="text-hawk-text2">{children}</p>}
      <div className="flex gap-2">
        <Copy text={text} />
        <Button onClick={onClose}>Hide it</Button>
      </div>
    </div>
  );
}
