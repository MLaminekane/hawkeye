/**
 * Works for a contained agent, from outside the sandbox: runs the hook, and the governed tools
 * with the credentials the agent cannot read.
 *
 * Every request is hostile. The agent chooses the arguments of a tool and nothing else: not the
 * program, not the folder outside the project, not the environment.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { delimiter, isAbsolute } from 'node:path';
import { classify } from '@mklamine/hawkeye-core/governor';
import { CLI_ENTRY, type Guard } from '../guard.js';
import { REFUSED } from '../governor/shim.js';
import { FORBIDDEN, PLACE, type BrokerRequest } from './client.js';
import { realPath } from './profile.js';

/** They only talk to a service. Terraform, Helm or Docker would run code of the project outside. */
export const BROKERED = ['kubectl', 'aws'];

export interface BrokerOptions {
  guard: Guard;
  /** Environment of the person, before anything was removed for the agent. */
  env: NodeJS.ProcessEnv;
  project: string;
  socket: string;
  toolProfile: string;
  agent: string;
  session: string;
  /** Folders the agent can write: nothing there may be started outside. */
  writable: string[];
}

const inside = (path: string, root: string): boolean =>
  path === root || path.startsWith(`${root}/`);

/** A program the agent left in `node_modules/.bin` must not run with the credentials. */
export function trustedPath(path: string, writable: string[]): string {
  return path
    .split(delimiter)
    .filter((d) => isAbsolute(d) && !writable.some((root) => inside(realPath(d), root)))
    .join(delimiter);
}

export class Broker {
  readonly token = randomBytes(24).toString('base64url');
  private readonly server: Server;
  private readonly children = new Set<ChildProcess>();
  /** Sessions the agent announced: stopping one of them stops its tools too. */
  private readonly sessions = new Set<string>();

  constructor(private readonly options: BrokerOptions) {
    this.sessions.add(options.session);
    this.server = createServer({ allowHalfOpen: true }, (socket) => this.serve(socket));
  }

