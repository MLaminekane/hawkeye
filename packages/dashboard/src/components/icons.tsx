/** Our own symbols, drawn with one weight. A word is always beside them, or in the label of their button. */

import type { ReactNode } from 'react';
import type { Tone } from './ui';

const LINES = {
  home: 'M4 10.5 12 4l8 6.5M6 9v10.5h12V9M10 19.5v-5h4v5',
  approvals: 'M12 3.5 5 6v5.5c0 4.3 2.9 7.4 7 9 4.1-1.6 7-4.7 7-9V6l-7-2.5M8.8 12l2.2 2.2 4.2-4.4',
  activity: 'M3.5 12h4l2.5-7 4 14 2.5-7h4',
  agents:
    'M12 11.5a3.75 3.75 0 1 0 0-7.5 3.75 3.75 0 0 0 0 7.5M4.5 20c.6-3.7 3.6-5.5 7.5-5.5s6.9 1.8 7.5 5.5',
  policy: 'M7 3.5h7.5L19 8v12.5H7zM14 3.5V8.5h5M10 12.5h6M10 16h6',
  journal: 'M5.5 4.5h11a2 2 0 0 1 2 2v13h-11a2 2 0 0 1-2-2zM5.5 17.5a2 2 0 0 1 2-2h11M9 8.5h6',
  packages: 'M12 3.5l7.5 4v9l-7.5 4-7.5-4v-9zM4.5 7.5l7.5 4 7.5-4M12 11.5v9',
  projects: 'M3.5 6.5h6l2 2.5h9v10.5h-17z',
  apps: 'M4.5 4.5h6v6h-6zM13.5 4.5h6v6h-6zM4.5 13.5h6v6h-6zM13.5 13.5h6v6h-6z',
  machine: 'M5.5 5h13v10h-13zM3 18.5h18',
  intrusion:
    'M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7M12 2v3M12 19v3M2 12h3M19 12h3',
  sessions: 'M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17M12 7.5V12l3 2',
  compare: 'M5 4.5h5v15H5zM14 4.5h5v15h-5z',
  settings:
    'M4 7h9M17 7h3M4 17h3M11 17h9M15 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4M9 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4',
  more: 'M5.5 12h.01M12 12h.01M18.5 12h.01',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4',
  moon: 'M19.5 14.5A8 8 0 0 1 9.5 4.5a8 8 0 1 0 10 10z',
  chevron: 'M9.5 6l6 6-6 6',
  back: 'M14.5 6l-6 6 6 6',
  play: 'M8 5.5v13l10.5-6.5z',
  pause: 'M8.5 6v12M15.5 6v12',
};
export type IconName = keyof typeof LINES;

export function Icon({ name, className = 'h-5 w-5' }: { name: IconName; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
      fill="none"
      stroke="currentColor"
      strokeWidth={name === 'more' ? 3 : 1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={LINES[name]} />
    </svg>
  );
}

const COLORS: Record<Tone, string> = {
  good: 'text-(--sign-good)',
  warn: 'text-(--sign-warn)',
  bad: 'text-(--sign-bad)',
  neutral: 'text-hawk-text3',
};

/** A different shape for each meaning, for those who do not see the colours. */
const SHAPES: Record<Tone, ReactNode> = {
  good: (
    <>
      <circle cx="8" cy="8" r="7" fill="currentColor" />
      <path d="m5 8.2 2.1 2.1L11 6.2" className="stroke-hawk-surface" />
    </>
  ),
  warn: (
    <>
      <path d="M8 1.8 15 14H1z" fill="currentColor" stroke="currentColor" strokeLinejoin="round" />
      <path d="M8 6.3v3.4M8 12h.01" className="stroke-hawk-surface" />
    </>
  ),
  bad: (
    <>
      <path d="M5.1 1h5.8L15 5.1v5.8L10.9 15H5.1L1 10.9V5.1z" fill="currentColor" />
      <path d="m5.7 5.7 4.6 4.6m0-4.6-4.6 4.6" className="stroke-hawk-surface" />
    </>
  ),
  neutral: <circle cx="8" cy="8" r="5.5" stroke="currentColor" />,
};

export function Sign({ tone, className = 'h-4 w-4' }: { tone: Tone; className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      className={`shrink-0 ${COLORS[tone]} ${className}`}
      fill="none"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {SHAPES[tone]}
    </svg>
  );
}

/** The shield of the home page. What is inside changes with the state. */
export function Shield({ tone }: { tone: Tone }) {
  return (
    <svg viewBox="0 0 48 56" aria-hidden="true" className={`h-16 w-14 shrink-0 ${COLORS[tone]}`}>
      <path d="M24 2 4 9.5V26c0 13 8.2 22.3 20 28 11.8-5.7 20-15 20-28V9.5z" fill="currentColor" />
      <path
        d={
          tone === 'good'
            ? 'm15 28 6.5 6.5L34 21'
            : tone === 'bad'
              ? 'm17 20 14 14m0-14L17 34'
              : 'M24 16v14M24 38h.01'
        }
        fill="none"
        strokeWidth="4.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="stroke-hawk-surface"
      />
    </svg>
  );
}
