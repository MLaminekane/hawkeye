/** Small pieces shared by the pages. */

import { useEffect, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Icon, Sign } from './icons';

export type Tone = 'good' | 'warn' | 'bad' | 'neutral';

/** The shape and the word carry the meaning, the colour only helps. */
export function Tag({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-[0.8125rem] font-medium text-hawk-text">
      <Sign tone={tone} className="h-3.5 w-3.5" />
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
    <header className="flex flex-wrap items-end justify-between gap-4 pb-1">
      <div className="min-w-0 max-w-3xl">
        <h1 className="text-3xl font-bold tracking-tight text-hawk-text">{title}</h1>
        {children && <p className="mt-2 text-[0.9375rem] leading-6 text-hawk-text2">{children}</p>}
      </div>
      {aside}
    </header>
  );
}

/** Names and values. A missing value is said, never drawn as a zero. */
export function Facts({ rows }: { rows: [name: string, value: ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[7.5rem_minmax(0,1fr)] content-start gap-x-4 gap-y-2 text-sm">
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
  'w-full rounded-[10px] border border-hawk-border-subtle bg-hawk-bg px-3 py-2 text-sm text-hawk-text placeholder:text-hawk-text3 disabled:opacity-60';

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
    <label className="block space-y-1.5">
      <span className="text-[0.8125rem] text-hawk-text2">{label}</span>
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
      <code className="min-w-0 break-all rounded-[10px] bg-hawk-surface2 px-3 py-1.5 font-mono text-[0.8125rem] text-hawk-text">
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
    <section>
      <header className="flex min-h-9 flex-wrap items-center justify-between gap-2 pb-2.5">
        <h2 className="text-lg font-semibold tracking-tight text-hawk-text">{title}</h2>
        {aside}
      </header>
      <div className="card">{children}</div>
    </section>
  );
}

/** Leads to the page that says everything. */
/** A line that opens. The arrow says it, and turns. */
export function Fold({
  title,
  aside,
  children,
}: {
  title: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <details className="row">
      <summary className="flex cursor-pointer items-center gap-3 px-5 py-2.5 text-sm text-hawk-text hover:bg-hawk-surface2/60 focus-visible:-outline-offset-3">
        <Icon name="chevron" className="chevron h-4 w-4 text-hawk-text2" />
        <span className="min-w-0 flex-1">{title}</span>
        <span className="tabular-nums text-hawk-text2">{aside}</span>
      </summary>
      {children}
    </details>
  );
}

export function More({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="link inline-flex items-center gap-0.5">
      {children}
      <Icon name="chevron" className="h-3.5 w-3.5" />
    </Link>
  );
}

/** To the page above this one. */
export function Back({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="link inline-flex items-center gap-0.5">
      <Icon name="chevron" className="h-3.5 w-3.5 rotate-180" />
      {children}
    </Link>
  );
}

/** The name of a folder. Its whole path stays one hover, or one screen reader, away. */
export function Folder({ path }: { path: string }) {
  return (
    <span title={path}>
      <span aria-hidden="true">{path.split(/[\\/]/).filter(Boolean).at(-1) ?? path}</span>
      <span className="sr-only">{path}</span>
    </span>
  );
}

const BUTTONS = {
  primary: 'bg-hawk-accent text-white hover:brightness-110',
  plain: 'bg-hawk-text/7 text-hawk-text hover:bg-hawk-text/12',
  danger: 'bg-hawk-text/7 text-hawk-red hover:bg-hawk-text/12',
};

const BUTTON =
  'inline-flex min-h-8 items-center justify-center rounded-full px-4 py-1 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-40';

export function Button({
  look = 'plain',
  className = '',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { look?: keyof typeof BUTTONS }) {
  return <button type="button" className={`${BUTTON} ${BUTTONS[look]} ${className}`} {...rest} />;
}

/** Goes to another page. It looks like a button because it is the next thing to do. */
export function ButtonLink({
  to,
  look = 'primary',
  children,
}: {
  to: string;
  look?: keyof typeof BUTTONS;
  children: ReactNode;
}) {
  return (
    <Link to={to} className={`${BUTTON} ${BUTTONS[look]}`}>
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
      className="inline-flex max-w-full flex-wrap rounded-[10px] bg-hawk-text/7 p-0.5"
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={`rounded-lg px-3 py-1 text-[0.8125rem] font-medium transition ${
            value === option.value
              ? 'bg-hawk-raised text-hawk-text shadow-sm'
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
    <div className="px-5 py-10 text-center">
      <p className="text-[0.9375rem] font-semibold text-hawk-text">{title}</p>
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
      className="card flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 text-sm text-hawk-text"
    >
      <span className="flex min-w-0 items-center gap-2.5">
        <Sign tone="bad" />
        <span className="min-w-0 break-words">{message}</span>
      </span>
      {onRetry && <Button onClick={onRetry}>{label}</Button>}
    </div>
  );
}

export function Loading({ lines = 3 }: { lines?: number }) {
  return (
    <div role="status" className="space-y-3 p-5">
      <span className="sr-only">Loading</span>
      {Array.from({ length: lines }, (_, i) => (
        <div
          key={i}
          className="h-4 animate-pulse rounded-full bg-hawk-surface2 motion-reduce:animate-none"
          style={{ width: `${90 - i * 12}%` }}
        />
      ))}
    </div>
  );
}

export function Code({ children }: { children: ReactNode }) {
  return (
    <code className="rounded-md bg-hawk-text/6 px-1.5 py-0.5 font-mono text-[0.85em] text-hawk-text">
      {children}
    </code>
  );
}
