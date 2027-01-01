/** Sends one alert, by e-mail or as a notification of macOS, and gives the monitor what it needs to copy the log. */

import { connect as connectTcp, type Socket } from 'node:net';
import { hostname } from 'node:os';
import { connect as connectTls } from 'node:tls';
import type { AlertTarget } from './guard.js';
import { showNotice } from './mac-notice.js';

const TIMEOUT = 10_000;

export type AlertPayload = Record<string, unknown> & { event: string; time: string };

const TITLES: Record<string, string> = {
  blocked: 'Action blocked',
  approval_needed: 'Approval needed',
  violation: 'Forbidden action detected',
  injection: 'Suspicious instructions in a tool result',
  drift: 'Session drifting from its objective',
  budget: 'Budget exceeded',
  settings_changed: 'Agent settings changed',
  honeytoken: 'Honeytoken used, session stopped',
  protection_off: 'Protection is off',
  audit_broken: 'Audit log does not verify',
  mcp_changed: 'MCP tool changed or suspicious',
  stopped: 'Sessions stopped',
  machine: 'Something suspicious on this machine',
  test: 'Test alert',
};

function summary(payload: AlertPayload): { title: string; lines: string[] } {
  const line = (label: string, value: unknown): string[] =>
    value === undefined || value === null || value === ''
      ? []
      : [`${label}: ${String(value).slice(0, 500)}`];
  return {
    title: `Hawkeye: ${TITLES[payload.event] ?? payload.event}`,
    lines: [
      ...line('Reason', payload.reason),
      ...line('Action', payload.action),
      ...line('Agent', payload.agent),
      ...line('Project', payload.project),
      ...line('Session', payload.session),
      ...(payload.approvalId ? [`Allow it with: hawkeye approve ${payload.approvalId}`] : []),
    ],
  };
}

/** `$NAME` in a header is read from the environment, so the secret stays out of the file. */
export function resolveHeaders(headers: Record<string, string> = {}): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [
      key,
      value.replace(/\$\{?([A-Z][A-Z0-9_]*)\}?/g, (_, name: string) => process.env[name] ?? ''),
    ]),
  );
}

export async function post(
  url: string,
  body: string,
  headers: Record<string, string> = {},
): Promise<void> {
  if (!/^https?:\/\//.test(url)) throw new Error('The address must start with http:// or https://');
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
    // A redirect could carry the headers to another host.
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT),
  });
  await response.body?.cancel();
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
}

export async function sendAlert(target: AlertTarget, payload: AlertPayload): Promise<void> {
  if (target.type === 'mac') return showNotice(TITLES[payload.event] ?? 'Hawkeye', payload);
  if (target.type !== 'email') throw new Error('A log platform receives the log, not the alerts');
  const { title, lines } = summary(payload);
  return sendMail(target.to!, title, lines.join('\n'));
}

// ── SMTP ──

/** Reads replies one at a time. A reply ends with a line such as `250 text`. */
class Smtp {
  private buffer = '';
  private waiting: { resolve: (reply: string) => void; reject: (e: Error) => void } | null = null;
  private failure: Error | null = null;

  constructor(private socket: Socket) {
    this.listen();
  }

  private listen(): void {
    const fail = (error: Error): void => {
      this.failure = error;
      this.waiting?.reject(error);
      this.waiting = null;
    };
    this.socket.setTimeout(TIMEOUT, () => this.socket.destroy(new Error('SMTP server too slow')));
    this.socket.on('data', (chunk: Buffer) => {
      this.buffer += chunk.toString('utf8');
      this.flush();
    });
    this.socket.on('error', fail);
    this.socket.on('close', () => fail(new Error('SMTP server closed the connection')));
  }

  private flush(): void {
    const end = /^\d{3} .*\r?\n/m.exec(this.buffer);
    if (!end || !this.waiting) return;
    const reply = this.buffer.slice(0, end.index + end[0].length);
    this.buffer = this.buffer.slice(reply.length);
    this.waiting.resolve(reply);
    this.waiting = null;
  }

