/** hawkeye serve and hawkeye access: the dashboard, its API and who may use them. */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import { connect } from 'node:net';
import type { TLSSocket } from 'node:tls';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import chalk from 'chalk';
import { Command, Option } from 'commander';
import { WebSocketServer, type WebSocket } from 'ws';
import { Storage } from '@mklamine/hawkeye-core';
import { GuardStore } from '@mklamine/hawkeye-core/protection';
import { loadConfig } from '../config.js';
import { findProject, version } from '../guard.js';
import {
  allows,
  createLink,
  createToken,
  endAppAccess,
  identify,
  isAllowedOrigin,
  listAccess,
  revokeAccess,
  ROLES,
  signIn,
  type Identity,
  type Role,
} from '../server/access.js';
import { handleApi, handlePostApi } from '../server/api.js';
import { ControlApi } from '../server/control-api.js';
import { GuardApi, type Reply } from '../server/guard-api.js';
import { ManageApi } from '../server/manage-api.js';
import { watchActivity } from '../server/live.js';
import { nativeChannel, notifyApp } from '../server/native.js';
import { loadPages } from '../server/pages.js';
import { ProofApi } from '../server/proof-api.js';
import { person, refuseInsideAgent } from './control.js';
import { coverage, machineFolder } from '../workspaces.js';
import { initProject } from './init.js';

const MAX_BODY = 5 * 1024 * 1024;

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

/** What an operator may do. Every other change needs an administrator. */
const OPERATOR_ACTIONS =
  /^\/api\/(approvals\/[0-9a-f]{8}|allowed\/revoke|work\/stop|policy\/test|packages\/scan|journal\/check|passports\/[0-9a-f]{8}\/revoke|policy\/check|sentinel\/scan|incidents\/[0-9a-f]{8}\/(close|pause|continue)|apps\/inspect|explain|stop|resume|freeze|unfreeze|ingest|sessions\/[^/]+\/end)$/;

const isLoopback = (host: string): boolean => ['127.0.0.1', '::1', 'localhost'].includes(host);

export interface DashboardOptions {
  native?: () => boolean;
  project: string;
  storage: Storage;
  store: GuardStore;
  /** Folder of the built dashboard. */
  files: string;
  /** Certificate and key, to answer in https. */
  tls?: { cert: string; key: string };
  /** Answers other addresses first, and says if it did. */
  route?: (req: IncomingMessage, res: ServerResponse) => Promise<boolean>;
}

/** One project, with everything that answers about it. */
interface Served {
  project: string;
  storage: Storage;
  guard: GuardApi;
  control: ControlApi;
  proof: ProofApi;
  manage: ManageApi;
  stopWatching: () => void;
}

