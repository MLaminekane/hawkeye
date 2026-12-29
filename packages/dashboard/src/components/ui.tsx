/** Small pieces shared by the pages. */

import { useEffect, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

export type Tone = 'good' | 'warn' | 'bad' | 'neutral';

const TONES: Record<Tone, string> = {
  good: 'border-hawk-green/30 bg-hawk-green/10 text-hawk-green',
  warn: 'border-hawk-amber/30 bg-hawk-amber/10 text-hawk-amber',
  bad: 'border-hawk-red/30 bg-hawk-red/10 text-hawk-red',
  neutral: 'border-hawk-border bg-hawk-surface2 text-hawk-text2',
};

const SYMBOLS: Record<Tone, string> = { good: '✓', warn: '!', bad: '✕', neutral: '·' };

/** The symbol and the word carry the meaning, the colour only helps. */
export function Tag({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs font-medium ${TONES[tone]}`}
    >
      <span aria-hidden="true">{SYMBOLS[tone]}</span>
      {children}
    </span>
  );
}

/** Title of a page, and what the page is for. */
export function Head({
  title,
  children,
  aside,
}: {
  title: string;
  children?: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0 max-w-3xl">
        <h1 className="text-xl font-semibold text-hawk-text">{title}</h1>
        {children && <p className="mt-1 text-sm leading-6 text-hawk-text2">{children}</p>}
      </div>
      {aside}
    </header>
  );
}

/** Names and values. A missing value is said, never drawn as a zero. */
export function Facts({ rows }: { rows: [name: string, value: ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[7.5rem_minmax(0,1fr)] content-start gap-x-3 gap-y-1.5 text-sm">
      {rows
        .filter(([, value]) => value !== null && value !== undefined && value !== '')
        .map(([name, value]) => (
          <div key={name} className="contents">
            <dt className="text-hawk-text2">{name}</dt>
            <dd className="min-w-0 break-words text-hawk-text">{value}</dd>
          </div>
        ))}
    </dl>
  );
}

export const INPUT =
  'w-full rounded-lg border border-hawk-border bg-hawk-bg px-3 py-1.5 text-sm text-hawk-text placeholder:text-hawk-text3 focus-visible:outline-2 focus-visible:outline-hawk-orange disabled:opacity-60';

export function Labelled({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <label className="block space-y-1">
      <span className="text-xs text-hawk-text2">{label}</span>
      {children}
      {hint && <span className="block text-xs text-hawk-text3">{hint}</span>}
    </label>
  );
}

/** Copies a command. The browser can refuse: the text stays selectable. */
export function Copy({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => setSaid(null), 3000);
    return () => clearTimeout(timer);
  }, [said]);
  return (
    <Button
      onClick={() =>
        void navigator.clipboard
          .writeText(text)
          .then(() => setSaid('Copied'))
          .catch(() => setSaid('Select it by hand'))
      }
    >
      {said ?? label}
    </Button>
  );
}

/** A command for a terminal: the page cannot run it, and says where it goes. */
export function Command({ children }: { children: string }) {
  return (
    <span className="flex flex-wrap items-center gap-2">
      <code className="min-w-0 break-all rounded-lg bg-hawk-surface2 px-2.5 py-1.5 font-mono text-sm text-hawk-text">
        {children}
      </code>
      <Copy text={children} />
    </span>
  );
}

export function Panel({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="overflow-hidden rounded-xl border border-hawk-border-subtle bg-hawk-surface">
      <header className="flex min-h-12 flex-wrap items-center justify-between gap-2 border-b border-hawk-border-subtle px-4 py-2">
        <h2 className="text-sm font-semibold text-hawk-text">{title}</h2>
        {aside}
      </header>
      {children}
    </section>
  );
}

const BUTTONS = {
  primary: 'border-transparent bg-hawk-orange text-hawk-bg hover:opacity-90',
  plain: 'border-hawk-border bg-hawk-surface2 text-hawk-text hover:bg-hawk-surface3',
  danger: 'border-hawk-red/40 bg-hawk-red/10 text-hawk-red hover:bg-hawk-red/20',
};

const BUTTON =
  'rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hawk-orange disabled:cursor-not-allowed disabled:opacity-50';

export function Button({
  look = 'plain',
  className = '',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { look?: keyof typeof BUTTONS }) {
  return <button type="button" className={`${BUTTON} ${BUTTONS[look]} ${className}`} {...rest} />;
}

/** Goes to another page. It looks like a button because it is the next thing to do. */
export function ButtonLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className={`${BUTTON} ${BUTTONS.primary}`}>
      {children}
    </Link>
  );
}

/** Asks once more, in place. A pop-up would hide what the person decides about. */
export function ConfirmButton({
  children,
  question,
  onConfirm,
  disabled,
  look = 'danger',
}: {
  children: ReactNode;
  question: string;
  onConfirm: () => void;
  disabled?: boolean;
  look?: keyof typeof BUTTONS;
}) {
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (!asking) return;
    const timer = setTimeout(() => setAsking(false), 6000);
    return () => clearTimeout(timer);
  }, [asking]);
  if (!asking)
    return (
      <Button look={look} disabled={disabled} onClick={() => setAsking(true)}>
        {children}
      </Button>
    );
  return (
    <span className="inline-flex items-center gap-2 text-sm text-hawk-text">
      {question}
      <Button
        look={look}
        autoFocus
        onClick={() => {
          setAsking(false);
          onConfirm();
        }}
      >
        Yes
      </Button>
      <Button onClick={() => setAsking(false)}>No</Button>
    </span>
  );
}

export function Choice<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="inline-flex flex-wrap rounded-lg border border-hawk-border bg-hawk-surface p-0.5"
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-hawk-orange ${
            value === option.value
              ? 'bg-hawk-surface3 text-hawk-text'
              : 'text-hawk-text2 hover:text-hawk-text'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="px-4 py-8 text-center">
      <p className="text-sm font-medium text-hawk-text">{title}</p>
      {children && <div className="mx-auto mt-1 max-w-lg text-sm text-hawk-text2">{children}</div>}
    </div>
  );
}

export function Failure({
  message,
  onRetry,
  label = 'Try again',
}: {
  message: string;
  onRetry?: () => void;
  label?: string;
}) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-hawk-red/30 bg-hawk-red/10 px-4 py-3 text-sm text-hawk-text"
    >
      <span>
        <span aria-hidden="true" className="mr-2 text-hawk-red">
          ✕
        </span>
        {message}
      </span>
      {onRetry && <Button onClick={onRetry}>{label}</Button>}
    </div>
  );
}

export function Loading({ lines = 3 }: { lines?: number }) {
  return (
    <div role="status" className="space-y-3 p-4">
      <span className="sr-only">Loading</span>
      {Array.from({ length: lines }, (_, i) => (
        <div
          key={i}
          className="h-4 animate-pulse rounded bg-hawk-surface3 motion-reduce:animate-none"
          style={{ width: `${90 - i * 12}%` }}
        />
      ))}
    </div>
  );
}

export function Code({ children }: { children: ReactNode }) {
  return (
    <code className="rounded bg-hawk-surface2 px-1.5 py-0.5 font-mono text-[0.85em] text-hawk-text">
      {children}
    </code>
  );
}
