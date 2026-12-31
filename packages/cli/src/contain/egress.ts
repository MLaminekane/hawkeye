/**
 * The only way out of a contained session: a proxy on this machine that knows which hosts are
 * allowed and how much was sent to each.
 *
 * It sees names and sizes, never the content of an encrypted connection.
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

export interface EgressSession {
  agent: string;
  session: string;
}

const MB = 1024 * 1024;

const listed = (patterns: string[], host: string, port: number): boolean =>
  patterns.some((pattern) => {
    const [name = '', wanted] = pattern.toLowerCase().split(':');
    return (
      (wanted ? port === Number(wanted) : port === 443 || port === 80) && globMatch(host, name)
    );
  });

export class Egress {
  private readonly sent = new Map<string, number>();
  private readonly cut = new Set<string>();
  private readonly over = new Set<string>();
  private readonly decisions = new Map<string, Promise<string | null>>();
  private readonly sockets = new Set<Duplex>();
  private readonly server: Server;
  private closed = false;

  constructor(
    private readonly guard: Guard,
    private readonly who: EgressSession,
    /** Only a test changes it. */
    private readonly ask?: AskAlias,
  ) {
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
  ): void {
    const { agent, session } = this.who;
    const entry = {
      actor: agent,
      agent,
      session,
      project: this.guard.config.project,
      tool: 'network',
      action: `connect ${host}`,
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
    const host = rawHost
      .toLowerCase()
      .replace(/^\[|\]$/g, '')
      .replace(/\.$/, '');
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
      const found = await hiddenTracker(host, this.ask);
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
    const { contain, mode, approvals } = policy;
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
    const key = fingerprint('network', { host, port }, this.guard.config.project);
    if (store.consumeApproval(key, this.who.session)) return null;
    if (contain.unlisted === 'deny') {
      this.record('deny', reason, name);
      return `${reason}. A person can add it to contain.hosts`;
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
      action: `connect ${name}`,
      reason,
      score: 0.7,
    });
    this.record('ask', reason, name, { approval: id });
    const end = Date.now() + approvals.waitSeconds * 1000;
    while (Date.now() < end && !this.closed) {
      if (store.consumeApproval(key, this.who.session)) {
        this.record('allow', `Approved: ${reason}`, name, { approval: id });
        return null;
      }
      if (store.approval(id)?.status === 'refused') return `a person refused ${name}`;
      await sleep(300);
    }
    return `${reason}. A person can allow it with \`hawkeye approve ${id}\``;
  }

  /** Adds what was sent, and cuts the host at the limit. */
  private count(rawHost: string, bytes: number, stop: () => void): void {
    const host = rawHost.toLowerCase();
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