  async listen(): Promise<void> {
    const { socket } = this.options;
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(socket, resolve);
    });
    chmodSync(socket, 0o600);
  }

  close(): void {
    this.server.close();
    for (const child of this.children) child.kill();
  }

  private serve(socket: Socket): void {
    let head = Buffer.alloc(0);
    const send = (value: object): void => {
      if (!socket.destroyed) socket.write(`${JSON.stringify(value)}\n`);
    };
    const refuse = (kind: string, reason: string): void => {
      send({ err: Buffer.from(`hawkeye: refused, ${reason}\n`).toString('base64') });
      send({ exit: kind === 'hook' ? 2 : REFUSED });
      socket.end();
    };
    socket.on('error', () => socket.destroy());
    const onData = (chunk: Buffer): void => {
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf('\n');
      if (end === -1) {
        if (head.length > 4 * 1024 * 1024) socket.destroy();
        return;
      }
      socket.off('data', onData);
      socket.pause();
      let request: BrokerRequest;
      try {
        request = JSON.parse(head.subarray(0, end).toString('utf8')) as BrokerRequest;
      } catch {
        return void socket.destroy();
      }
      const given = Buffer.from(String(request.token));
      const token = Buffer.from(this.token);
      if (given.length !== token.length || !timingSafeEqual(given, token))
        return void socket.destroy();
      try {
        const problem = this.check(request);
        if (problem) return refuse(request.kind, problem);
        this.start(request, socket, head.subarray(end + 1), send);
      } catch (error) {
        refuse(request.kind, error instanceof Error ? error.message : String(error));
      }
    };
    socket.on('data', onData);
  }

  /** Why this request is refused, or null. */
  private check(request: BrokerRequest): string | null {
    const { args, cwd, env, kind } = request;
    if (!Array.isArray(args) || args.some((a) => typeof a !== 'string' || a.includes('\0')))
      return 'not a list of arguments';
    if (typeof cwd !== 'string' || !inside(realPath(cwd), realPath(this.options.project)))
      return 'governed commands only run inside the project';
    if (kind === 'hook')
      return args.length === 4 &&
        args[0] === '--source' &&
        /^(claude|codex)$/.test(args[1]!) &&
        args[2] === '--event' &&
        /^\w{1,40}$/.test(args[3]!)
        ? null
        : 'not a hook';
    if (kind === 'passport')
      return args[0] === 'delegate' && env?.HAWKEYE_PASSPORT
        ? null
        : 'only a delegation is possible';
    if (kind !== 'shim') return 'unknown request';

    const [tool = '', dash, ...rest] = args;
    if (dash !== '--' || !BROKERED.includes(tool))
      return `${tool} would run code of the project with your credentials. Run it from a terminal that is not contained, or from your CI`;
    const forbidden = Object.keys(env ?? {}).find(
      (name) => FORBIDDEN.test(name) && env[name] !== this.options.env[name],
    );
    if (forbidden) return `${forbidden} was changed inside the contained session`;
    const { hints } = classify(tool, rest);
    for (const name of ['kubeconfig', 'server', 'endpoint'])
      if (hints[name]) return `a contained session cannot choose the ${name}`;
    const { store } = this.options.guard;
    for (const id of this.sessions) {
      const stop = store.stopped(id);
      if (stop) return `this session was stopped by ${stop.by}: ${stop.reason}`;
    }
    return null;
  }

  private environment(request: BrokerRequest): NodeJS.ProcessEnv {
    const { env, project, agent, session, writable, toolProfile } = this.options;
    const out: NodeJS.ProcessEnv = {
      ...env,
      PATH: trustedPath(env.PATH ?? '', writable),
      HAWKEYE_AGENT: agent,
      HAWKEYE_SESSION: session,
      CLAUDE_PROJECT_DIR: project,
    };
    // Would load code, or write where the agent decides.
    for (const name of ['NODE_OPTIONS', 'CLAUDE_ENV_FILE', 'HAWKEYE_TOOL_PROFILE'])
      delete out[name];
    const passport = request.env?.HAWKEYE_PASSPORT;
    if (typeof passport === 'string') out.HAWKEYE_PASSPORT = passport.slice(0, 100);
    if (request.kind === 'shim') {
      out.HAWKEYE_TOOL_PROFILE = toolProfile;
      for (const [name, value] of Object.entries(request.env ?? {})) {
        if (PLACE.test(name) && /^[\w.@/+-]{1,128}$/.test(String(value))) out[name] = String(value);
        if (name === 'HAWKEYE_INTENT') out[name] = String(value).slice(0, 500);
      }
    }
    return out;
  }

  private start(
    request: BrokerRequest,
    socket: Socket,
    first: Buffer,
    send: (value: object) => void,
  ): void {
    const command = request.kind === 'hook' ? 'hook-handler' : request.kind;
    const child = spawn(process.execPath, [CLI_ENTRY, command, ...request.args], {
      cwd: realPath(request.cwd),
      env: this.environment(request),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.children.add(child);
    child.stdin.on('error', () => {
      // It stopped reading early. Its exit code says the rest.
    });
    let seen = first.toString('utf8');
    if (first.length > 0) child.stdin.write(first);
    socket.on('data', (chunk: Buffer) => {
      if (request.kind === 'hook' && seen.length < 1_000_000) seen += chunk.toString('utf8');
      child.stdin.write(chunk);
    });
    socket.on('end', () => {
      if (request.kind === 'hook') this.remember(seen);
      child.stdin.end();
    });
    socket.resume();
    child.stdout.on('data', (c: Buffer) => send({ out: c.toString('base64') }));
    child.stderr.on('data', (c: Buffer) => send({ err: c.toString('base64') }));
    // The agent gave up: do not leave a command running for nobody.
    socket.on('close', () => child.exitCode === null && child.kill());
    child.on('error', (error) => {
      send({ err: Buffer.from(`hawkeye: ${error.message}\n`).toString('base64') });
      send({ exit: request.kind === 'hook' ? 2 : REFUSED });
      socket.end();
    });
    child.on('close', (code) => {
      this.children.delete(child);
      send({ exit: code ?? 1 });
      socket.end();
    });
  }

  private remember(input: string): void {
    const id = /"session_id"\s*:\s*"([\w.:-]{1,200})"/.exec(input)?.[1];
    if (id && this.sessions.size < 1000) this.sessions.add(id);
  }
}
