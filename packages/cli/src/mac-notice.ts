/**
 * Notifications of macOS, shown by our own application: with its name, and a click opens the right
 * page. Nothing leaves the machine. `app/Notice.swift` is the other half.
 */

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** What deserves to interrupt a person. A blocked action is over: it stays on the pages. */
export const NOTICED = [
  'approval_needed',
  'machine',
  'honeytoken',
  'protection_off',
  'audit_broken',
  'settings_changed',
  'violation',
];

const PAGES: Record<string, string> = {
  approval_needed: '/approvals',
  machine: '/sentinel',
  protection_off: '/projects',
  test: '/settings?part=notifications',
};

/** In the Info.plist. An application made before would open its window instead. */
export const NOTICE_KEY = 'HawkeyeNotices';

const contents = (): string => join(homedir(), 'Applications', 'Hawkeye.app', 'Contents');

/** The installed application can show a notification. Read by each hook: one small file. */
export function canNotify(): boolean {
  if (process.platform !== 'darwin') return false;
  try {
    return readFileSync(join(contents(), 'Info.plist'), 'utf8').includes(
      `<key>${NOTICE_KEY}</key>`,
    );
  } catch {
    return false;
  }
}

/** The text can come from an agent: no line, no colour, no reversed writing. */
const clean = (value: unknown, most: number): string => {
  const text = String(value ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069]+/g, ' ')
    .trim();
  return text.length > most ? `${text.slice(0, most - 1)}…` : text;
};

export function notice(title: string, payload: Record<string, unknown>) {
  const { event, reason, action, approvalId, incident, session } = payload;
  // The same request again replaces its notification.
  const about = approvalId ?? incident ?? `${String(session)} ${String(reason)}`;
  return {
    id: createHash('sha256')
      .update(`${String(event)} ${String(about)}`)
      .digest('hex')
      .slice(0, 24),
    title: clean(title, 80),
    body: [clean(reason, 160), clean(action, 120)].filter(Boolean).join('\n'),
    page: PAGES[String(event)] ?? '/journal',
  };
}

/** Rejects with the reason when macOS did not take it. */
export function showNotice(title: string, payload: Record<string, unknown>): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      join(contents(), 'MacOS', 'Hawkeye'),
      ['--notify'],
      { timeout: 10_000 },
      (error, _, stderr) =>
        error ? reject(new Error(clean(stderr, 200) || 'macOS did not answer')) : resolve(),
    );
    // It can end before reading: the answer says why.
    child.stdin!.on('error', () => {});
    child.stdin!.end(JSON.stringify(notice(title, payload)));
  });
}
