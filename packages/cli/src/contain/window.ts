/**
 * Reads what a contained session sends to the hosts a person chose to open. Code of the project may
 * only go to the addresses of the model: an application often sends its statistics to the same host.
 *
 * What is read is judged and forgotten. The journal keeps the address, the size and a fingerprint.
 */

import { createHash } from 'node:crypto';
import {
  Agent as HttpAgent,
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https';
import { TLSSocket } from 'node:tls';
import type { Duplex } from 'node:stream';
import type { Socket } from 'node:net';
import { redact } from '@mklamine/hawkeye-core/protection';
import { Authority } from './certificate.js';
import { inspect, opened, ProjectLines, READABLE, type Found } from './content.js';

export interface Place {
  scheme: 'http' | 'https';
  host: string;
  port: number;
}

/** One address, over a run. */
export interface Sent {
  address: string;
  /** The policy lets code go there. */
  model: boolean;
  decision: 'allow' | 'deny';
  requests: number;
  bytes: number;
  /** Time, size and SHA-256 of each body. */
  bodies: [string, number, string][];
  found: string[];
  files: string[];
  marks: string[];
  /** Parts that could not be read. */
  hidden: number;
}

export interface WindowOptions {
  project: string;
  /** `host/path`: the addresses that may receive code. */
  codeOnlyTo: string[];
  /** Only a test changes who the gateway trusts. */
  ca?: string;
  /** Hosts to open besides those, and words to look for everywhere. Used by `leak-test`. */
  look?: { hosts: string[]; marks: string[] };
  /** Why this host is refused now, or null. */
  allowed: (host: string, port: number) => Promise<string | null>;
  count: (host: string, bytes: number, stop: () => void) => void;
  /** Code or a key would leave for an address that is not in the policy. Null lets it go. */
  judge: (address: string, found: Found, bytes: number, sha256: string) => Promise<string | null>;
  /** Called when there is something to write in the journal. */
  report: (sent: Sent) => void;
  /** The application did not accept the certificate: nothing was read, so nothing passed. */
  closed: (host: string) => void;
}

const HOP =
  /^(?:connection|keep-alive|proxy-.*|te|trailer|transfer-encoding|upgrade|expect|host|http2-settings)$/;
const KEPT = 200;

const portOf = (scheme: string, port: number): string =>
  port === (scheme === 'https' ? 443 : 80) ? '' : `:${port}`;

/** The host of `example.com:8080/path` is this one. */
const at = (address: string, host: string, port: number): boolean => {
  const [name, wanted] = address.toLowerCase().split('/')[0]!.split(':');
  return name === host && (wanted ? port === Number(wanted) : port === 443 || port === 80);
};

/** `/threads/6f1c…/files` and `/threads/77ab…/files` are one address. */
const general = (path: string): string =>
  redact(
    path
      .split('/')
      .map((part) => (/^(?=.*\d)[\w-]{16,}$|^\d{4,}$/.test(part) ? '…' : part))
      .join('/'),
  ).slice(0, 200);

export class Window {
  readonly authority: Authority;
  private readonly server: Server;
  private readonly lines: ProjectLines;
  private readonly agents: { http: HttpAgent; https: HttpsAgent };
  private readonly places = new WeakMap<Duplex, Place>();
  private readonly ledger = new Map<string, Sent>();
  private readonly refusedCertificate = new Set<string>();
  /** Connections still open: what they sent is written when they end. */
  private readonly live = new Set<() => void>();

  constructor(private readonly options: WindowOptions) {
    this.authority = new Authority([
      ...options.codeOnlyTo.map((a) => a.split('/')[0]!),
      ...(options.look?.hosts ?? []),
    ]);
    this.lines = new ProjectLines(options.project);
    this.agents = {
      http: new HttpAgent({ keepAlive: true }),
      https: new HttpsAgent({
        keepAlive: true,
        ALPNProtocols: ['http/1.1'],
        ...(options.ca ? { ca: options.ca } : {}),
      }),
    };
    this.server = createServer({ keepAliveTimeout: 65_000, requestTimeout: 0 });
    const place = (req: IncomingMessage): Place => this.places.get(req.socket)!;
    this.server.on('request', (req, res) => void this.handle(req, res, place(req)));
    this.server.on(
      'upgrade',
      (req, socket: Duplex, head: Buffer) => void this.upgrade(req, socket, head, place(req)),
    );
    this.server.on('clientError', (_error, socket) => socket.destroy());
  }

  /** A host named by an address of the model. */
  private named(host: string, port: number): boolean {
    return this.options.codeOnlyTo.some((address) => at(address, host, port));
  }

  /** `leak-test` opens every host. */
  covers(host: string, port: number): boolean {
    return this.options.look !== undefined || this.named(host, port);
  }

  /** Takes the connection of a program, and answers in place of the host. */
  open(client: Duplex, head: Buffer, host: string, port: number): Duplex {
    if (head.length > 0) client.unshift(head);
    const inside = new TLSSocket(client as Socket, {
      isServer: true,
      secureContext: this.authority.contextFor(host),
      ALPNProtocols: ['http/1.1'],
    });
    let accepted = false;
    inside.once('secure', () => (accepted = true));
    inside.on('error', () => inside.destroy());
    inside.on('close', () => {
      if (accepted || this.refusedCertificate.has(host)) return;
      this.refusedCertificate.add(host);
      this.options.closed(host);
    });
    this.places.set(inside, { scheme: 'https', host, port });
    this.server.emit('connection', inside);
    return inside;
  }

  close(): void {
    for (const end of this.live) end();
    this.server.close();
    this.agents.http.destroy();
    this.agents.https.destroy();
    for (const sent of this.ledger.values()) if (sent.requests > 0) this.options.report(sent);
    this.ledger.clear();
  }

  /** The address as the server will read it, or null when two readings are possible. */
  private address(req: IncomingMessage, place: Place): { url: URL; model: boolean } | null {
    const target = req.url ?? '';
    // Another host in the request line would not be the one that was checked.
    if (!target.startsWith('/')) return null;
    const origin = `${place.scheme}://${place.host.includes(':') ? `[${place.host}]` : place.host}:${place.port}`;
    let url: URL;
    try {
      url = new URL(origin + target);
    } catch {
      return null;
    }
    const unclear = /%2f|%5c|%2e|%00|\\|\/\/|;/i.test(target.split('?')[0]!);
    const model =
      !unclear &&
      this.options.codeOnlyTo.some((address) => {
        const path = address.slice(address.indexOf('/'));
        return (
          at(address, place.host, place.port) &&
          (url.pathname === path || url.pathname.startsWith(`${path}/`))
        );
      });
    return { url, model };
  }

  private entry(address: string, model: boolean, decision: 'allow' | 'deny'): Sent {
    const key = `${decision} ${address}`;
    let sent = this.ledger.get(key);
    if (sent && sent.bodies.length >= KEPT) {
      this.options.report(sent);
      sent = undefined;
    }
    if (!sent) {
      sent = {
        ...{ address, model, decision, requests: 0, bytes: 0, bodies: [] },
        ...{ found: [], files: [], marks: [], hidden: 0 },
      };
      this.ledger.set(key, sent);
    }
    return sent;
  }

  private note(sent: Sent, bytes: number, sha256: string | null, found?: Found): void {
    sent.requests++;
    sent.bytes += bytes;
    if (sha256) sent.bodies.push([new Date().toISOString(), bytes, sha256]);
    if (!found) return;
    const merge = (a: string[], b: string[]): string[] => [...new Set([...a, ...b])].slice(0, 20);
    sent.found = merge(sent.found, found.what);
    sent.files = merge(sent.files, found.files);
    sent.marks = merge(sent.marks, found.marks);
    sent.hidden += found.hidden;
  }

  private headers(from: IncomingHttpHeaders, place: Place): IncomingHttpHeaders {
    const named = (from.connection ?? '')
      .toLowerCase()
      .split(',')
      .map((n) => n.trim());
    return {
      ...Object.fromEntries(
        Object.entries(from).filter(([n]) => !HOP.test(n) && !named.includes(n)),
      ),
      // The address decides, not a header the program chose.
      host: place.host + portOf(place.scheme, place.port),
    };
  }

  private send(place: Place, url: URL, method: string, headers: IncomingHttpHeaders) {
    const tls = place.scheme === 'https';
    return (tls ? httpsRequest : httpRequest)({
      ...{ host: place.host, port: place.port, method, headers },
      path: url.pathname + url.search,
      agent: this.agents[place.scheme],
    });
  }

  async handle(req: IncomingMessage, res: ServerResponse, place: Place): Promise<void> {
    const refuse = (why: string): void => {
      req.resume();
      if (res.headersSent) return void res.destroy();
      res.writeHead(403, { 'content-type': 'text/plain', connection: 'close' });
      res.end(`hawkeye: ${why}\n`);
    };
    try {
      const target = this.address(req, place);
      if (!target) return refuse('this address could not be read');
      const { url, model } = target;
      const problem = await this.options.allowed(place.host, place.port);
      if (problem) return refuse(problem);
      const address = place.host + portOf(place.scheme, place.port) + general(url.pathname);
      const kept: Buffer[] = [];
      let size = 0;
      let up: ReturnType<typeof httpRequest> | null = null;
      const sha = createHash('sha256');
      const forward = (more: IncomingHttpHeaders = {}): ReturnType<typeof httpRequest> => {
        const out = this.send(place, url, req.method ?? 'GET', {
          ...this.headers(req.headers, place),
          ...more,
        });
        out.on('response', (answer) => {
          const { connection: _c, 'transfer-encoding': _t, ...headers } = answer.headers;
          res.writeHead(answer.statusCode ?? 502, headers);
          res.flushHeaders();
          answer.on('error', () => res.destroy());
          answer.pipe(res);
        });
        out.on('error', () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
        res.on('close', () => out.destroy());
        return out;
      };
      const stop = (): void => {
        up?.destroy();
        req.destroy();
      };
      const { look } = this.options;

      if (model) {
        // The conversation itself. It is not judged, so it is not kept either.
        up = forward();
        for await (const chunk of req as AsyncIterable<Buffer>) {
          size += chunk.length;
          sha.update(chunk);
          this.options.count(place.host, chunk.length, stop);
          if (look && size <= READABLE) kept.push(chunk);
          if (!up.write(chunk) && !up.destroyed)
            await new Promise<void>((next) => {
              up!.once('drain', next);
              up!.once('close', next);
            });
        }
        up.end();
        const found = look && (await this.read(req, url, kept, look.marks));
        const sent = this.entry(address, true, 'allow');
        this.note(sent, size, size > 0 ? sha.digest('hex') : null);
        if (found) sent.marks = [...new Set([...sent.marks, ...found.marks])];
        else if (look) sent.hidden++;
        return;
      }

      for await (const chunk of req as AsyncIterable<Buffer>) {
        size += chunk.length;
        sha.update(chunk);
        if (size <= READABLE) kept.push(chunk);
        else kept.length = 0;
        // Nobody needs the end of a request that is already refused.
        if (size > 10 * READABLE) return refuse('this request is too large to be read');
      }
      const digest = sha.digest('hex');
      const read = size <= READABLE ? await this.read(req, url, kept, look?.marks) : null;
      const found = read ?? {
        what: ['something that cannot be read'],
        ...{ files: [], hidden: 1, marks: [] },
      };
      // `leak-test` only looks at the other hosts: the question is what the program does.
      if (found.what.length > 0 && this.named(place.host, place.port)) {
        const why = await this.options.judge(address, found, size, digest);
        if (why) {
          this.note(this.entry(address, false, 'deny'), size, digest, found);
          return refuse(why);
        }
      }
      this.note(this.entry(address, false, 'allow'), size, size > 0 ? digest : null, found);
      if (res.destroyed) return;
      up = forward(size > 0 ? { 'content-length': String(size) } : {});
      this.options.count(place.host, size, stop);
      if (!up.destroyed) up.end(Buffer.concat(kept));
    } catch {
      // The program or the server left. Nothing goes on without having been judged.
      if (res.headersSent) res.destroy();
      else refuse('this request could not be checked');
    }
  }

  /** Null when the body cannot be opened. */
  private async read(
    req: IncomingMessage,
    url: URL,
    kept: Buffer[],
    marks: string[] = [],
  ): Promise<Found | null> {
    const body = opened(Buffer.concat(kept), req.headers['content-encoding']);
    if (!body) return null;
    const found = await inspect(body, this.lines, marks);
    // An address and headers can carry text too. Those that hold the login are left out.
    const around = Object.entries(req.headers)
      .filter(([name]) => !/^(?:.*authorization|cookie|.*api-key|.*token.*)$/.test(name))
      .map(([, value]) => String(value));
    const extra = await inspect(
      Buffer.from([url.pathname + url.search, ...around].join('\n\n')),
      this.lines,
      marks,
    );
    return {
      what: [...new Set([...found.what, ...extra.what])],
      files: [...new Set([...found.files, ...extra.files])],
      hidden: found.hidden + extra.hidden,
      marks: [...new Set([...found.marks, ...extra.marks])],
    };
  }

  /** A connection that stays open is only possible with the model: nobody could judge the rest. */
  private async upgrade(
    req: IncomingMessage,
    client: Duplex,
    head: Buffer,
    place: Place,
  ): Promise<void> {
    client.on('error', () => client.destroy());
    const refuse = (why: string): void =>
      void client.end(
        `HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\nconnection: close\r\n\r\nhawkeye: ${why}\n`,
      );
    try {
      const target = this.address(req, place);
      if (!target) return refuse('this address could not be read');
      const problem = await this.options.allowed(place.host, place.port);
      if (problem) return refuse(problem);
      const { url, model } = target;
      const address = place.host + portOf(place.scheme, place.port) + general(url.pathname);
      if (!model) {
        const found = {
          what: ['a connection that stays open and cannot be read'],
          ...{ files: [], hidden: 1, marks: [] },
        };
        const why = this.named(place.host, place.port)
          ? await this.options.judge(address, found, 0, '')
          : null;
        this.note(this.entry(address, false, why ? 'deny' : 'allow'), 0, null, found);
        if (why) return refuse(why);
      }
      const up = this.send(place, url, req.method ?? 'GET', {
        ...this.headers(req.headers, place),
        connection: 'Upgrade',
        upgrade: req.headers.upgrade,
      });
      const stop = (): void => {
        up.destroy();
        client.destroy();
      };
      up.on('error', stop);
      const status = (answer: IncomingMessage): string => {
        const lines = [`HTTP/1.1 ${answer.statusCode} ${answer.statusMessage}`];
        for (let i = 0; i < answer.rawHeaders.length; i += 2)
          lines.push(`${answer.rawHeaders[i]}: ${answer.rawHeaders[i + 1]}`);
        return `${lines.join('\r\n')}\r\n\r\n`;
      };
      up.on('response', (answer) => {
        // The host refused. The body follows as it is, until it closes.
        client.write(
          `HTTP/1.1 ${answer.statusCode} ${answer.statusMessage}\r\nconnection: close\r\n\r\n`,
        );
        answer.pipe(client);
      });
      up.on('upgrade', (answer, server: Duplex, first: Buffer) => {
        server.on('error', () => server.destroy());
        client.write(status(answer));
        if (first.length > 0) client.write(first);
        const sha = createHash('sha256');
        let size = 0;
        const pass = (chunk: Buffer): void => {
          size += chunk.length;
          sha.update(chunk);
          this.options.count(place.host, chunk.length, () => {
            server.destroy();
            client.destroy();
          });
        };
        if (head.length > 0) {
          pass(head);
          server.write(head);
        }
        client.on('data', pass);
        client.pipe(server);
        server.pipe(client);
        let done = false;
        const end = (): void => {
          server.destroy();
          client.destroy();
          if (done) return;
          done = true;
          this.live.delete(end);
          const sent = this.entry(address, model, 'allow');
          this.note(sent, size, size > 0 ? sha.digest('hex') : null);
          if (this.options.look) sent.hidden++;
        };
        server.on('close', end);
        client.on('close', end);
        this.live.add(end);
      });
      up.end();
    } catch {
      refuse('this request could not be checked');
    }
  }
}