async function readBody(req: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function createDashboard({
  project,
  storage,
  store,
  files,
  tls,
  route,
  native,
}: DashboardOptions): {
  answer: (req: IncomingMessage, res: ServerResponse) => void;
  server: Server;
  close: () => void;
} {
  const open = (path: string, sessions: Storage): Served => {
    const guard = new GuardApi(store, path, sessions);
    return {
      project: path,
      storage: sessions,
      guard,
      control: new ControlApi(store, path, () => guard.verify()),
      proof: new ProofApi(store, path, () => guard.verify(true)),
      manage: new ManageApi(store, path, sessions, project),
      stopWatching: watchActivity({
        storage: sessions,
        store,
        project: path,
        broadcast,
        watched: () => !!native || clients.size > 0,
      }),
    };
  };
  const pages = loadPages(files);
  const clients = new Map<WebSocket, IncomingMessage>();
  const broadcast = (message: Record<string, unknown>): void => {
    if (native?.()) notifyApp({ event: message });
    const data = JSON.stringify(message);
    for (const [client, req] of clients) {
      // The access may have ended since this page was opened.
      if (!identify(store, req)) client.terminate();
      else if (client.readyState === client.OPEN) client.send(data);
    }
  };

  const first = open(project, storage);
  const others = new Map<string, Served>();
  /** The project a page looks at. Only one that Hawkeye knows: a path of a request opens nothing. */
  function served(req: IncomingMessage): Served | null {
    const wanted = req.headers['x-hawkeye-project'];
    if (typeof wanted !== 'string' || !wanted) return first;
    let path: string;
    try {
      path = decodeURIComponent(wanted);
    } catch {
      return null;
    }
    if (path === project) return first;
    if (!first.manage.knownProjects().includes(path)) return null;
    const found = others.get(path);
    if (found) return found;
    const next = open(path, new Storage(join(path, '.hawkeye', 'traces.db')));
    others.set(path, next);
    return next;
  }

  const send = (res: ServerResponse, { status, body }: Reply): void => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  async function api(req: IncomingMessage, res: ServerResponse, url: string): Promise<void> {
    const { pathname, searchParams } = new URL(url, 'http://localhost');
    if (pathname === '/api/health') return send(res, { status: 200, body: { ok: true, version } });
    if (!isAllowedOrigin(req))
      return send(res, { status: 403, body: { error: 'Origin not allowed' } });
    const who = identify(store, req);
    if (!who)
      return send(res, { status: 401, body: { error: 'Sign in with `hawkeye access link`' } });

    const place = served(req);
    if (!place) return send(res, { status: 410, body: { error: 'This project is not here' } });
    const { guard, control, proof, manage } = place;

    if (
      native &&
      pathname === '/api/home' &&
      place.project !== machineFolder(store) &&
      req.method === 'GET' &&
      store.get('app.project') !== place.project
    )
      store.set('app.project', place.project);
    if (req.method === 'GET') {
      if (pathname === '/api/me') return send(res, { status: 200, body: who });
      const reply =
        (await guard.get(pathname, searchParams)) ??
        (await control.get(pathname, searchParams)) ??
        (await proof.get(pathname, searchParams, who)) ??
        manage.get(pathname, searchParams, who);
      if (reply && pathname === '/api/home')
        return send(res, {
          ...reply,
          body: {
            ...(reply.body as object),
            updated: pages.updated(),
            machineOnly: place.project === machineFolder(store),
          },
        });
      if (reply) return send(res, reply);
      return handleApi(url, place.storage, res, place.project);
    }
    if (req.method !== 'POST') return send(res, { status: 405, body: { error: 'Not allowed' } });

    const needed: Role = OPERATOR_ACTIONS.test(pathname) ? 'operator' : 'admin';
    if (!allows(who.role, needed))
      return send(res, { status: 403, body: { error: `This needs the role ${needed}` } });
    // A form on another site cannot send this type without a check by the browser.
    if (!/^application\/json\b/.test(req.headers['content-type'] ?? ''))
      return send(res, { status: 415, body: { error: 'Send application/json' } });
    const body = await readBody(req);
    if (body === null) return send(res, { status: 413, body: { error: 'More than 5 MB' } });
    let parsed: unknown;
    try {
      parsed = JSON.parse(body || '{}');
    } catch {
      return send(res, { status: 400, body: { error: 'Invalid JSON' } });
    }
    if (typeof parsed !== 'object' || parsed === null)
      return send(res, { status: 400, body: { error: 'Send a JSON object' } });
    const input = parsed as Record<string, unknown>;
    const reply =
      guard.post(pathname, input, who) ??
      (await control.post(pathname, input, who)) ??
      (await proof.post(pathname, input, who)) ??
      (await manage.post(pathname, input, who));
    if (reply) {
      broadcast({ type: 'guard' });
      return send(res, reply);
    }
    return handlePostApi(pathname, parsed, place.storage, res, broadcast, {
      project: place.project,
      store,
      who,
    });
  }

  function login(req: IncomingMessage, res: ServerResponse, url: string): void {
    const code = new URL(url, 'http://localhost').searchParams.get('code') ?? '';
    const secure =
      req.headers['x-forwarded-proto'] === 'https' ||
      (req.socket as Partial<TLSSocket>).encrypted === true;
    const cookie = signIn(store, code, secure);
    if (cookie) {
      res.writeHead(303, { 'Set-Cookie': cookie, Location: '/', 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    res.writeHead(303, { Location: '/?link=expired', 'Cache-Control': 'no-store' });
    res.end();
  }

  const answer = (req: IncomingMessage, res: ServerResponse): void => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
    const url = req.url ?? '/';
    const work = async (): Promise<void> => {
      if (await route?.(req, res)) return;
      if (url.startsWith('/api/')) return api(req, res, url);
      if (url.startsWith('/login?')) return login(req, res, url);
      return pages.send(url, res);
    };
    work().catch((error: unknown) => {
      process.stderr.write(`hawkeye serve: ${String(error)}\n`);
      if (!res.headersSent) send(res, { status: 500, body: { error: 'Internal error' } });
      else res.end();
    });
  };
  const server = tls
    ? createSecureServer({ ...tls, minVersion: 'TLSv1.2' }, answer)
    : createServer(answer);

  const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  server.on('upgrade', (req, socket, head) => {
    if (req.url !== '/ws' || !isAllowedOrigin(req) || !identify(store, req)) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      return;
    }
    sockets.handleUpgrade(req, socket, head, (client) => {
      clients.set(client, req);
      client.on('close', () => clients.delete(client));
      client.on('error', () => clients.delete(client));
    });
  });

  return {
    server,
    answer,
    close: () => {
      for (const { stopWatching } of [first, ...others.values()]) stopWatching();
      for (const other of others.values()) other.storage.close();
      for (const client of clients.keys()) client.terminate();
      sockets.close();
      server.close();
      server.closeAllConnections();
    },
  };
}

/**
 * True when `localhost` already leads to another program. The system lets two of them share a port,
 * one for IPv4 and one for IPv6, and the browser then opens the wrong one.
 */
async function answersOnLocalhost(port: number): Promise<boolean> {
  const answers = await Promise.all(
    ['127.0.0.1', '::1'].map(
      (host) =>
        new Promise<boolean>((done) => {
          const socket = connect({ port, host, timeout: 500 });
          const end = (answer: boolean): void => {
            socket.destroy();
            done(answer);
          };
          socket
            .once('connect', () => end(true))
            .once('timeout', () => end(false))
            .once('error', () => end(false));
        }),
    ),
  );
  return answers.includes(true);
}

/** Tries the next ports when one is taken. It never stops the program that holds it. */
export async function listen(server: Server, port: number, host: string): Promise<number> {
  const local = isLoopback(host) || host === '0.0.0.0' || host === '::';
  for (let candidate = port; ; candidate++) {
    if (local && candidate !== 0 && candidate - port < 10 && (await answersOnLocalhost(candidate)))
      continue;
    try {
      await new Promise<void>((done, fail) => {
        server.once('error', fail);
        server.listen(candidate, host, () => {
          server.off('error', fail);
          done();
        });
      });
      const address = server.address();
      return typeof address === 'object' && address ? address.port : candidate;
    } catch (error) {
      const taken = (error as NodeJS.ErrnoException).code === 'EADDRINUSE';
      if (!taken || candidate - port >= 10) throw error;
    }
  }
}

export function dashboardFolder(): string | null {
  // In the repository, then inside the published package.
  return (
    [
      join(import.meta.dirname, '..', '..', '..', 'dashboard', 'dist'),
      join(import.meta.dirname, '..', '..', 'dashboard'),
    ].find((folder) => existsSync(join(folder, 'index.html'))) ?? null
  );
}

function openBrowser(url: string): void {
  const [command, ...args] =
    process.platform === 'darwin'
      ? ['open', url]
      : process.platform === 'win32'
        ? ['cmd', '/c', 'start', '', url]
        : ['xdg-open', url];
  spawn(command!, args, { stdio: 'ignore', detached: true })
    .on('error', () => {})
    .unref();
}

/**
 * This folder when it is prepared, else the last project where an agent worked. The first time ever,
 * this folder is prepared: a person who types `serve` in it wants to see something.
 */
export function startProject(here: string, store: GuardStore, home = homedir()): string | null {
  const ready = (path: string): boolean => path !== home && existsSync(join(path, '.hawkeye'));
  if (ready(here)) return here;
  const last = store.projects(0).find(ready);
  if (last) return last;
  if (here === home || dirname(here) === here) return null;
  initProject(here);
  return here;
}

export const serveCommand = new Command('serve')
  .description('open the dashboard')
  .option('-p, --port <number>', 'port', '4242')
  .option('-H, --host <address>', 'address to listen on', '127.0.0.1')
  .option('--no-open', 'do not open the browser')
  .addOption(new Option('--app', 'obsolete Mac app').hideHelp())
  .addOption(new Option('--native', 'use private pipes for the Mac app').hideHelp())
  .action(
    async (options: {
      port: string;
      host: string;
      open: boolean;
      app?: boolean;
      native?: boolean;
    }) => {
      if (options.app) {
        console.error(
          'This Mac app needs an update. Quit it and run hawkeye app install in your terminal.',
        );
        process.exitCode = 1;
        return;
      }
      if (options.native) refuseInsideAgent();
      const files = dashboardFolder();
      if (!files) {
        console.error(chalk.red('  The dashboard is not built. Run `pnpm build`.'));
        process.exitCode = 1;
        return;
      }
      const store = new GuardStore();
      const here = options.native ? process.cwd() : findProject(process.cwd());
      const last = options.native && here === homedir() ? store.get('app.project') : null;
      let project: string | null;
      if (options.native && here !== homedir() && dirname(here) !== here) {
        // An explicit choice in the folder panel wins over an older project.
        initProject(here);
        project = here;
      } else {
        project =
          last &&
          last !== homedir() &&
          store.projects(0).includes(last) &&
          existsSync(join(last, '.hawkeye'))
            ? last
            : startProject(here, store);
      }
      if (options.native && (!project || project === coverage(store)?.root))
        project = machineFolder(store);
      if (!project) {
        console.error(
          chalk.red('  Go to the folder of a project, then type `hawkeye serve` again.'),
        );
        store.close();
        process.exitCode = 1;
        return;
      }
      const machine = project === machineFolder(store);
      const storage = new Storage(machine ? ':memory:' : join(project, '.hawkeye', 'traces.db'));
      let cookie = '';
      const dashboard = createDashboard({
        project,
        storage,
        store,
        files,
        native: options.native ? () => !!identify(store, { headers: { cookie } }) : undefined,
      });
      const stop = (): void => {
        if (options.native) endAppAccess(store);
        dashboard.close();
        storage.close();
        store.close();
        process.exit(0);
      };
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
      if (options.native) {
        endAppAccess(store);
        if (!machine) {
          store.seen(project);
          store.set('app.project', project);
        }
        const code = createLink(store, { name: person(), role: 'admin' }, true);
        cookie = signIn(store, code, false)!.split(';')[0]!;
        notifyApp({ ready: true, project: machine ? null : project });
        nativeChannel(cookie, dashboard.answer, stop);
        return;
      }
      let port: number;
      try {
        port = await listen(dashboard.server, Number(options.port), options.host);
      } catch (error) {
        console.error(chalk.red(`  Cannot listen: ${(error as Error).message}`));
        process.exit(1);
      }
      const base = `http://localhost:${port}`;
      const link = `${base}/login?code=${createLink(store, { name: person(), role: 'admin' })}`;
      const terminal = process.stdout.isTTY === true;
      console.log('');
      console.log(`  ${chalk.green('Hawkeye')} ${chalk.dim(project)}`);
      if (port !== Number(options.port))
        console.log(
          chalk.yellow(
            `  Port ${options.port} is taken, maybe by an older Hawkeye. This one uses ${port}.`,
          ),
        );
      console.log(`  ${chalk.cyan(base)}`);
      // Not in a log file, where another program could use it.
      if (terminal) console.log(`  Sign in, once, within 10 minutes: ${chalk.cyan(link)}`);
      else console.log('  To sign in: hawkeye access link');
      if (!isLoopback(options.host))
        console.log(
          chalk.yellow('  Reachable from the network without encryption: put it behind HTTPS.'),
        );
      console.log(chalk.dim('  Ctrl+C to stop'));
      console.log('');
      if (options.open && terminal && loadConfig(project).dashboard?.openBrowser !== false)
        openBrowser(link);
    },
  );

// ── hawkeye access ──

const roleOption = (fallback: Role): Option =>
  new Option('--role <role>', 'viewer reads, operator approves and stops, admin changes settings')
    .choices([...ROLES])
    .default(fallback);

function withStore(action: (store: GuardStore) => void): void {
  refuseInsideAgent();
  const store = new GuardStore();
  try {
    action(store);
  } finally {
    store.close();
  }
}

export const accessCommand = new Command('access')
  .description('decide who can use the dashboard')
  .addCommand(
    new Command('link')
      .description('create a link that signs in one browser, once, within 10 minutes')
      .option('--name <name>', 'person, written in the audit log', person())
      .addOption(roleOption('admin'))
      .option('--url <url>', 'address of the dashboard', 'http://localhost:4242')
      .action((options: Identity & { url: string }) =>
        withStore((store) => {
          const code = createLink(store, { name: options.name, role: options.role });
          console.log(`  ${options.url.replace(/\/$/, '')}/login?code=${code}`);
        }),
      ),
  )
  .addCommand(
    new Command('token')
      .description('create a token for a script. It is shown once')
      .requiredOption('--name <name>', 'what uses it, written in the audit log')
      .addOption(roleOption('viewer'))
      .option('--days <n>', 'days before it ends', '90')
      .action((options: Identity & { days: string }) =>
        withStore((store) => {
          const days = Number(options.days);
          if (!(days > 0)) throw new Error('--days must be more than 0');
          console.log(createToken(store, { name: options.name, role: options.role }, days));
        }),
      ),
  )
  .addCommand(
    new Command('list').description('show browsers and tokens').action(() =>
      withStore((store) => {
        const grants = listAccess(store);
        if (grants.length === 0) console.log('  Nobody has access yet.');
        for (const g of grants)
          console.log(
            `  ${chalk.bold(g.id)}  ${g.role.padEnd(8)}  ${g.kind.padEnd(7)}  ${g.name}  ${chalk.dim(g.expires ? `until ${new Date(g.expires).toISOString().slice(0, 10)}` : '')}`,
          );
      }),
    ),
  )
  .addCommand(
    new Command('remove')
      .description('end the access of a person, a browser or a token')
      .argument('<name or id>')
      .action((target: string) =>
        withStore((store) => {
          const count = revokeAccess(store, target, person());
          console.log(`  ${count} removed.`);
          if (count === 0) process.exitCode = 1;
        }),
      ),
  );
