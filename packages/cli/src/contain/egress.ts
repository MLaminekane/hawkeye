/**
 * The only way out of a contained session: a proxy on this machine that knows which hosts are
 * allowed and how much was sent to each.
 *
 * It sees names and sizes, never the content of an encrypted connection, except for the hosts of
 * `codeOnlyTo`: see `window.ts`.
 */

import { createServer, request as httpRequest, type Server } from 'node:http';
import { connect, isIP, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { globMatch } from '@mklamine/hawkeye-core/governor';
import { fingerprint } from '@mklamine/hawkeye-core/protection';
import type { Guard } from '../guard.js';
import { hiddenTracker, PURPOSES, type AskAlias } from '../trackers.js';
import { activePolicy } from '../governor/policy-store.js';
import type { Found } from './content.js';
import { Window, type Sent } from './window.js';

export interface EgressSession {
  agent: string;
  session: string;
}

const MB = 1024 * 1024;

/** Hosts can be written with capitals, brackets or a final dot. */
const plain = (host: string): string =>
  host
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');

export const size = (bytes: number): string =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < MB
      ? `${(bytes / 1024).toFixed(1)} KB`
      : `${(bytes / MB).toFixed(1)} MB`;

const list = (words: string[]): string =>
  words.length < 2 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;

export interface EgressOptions {
  /** Only a test changes these two. */
  ask?: AskAlias;
  ca?: string;
  /** `leak-test`: open every host, look for these words, and hand over what was seen. */
  look?: { marks: string[]; seen: (sent: Sent) => void; closed: (host: string) => void };
}

const listed = (patterns: string[], host: string, port: number): boolean =>
  patterns.some((pattern) => {
    const [name = '', wanted] = pattern.toLowerCase().split(':');
    return (
      (wanted ? port === Number(wanted) : port === 443 || port === 80) && globMatch(host, name)
    );
  });

const SEND = (address: string): string => `send to ${address}`;

export class Egress {
  private readonly sent = new Map<string, number>();
  private readonly cut = new Set<string>();
  private readonly over = new Set<string>();
  private readonly decisions = new Map<string, Promise<string | null>>();
  private readonly sockets = new Set<Duplex>();
  private readonly server: Server;
  private closed = false;
  /** Reads what goes to the hosts of the model. Null when the policy opens none. */
  readonly window: Window | null;
  private readonly codeTo = new Set<string>();
  private readonly refusals = new Set<string>();
  private readonly asking = new Map<string, Promise<string | null>>();

  constructor(
    private readonly guard: Guard,
    private readonly who: EgressSession,
    private readonly options: EgressOptions = {},
  ) {
    const { contain } = activePolicy(guard.store).policy;
    const { look } = options;
    this.window =
      contain.codeOnlyTo.length > 0 || look
        ? new Window({
            project: guard.config.project,
            codeOnlyTo: contain.codeOnlyTo,
            ...(options.ca ? { ca: options.ca } : {}),
            ...(look ? { look: { hosts: contain.hosts, marks: look.marks } } : {}),
            allowed: (host, port) => this.allowed(host, port),
            count: (host, bytes, stop) => this.count(host, bytes, stop),
            judge: (...args) => this.judge(...args),
            report: (sent) => this.report(sent),
            closed: (host) => this.unread(host),
          })
        : null;
    this.server = createServer();
    this.server.on('connection', (socket) => this.track(socket));
    this.server.on('connect', (req, socket: Duplex, head: Buffer) => {
      this.track(socket);
      void this.tunnel(req.url ?? '', socket, head);
    });
    this.server.on('request', (req, res) => {
      let url: URL;
      try {
        url = new URL(req.url ?? '');
      } catch {
        return void res.writeHead(400).end('hawkeye: this is a proxy\n');
      }
      const port = Number(url.port) || 80;
      const host = plain(url.hostname);
      if (url.protocol === 'http:' && this.window?.covers(host, port)) {
        req.url = url.pathname + url.search;
        return void this.window.handle(req, res, { scheme: 'http', host, port });
      }
      void this.allowed(url.hostname, port).then((problem) => {
        if (problem || url.protocol !== 'http:')
          return res.writeHead(403).end(`hawkeye: ${problem ?? 'only http and https'}\n`);
        const { 'proxy-connection': _p, 'proxy-authorization': _a, ...headers } = req.headers;
        const up = httpRequest(
          {
            host: url.hostname,
            port,
            path: url.pathname + url.search,
            method: req.method,
            // The address decides, not a header the program chose.
            headers: { ...headers, host: url.host },
          },
          (answer) => {
            res.writeHead(answer.statusCode ?? 502, answer.headers);
            answer.pipe(res);
          },
        );
        const stop = (): void => void up.destroy();
        up.on('error', () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
        this.count(url.hostname, Buffer.byteLength(req.url ?? ''), stop);
        req.on('data', (chunk: Buffer) => this.count(url.hostname, chunk.length, stop));
        req.pipe(up);
      });
    });
  }

  private track(socket: Duplex): void {
    this.sockets.add(socket);
    socket.on('error', () => socket.destroy());
    socket.on('close', () => this.sockets.delete(socket));
  }

  async listen(): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', resolve);
    });
    return (this.server.address() as { port: number }).port;
  }

  close(): void {
    this.closed = true;
    this.window?.close();
    this.server.close();
    for (const socket of this.sockets) socket.destroy();
    for (const [host, bytes] of this.sent)
      this.record('allow', `${host}: ${(bytes / MB).toFixed(2)} MB sent during this run`, host, {
        bytes,
      });
  }

  private record(
    decision: 'allow' | 'ask' | 'deny',
    reason: string,
    host: string,
    detail: Record<string, unknown> = {},
    action = `connect ${host}`,
  ): void {
    const { agent, session } = this.who;
    const entry = {
      actor: agent,
      agent,
      session,
      project: this.guard.config.project,
      tool: 'network',
      action,
      decision,
      score: decision === 'allow' ? 0 : 0.7,
      reason,
      detail,
    };
    this.guard.store.append({ kind: 'decision', ...entry });
    if (decision === 'deny') this.guard.alert('blocked', { ...entry });
    if (decision === 'ask')
      this.guard.alert('approval_needed', { ...entry, approvalId: detail.approval });
  }

  /** Why this host is refused, or null. Asked once per host, however many connections there are. */
  private async allowed(rawHost: string, port: number): Promise<string | null> {
    const host = plain(rawHost);
    try {
      const stop = this.guard.store.stopped(this.who.session);
      if (stop) return `this session was stopped by ${stop.by}`;
      if (this.cut.has(host)) return `too much was already sent to ${host}`;
      const key = `${host}:${port}`;
      let decision = this.decisions.get(key);
      if (!decision) {
        decision = this.decide(host, port);
        this.decisions.set(key, decision);
        // A refusal can become an approval: the next connection looks again.
        void decision.then(
          (problem) => problem && this.decisions.delete(key),
          () => this.decisions.delete(key),
        );
      }
      return await decision;
    } catch (error) {
      return `the network could not be checked (${error instanceof Error ? error.message : String(error)})`;
    }
  }

  /**
   * `*.example.com` trusts example.com, not a company that hides behind one of its names. A host
   * written in full was chosen by a person, so it passes.
   */
  private async behind(host: string, hosts: string[]): Promise<string | null> {
    if (isIP(host) || hosts.some((h) => h.toLowerCase().replace(/:\d+$/, '') === host)) return null;
    try {
      const found = await hiddenTracker(host, this.options.ask);
      return (
        found && `another name of ${found.target}, of ${found.company} (${PURPOSES[found.purpose]})`
      );
    } catch {
      return 'a name whose owner could not be checked';
    }
  }

  private async decide(host: string, port: number): Promise<string | null> {
    const { store } = this.guard;
    const { policy } = activePolicy(store);
    const { contain, mode } = policy;
    const name = port === 443 ? host : `${host}:${port}`;
    if (!/^[a-z0-9._:-]+$/.test(host)) return 'this is not a host';
    let why = isIP(host) ? 'an address without a name' : 'not in the hosts of the policy';
    if (listed(contain.hosts, host, port)) {
      const problem = await this.behind(host, [...contain.hosts, ...contain.unmetered]);
      if (!problem) {
        this.record('allow', 'Host of the policy', name);
        return null;
      }
      why = problem;
    }
    const reason = `${name} is ${why}`;
    if (mode === 'observe') {
      this.record('allow', `Observed only, would refuse: ${reason}`, name, {
        would: contain.unlisted,
      });
      return null;
    }
    return this.person({
      key: fingerprint('network', { host, port }, this.guard.config.project),
      action: `connect ${name}`,
      name,
      reason,
      setting: 'contain.hosts',
    });
  }

  /** What the policy does not list: refused, or asked to a person who has some time to answer. */
  private async person(what: {
    key: string;
    action: string;
    name: string;
    reason: string;
    setting: string;
    detail?: Record<string, unknown>;
  }): Promise<string | null> {
    const { store } = this.guard;
    const { contain, approvals } = activePolicy(store).policy;
    const { key, name, reason, detail = {} } = what;
    if (store.consumeApproval(key, this.who.session)) return null;
    if (contain.unlisted === 'deny') {
      this.record('deny', reason, name, detail, what.action);
      return `${reason}. A person can add it to ${what.setting}`;
    }
    const refusedAt = store.refusedAt(key);
    if (refusedAt && Date.now() - refusedAt < approvals.retryAfterSeconds * 1000)
      return `a person already refused ${name}`;
    const id = store.requestApproval({
      fingerprint: key,
      project: this.guard.config.project,
      session: this.who.session,
      agent: this.who.agent,
      tool: 'network',
      action: what.action,
      reason,
      score: 0.7,
    });
    this.record('ask', reason, name, { ...detail, approval: id }, what.action);
    const end = Date.now() + approvals.waitSeconds * 1000;
    while (Date.now() < end && !this.closed) {
      if (store.consumeApproval(key, this.who.session)) {
        this.record('allow', `Approved: ${reason}`, name, { ...detail, approval: id }, what.action);
        return null;
      }
      if (store.approval(id)?.status === 'refused') return `a person refused ${name}`;
      await sleep(300);
    }
    return `${reason}. A person can allow it with \`hawkeye approve ${id}\``;
  }

  /** Code or a key is about to leave for an address that the policy does not name. */
  private async judge(
    address: string,
    { what, files }: Found,
    bytes: number,
    sha256: string,
  ): Promise<string | null> {
    const { policy } = activePolicy(this.guard.store);
    if (this.codeTo.has(address)) return null;
    const reason = `${address} would receive ${list(what)}`;
    const detail = {
      ...{ address, bytes, sha256, found: what, files: files.slice(0, 10) },
      rule: 'contain.codeOnlyTo',
    };
    if (policy.mode === 'observe') {
      if (!this.refusals.has(address))
        this.record(
          'allow',
          `Observed only, would refuse: ${reason}`,
          address,
          detail,
          SEND(address),
        );
      this.refusals.add(address);
      return null;
    }
    // Programs try again and again: the first one is written now, the others when the run ends.
    const again = `${reason}. It was already refused`;
    if (this.refusals.has(address)) return again;
    // Several requests at once make one question.
    let asking = this.asking.get(address);
    if (!asking) {
      asking = this.person({
        key: fingerprint('network-code', { address }, this.guard.config.project),
        action: SEND(address),
        name: address,
        reason,
        setting: 'contain.codeOnlyTo',
        detail,
      }).finally(() => this.asking.delete(address));
      this.asking.set(address, asking);
    }
    const problem = await asking;
    if (problem) {
      if (policy.contain.unlisted === 'deny') this.refusals.add(address);
    } else this.codeTo.add(address);
    return problem;
  }

  /** One entry for one address, with the time, the size and the fingerprint of each request. */
  private report(sent: Sent): void {
    this.options.look?.seen(sent);
    const { address, model, decision, requests, bytes, bodies, found, files, hidden } = sent;
    // The first refusal is already in the journal.
    if (decision === 'deny' && requests === 1) return;
    const times = `${requests} ${requests === 1 ? 'request' : 'requests'}, ${size(bytes)}`;
    const text =
      decision === 'deny'
        ? `${times} refused: ${list(found)}`
        : model
          ? `${times}. The policy lets code go there`
          : `${times}. ${found.length > 0 ? `With ${list(found)}` : 'No code and no key recognised'}${hidden > 0 ? `, ${hidden} ${hidden === 1 ? 'part' : 'parts'} could not be read` : ''}`;
    this.guard.store.append({
      kind: 'decision',
      actor: this.who.agent,
      agent: this.who.agent,
      session: this.who.session,
      project: this.guard.config.project,
      tool: 'network',
      action: SEND(address),
      decision,
      score: decision === 'deny' ? 0.7 : 0,
      reason: text,
      detail: { address, model, requests, bytes, found, files, hidden, sent: bodies },
    });
  }

  private unread(host: string): void {
    if (this.closed) return;
    this.options.look?.closed(host);
    this.record(
      'deny',
      `The program did not accept the certificate of this session: nothing was sent to ${host}`,
      host,
      { rule: 'contain.codeOnlyTo' },
    );
  }

  /** Adds what was sent, and cuts the host at the limit. */
  private count(rawHost: string, bytes: number, stop: () => void): void {
    const host = plain(rawHost);
    const total = (this.sent.get(host) ?? 0) + bytes;
    this.sent.set(host, total);
    const { contain, mode } = activePolicyOnce(this.guard);
    if (total <= contain.uploadMB * MB || listed(contain.unmetered, host, 443)) return;
    const observe = mode === 'observe';
    if (!this.over.has(host)) {
      this.over.add(host);
      const text = `More than ${contain.uploadMB} MB sent to ${host}`;
      this.record(observe ? 'allow' : 'deny', observe ? `Observed only: ${text}` : text, host, {
        bytes: total,
      });
    }
    if (!observe) this.cut.add(host);
    if (this.cut.has(host)) stop();
  }

  private async tunnel(target: string, client: Duplex, head: Buffer): Promise<void> {
    const [, host = '', portText = ''] = /^(.+):(\d+)$/.exec(target) ?? [];
    const port = Number(portText);
    const problem = host ? await this.allowed(host, port) : 'no host';
    if (problem) {
      client.end(
        `HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\nconnection: close\r\n\r\nhawkeye: ${problem}\n`,
      );
      return;
    }
    if (this.window?.covers(plain(host), port)) {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      return void this.track(this.window.open(client, head, plain(host), port));
    }
    const upstream: Socket = connect(port, host.replace(/^\[|\]$/g, ''));
    this.track(upstream);
    const stop = (): void => {
      upstream.destroy();
      client.destroy();
    };
    upstream.once('connect', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length > 0) {
        this.count(host, head.length, stop);
        upstream.write(head);
      }
      client.on('data', (chunk: Buffer) => this.count(host, chunk.length, stop));
      client.pipe(upstream);
      upstream.pipe(client);
    });
    upstream.on('close', () => client.destroy());
    client.on('close', () => upstream.destroy());
  }
}

/** Read for every piece of data: the policy is looked up once a second at most. */
let cached: { at: number; guard: Guard; policy: ReturnType<typeof activePolicy>['policy'] } | null =
  null;
function activePolicyOnce(guard: Guard): ReturnType<typeof activePolicy>['policy'] {
  if (!cached || cached.guard !== guard || Date.now() - cached.at > 1000)
    cached = { at: Date.now(), guard, policy: activePolicy(guard.store).policy };
  return cached.policy;
}