  async expect(code: number, command?: string): Promise<string> {
    if (this.failure) throw this.failure;
    const reply = new Promise<string>((resolve, reject) => {
      this.waiting = { resolve, reject };
    });
    if (command !== undefined) this.socket.write(`${command}\r\n`);
    this.flush();
    const text = await reply;
    if (!text.slice(0, 1).startsWith(String(code)[0]!))
      throw new Error(`SMTP server answered ${text.trim().slice(0, 200)}`);
    return text;
  }

  async startTls(host: string): Promise<void> {
    this.socket.removeAllListeners();
    // Anything received before encryption could have been injected on the network.
    this.buffer = '';
    this.socket = connectTls({ socket: this.socket, servername: host });
    this.listen();
    await new Promise<void>((resolve, reject) => {
      this.socket.once('secureConnect', resolve);
      this.socket.once('error', reject);
    });
  }

  close(): void {
    this.socket.removeAllListeners();
    this.socket.on('error', () => {});
    this.socket.end();
  }
}

const isLocal = (host: string): boolean => ['localhost', '127.0.0.1', '[::1]'].includes(host);
const oneLine = (value: string): string => value.replace(/[\r\n]+/g, ' ');

/**
 * `HAWKEYE_SMTP_URL` is `smtps://user:password@host` or `smtp://user:password@host:587`.
 * Encryption is required, except with a server on this machine.
 */
export async function sendMail(to: string, subject: string, body: string): Promise<void> {
  const setting = process.env.HAWKEYE_SMTP_URL;
  if (!setting) throw new Error('HAWKEYE_SMTP_URL is not set');
  if (!/^[^\s<>@]+@[^\s<>@]+$/.test(to)) throw new Error('The e-mail address is not valid');
  const url = new URL(setting);
  const user = decodeURIComponent(url.username);
  const from = process.env.HAWKEYE_SMTP_FROM ?? (user.includes('@') ? user : to);
  if (!/^[^\s<>@]+@[^\s<>@]+$/.test(from)) throw new Error('HAWKEYE_SMTP_FROM is not valid');
  const secure = url.protocol === 'smtps:';
  const port = Number(url.port || (secure ? 465 : 587));
  const smtp = new Smtp(
    secure
      ? connectTls({ host: url.hostname, port, servername: url.hostname })
      : connectTcp(port, url.hostname.replace(/^\[|\]$/g, '')),
  );
  try {
    await smtp.expect(220);
    const hello = `EHLO ${hostname().replace(/[^\w.-]/g, '') || 'localhost'}`;
    let features = await smtp.expect(250, hello);
    if (!secure && /STARTTLS/i.test(features)) {
      await smtp.expect(220, 'STARTTLS');
      await smtp.startTls(url.hostname);
      features = await smtp.expect(250, hello);
    } else if (!secure && !isLocal(url.hostname)) {
      throw new Error('The SMTP server does not offer encryption');
    }
    if (user) {
      const password = decodeURIComponent(url.password);
      const secret = Buffer.from(`\0${user}\0${password}`).toString('base64');
      await smtp.expect(235, `AUTH PLAIN ${secret}`);
    }
    await smtp.expect(250, `MAIL FROM:<${from}>`);
    await smtp.expect(250, `RCPT TO:<${to}>`);
    await smtp.expect(354, 'DATA');
    const message = [
      `From: Hawkeye <${from}>`,
      `To: <${to}>`,
      `Subject: =?utf-8?B?${Buffer.from(oneLine(subject)).toString('base64')}?=`,
      `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      ...(Buffer.from(body)
        .toString('base64')
        .match(/.{1,76}/g) ?? []),
      '.',
    ].join('\r\n');
    await smtp.expect(250, message);
    await smtp.expect(221, 'QUIT').catch(() => {});
  } finally {
    smtp.close();
  }
}
