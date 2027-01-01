/**
 * What used to need a terminal: projects and hooks, work sessions, permissions, people, keys,
 * traps, tools, packages, the background service, the team and the cluster.
 *
 * It calls the same functions as the commands, and adds two things a terminal gives by itself: the
 * name of the person in the journal, and their code for what lowers the protection.
 */

import { createPrivateKey, generateKeyPairSync } from 'node:crypto';
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { iocStats, loadIocDatabase, scanPackages, updateFromFeed } from '@mklamine/hawkeye-core';
import type { Storage } from '@mklamine/hawkeye-core';
import { GOVERNED_TOOLS, publicKeyText, verifyJournal } from '@mklamine/hawkeye-core/governor';
import type { ExportFormat, GuardStore } from '@mklamine/hawkeye-core/protection';
import { admissionCertificate, clusterFile } from '../commands/admission.js';
import { auditText } from '../commands/control.js';
import { sessionText } from '../commands/export.js';
import { initProject } from '../commands/init.js';
import { select, sentTo } from '../commands/journal.js';
import { installService, serviceFor, uninstallService } from '../commands/monitor.js';
import { pushTrace, sessionTrace } from '../commands/otel-export.js';
import { restartSession } from '../commands/restart.js';
import { addThreat, hasLegacyHook, removeLegacyHook } from '../commands/shield.js';
import { workReport } from '../commands/work.js';
import { loadConfig } from '../config.js';
import { addApprover, approvers, removeApprover } from '../governor/approvers.js';
import {
  DEFAULT_TOOLS,
  installedShims,
  installShims,
  realBinary,
  removeShims,
} from '../governor/shims.js';
import { parsePolicy, signSource, trustSignerKey } from '../governor/signed.js';
import { endWork, grants, MOST_HOURS, startWork, takeBack } from '../grants.js';
import { Guard, projectTrust, readProjectConfig } from '../guard.js';
import {
  configureAutomatic,
  buildHookConfig,
  hookStates,
  installHooks,
  removeOldCodexBlock,
  uninstallHooks,
  type HookScope,
  type HookTarget,
} from '../hook-config.js';
import { coverage, covers, discover, machineFolder, parseCoverage } from '../workspaces.js';
import { appState, installApp, removeApp } from '../mac-app.js';
import { addKey, DOOR_PORT, keys, PROVIDERS, removeKey } from '../key-door.js';
import { proxyServer } from '../mcp-config.js';
import { monitorAlive } from '../monitor.js';
import {
  configToPolicy,
  generateTemplate,
  loadPolicy,
  policyExists,
  policyToYaml,
  savePolicy,
  validatePolicy,
  yamlToPolicy,
  type PolicyFile,
} from '../policy.js';
import { join as joinTeam, leave, sync } from '../team/member.js';
import { invitation, removeMachine } from '../team/server.js';
import { plantHoneytokens, removeHoneytokens } from '../watch/honeytokens.js';
import {
  createLink,
  createToken,
  listAccess,
  revokeAccess,
  ROLES,
  type Identity,
} from './access.js';
import type { Reply } from './guard-api.js';
import { PLACES } from './parity.js';
import { prove } from './prove.js';

type Body = Record<string, unknown>;
type Action = (body: Body, who: Identity) => unknown;

const DAY = 24 * 60 * 60_000;
const ok = (body: unknown): Reply => ({ status: 200, body });
const bad = (error: string, status = 400): Reply => ({ status, body: { error } });

/** One line written by a person. */
const line = (value: unknown, max = 200): string =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';
/** A text that is refused when it is too long, never cut: half a policy is another policy. */
const whole = (value: unknown, what: string, max = 500_000): string => {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${what} is empty`);
  if (value.length > max) throw new Error(`${what} is too long`);
  return value;
};
const oneOf = <T extends string>(value: unknown, list: readonly T[], what: string): T => {
  if (!list.includes(value as T)) throw new Error(`${what} must be one of: ${list.join(', ')}`);
  return value as T;
};
const days = (value: unknown, fallback: number, most: number): number =>
  Math.min(Math.max(Number(value) || fallback, 1), most);
const ago = (n: number): string => new Date(Date.now() - n * DAY).toISOString();

/**
 * What lowers the protection, gives somebody rights, opens the machine to another one or sends a
 * session away. Once a
 * person is registered, their own code is needed: a program that can click does not have it.
 */
export const NEEDS_CODE = new Set([
  'access/link',
  'access/token',
  'approvers/add',
  'approvers/remove',
  'governor/shims/remove',
  'governor/trust-signer',
  'hooks/remove',
  'projects/coverage',
  'projects/coverage/stop',
  'journal/prune',
  'mcp/direct',
  'policies/replace',
  'send',
  'service/remove',
  'team/invite',
  'team/join',
  'team/leave',
  'team/remove',
  'traps/remove',
  'trust',
  'work/start',
]);

export class ManageApi {
  constructor(
    private readonly store: GuardStore,
    private readonly project: string,
    private readonly storage: Storage,
    /** Project the dashboard was started in: always in the list. */
    private readonly first = project,
  ) {}

  // ── Read ──

  /** Folders where Hawkeye was prepared, the one on the screen first. */
  knownProjects(): string[] {
    // The account itself has a `.hawkeye` too: it is the state of Hawkeye, not a project.
    return [...new Set([this.first, this.project, ...this.store.projects(0)])].filter(
      (path) => path !== homedir() && existsSync(join(path, '.hawkeye')),
    );
  }

  private projects(admin: boolean): Reply {
    const scope = coverage(this.store);
    const known = this.knownProjects().filter(
      (path) => path !== machineFolder(this.store) && path !== scope?.root,
    );
    const scan = admin && scope ? discover(scope) : { paths: [], incomplete: false };
    const installed = hookStates(this.project, true).filter(
      (s) => s.scope === 'user' && (s.guards || s.problem),
    );
    return ok({
      current: this.project,
      machine: this.project === machineFolder(this.store),
      coverage: admin ? scope : null,
      incomplete: scan.incomplete,
      projects: [...new Set([...known, ...scan.paths])].map((path) => ({
        discovered: !known.includes(path),
        covered: scope ? covers(scope, path) : false,
        path,
        hooks: !known.includes(path)
          ? []
          : hookStates(path, true)
              .filter((s) => s.scope !== 'user' && (s.guards || s.problem))
              .map(({ target, scope, guards, failsClosed, records, problem }) => ({
                target,
                scope,
                guards,
                failsClosed,
                records,
                problem,
              })),
      })),
      everywhere: installed.map(({ target, guards, failsClosed, records, problem, command }) => ({
        automatic: command.endsWith(' --automatic'),
        target,
        guards,
        failsClosed,
        records,
        problem,
      })),
    });
  }

  /** Folders that start like what the person types. A browser cannot give the path of a folder. */
  private folders(typed: string): Reply {
    const text = typed.replace(/^~(?=\/|$)/, homedir());
    if (!isAbsolute(text)) return ok({ folders: [] });
    const [parent, start] = text.endsWith('/')
      ? [text, '']
      : [dirname(text), text.slice(dirname(text).length).replace(/^\//, '').toLowerCase()];
    try {
      return ok({
        folders: readdirSync(parent, { withFileTypes: true })
          .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
          .filter((d) => d.name.toLowerCase().startsWith(start))
          .map((d) => join(parent, d.name))
          .sort()
          .slice(0, 50),
      });
    } catch {
      return ok({ folders: [] });
    }
  }

  /** What a person allowed here, beyond one exact action. */
  private allowed(): Reply {
    const { store, project } = this;
    const config = readProjectConfig(project) ?? {};
    const { needed, hash } = projectTrust(config, project);
    // The name of a list says nothing: a person accepts what is in it.
    const whole = needed.map((name) =>
      name === 'trustedHosts' || name === 'allowedPaths'
        ? `${name}: ${(config.protection?.[name] ?? []).join(', ')}`
        : name,
    );
    return ok({
      project,
      work: workReport(store, project),
      mostHours: MOST_HOURS,
      grants: grants(store, project),
      approvals: store
        .approvals('approved')
        .filter((a) => a.project === project && a.scope !== 'once')
        .map(({ id, agent, tool, action, scope, decidedBy, decidedAt }) => ({
          id,
          agent,
          tool,
          action,
          scope,
          decidedBy,
          decidedAt,
        })),
      trust: {
        needed: whole,
        hash,
        trusted: needed.length === 0 || store.isTrusted(project, hash),
      },
      needsCode: approvers(store).length > 0,
    });
  }

  private people(who: Identity): Reply {
    return ok({
      approvers: approvers(this.store).map((a) => a.name),
      access: who.role === 'admin' ? listAccess(this.store) : null,
      needsCode: approvers(this.store).length > 0,
    });
  }

  /** Never the key, never its pass: only what a person needs to recognise it. */
  private keyList(): Reply {
    const providers = Object.keys(PROVIDERS);
    const open = monitorAlive(this.store);
    try {
      return ok({
        open,
        providers,
        problem: null,
        keys: keys(this.store).map(({ name, host, project, by, at, until }) => ({
          name,
          host,
          project,
          by,
          at,
          until,
        })),
      });
    } catch (error) {
      return ok({ open, providers, problem: (error as Error).message, keys: [] });
    }
  }

  private tools(): Reply {
    const { store } = this;
    const installed = installedShims(store.home);
    let service: { supported: boolean; installed: boolean; file: string | null };
    try {
      const { file } = serviceFor();
      service = { supported: true, installed: existsSync(file), file };
    } catch {
      service = { supported: false, installed: false, file: null };
    }
    return ok({
      shims: GOVERNED_TOOLS.map((tool) => ({
        tool,
        usual: DEFAULT_TOOLS.includes(tool),
        installed: installed.includes(tool),
        found: realBinary(tool) !== null,
      })),
      service: { ...service, running: monitorAlive(store) },
      app: appState(),
      needsCode: approvers(store).length > 0,
    });
  }

  private packages(): Reply {
    const list = loadIocDatabase(this.store.home);
    return ok({ list: iocStats(list), feed: list.feedUrl ?? null, oldHook: hasLegacyHook() });
  }

  private sessionFile(id: string, format: string): Reply {
    const name = `hawkeye-${id.slice(0, 8)}`;
    if (format === 'otlp')
      return ok({
        name: `${name}.otlp.json`,
        text: JSON.stringify(sessionTrace(this.storage, id).payload, null, 2),
      });
    const kind = oneOf(format, ['json', 'html'] as const, 'format');
    return ok({ name: `${name}.${kind}`, text: sessionText(this.storage, id, kind) });
  }

  get(path: string, query: URLSearchParams, who: Identity): Reply | null {
    const get = (name: string): string => query.get(name) ?? '';
    // Paths of the disk, and everything the journal holds.
    const admin = who.role === 'admin';
    try {
      switch (path) {
        case '/api/projects':
          return this.projects(admin);
        case '/api/projects/folders':
          return admin ? this.folders(get('under')) : bad('This needs the role admin', 403);
        case '/api/hooks/file': {
          const target = oneOf(get('target'), ['claude', 'codex'] as const, 'target');
          return ok({
            text: JSON.stringify({ hooks: buildHookConfig(target, 'hawkeye') }, null, 2),
          });
        }
        case '/api/allowed':
          return this.allowed();
        case '/api/people':
          return this.people(who);
        case '/api/keys':
          return this.keyList();
        case '/api/tools':
          return this.tools();
        case '/api/packages':
          return this.packages();
        case '/api/commands':
          return ok(PLACES);
        case '/api/journal/sent':
          return ok(sentTo(select(this.store, { since: ago(days(get('days'), 7, 90)) })));
        case '/api/journal/raw': {
          if (!admin) return bad('This needs the role admin', 403);
          const format = oneOf<ExportFormat>(get('format'), ['jsonl', 'ocsf', 'otlp'], 'format');
          return ok(
            auditText(
              this.store,
              format,
              get('days') ? ago(days(get('days'), 30, 3650)) : undefined,
            ),
          );
        }
        case '/api/policies/file': {
          const shared = loadPolicy(this.project);
          const made = shared ?? { ...configToPolicy(loadConfig(this.project)), name: 'exported' };
          return ok({ exists: policyExists(this.project), text: policyToYaml(made) });
        }
      }
      const session = /^\/api\/sessions\/([^/]+)\/file$/.exec(path);
      return session ? this.sessionFile(decodeURIComponent(session[1]!), get('format')) : null;
    } catch (error) {
      return bad((error as Error).message);
    }
  }

  // ── Change ──

  private note(who: Identity, reason: string, more: { action?: string; project?: string } = {}) {
    this.store.append({ kind: 'policy', actor: who.name, tool: 'dashboard', reason, ...more });
  }

  private readonly actions: Record<string, Action> = {
    'projects/coverage': (body, who) => {
      const scope = parseCoverage(body);
      configureAutomatic(this.store, this.project, scope);
      this.note(who, 'Automatic agent checks updated', { action: JSON.stringify(scope) });
      return scope;
    },
    'projects/coverage/stop': (_, who) => {
      configureAutomatic(this.store, this.project, null);
      this.note(who, 'Automatic agent checks stopped');
    },
    'projects/add': ({ folder }) => {
      const typed = line(folder, 1000).replace(/^~(?=\/|$)/, homedir());
      if (!isAbsolute(typed)) throw new Error('Write the whole path of the folder');
      if (!existsSync(typed) || !statSync(typed).isDirectory()) throw new Error('No such folder');
      const path = realpathSync(resolve(typed));
      // Hawkeye looks for the project from the folder of the agent up, and never stops at these.
      if (path === realpathSync(homedir()) || dirname(path) === path)
        throw new Error('Choose the folder of a project, not your whole account');
      const written = initProject(path);
      this.store.seen(path);
      return { path, written: written ?? [] };
    },

    'hooks/install': (body, who) => {
      const { target, scope, project } = this.hookPlace(body);
      if (scope === 'user' && coverage(this.store))
        throw new Error('Use automatic protection to change the account scope');
      const file = installHooks(target, scope, {
        project,
        guardrailsOnly: body.guardrailsOnly === true,
      });
      if (target === 'codex') removeOldCodexBlock(project);
      this.note(who, `Hooks of ${target} installed`, { action: file, project });
      return { file };
    },
    'hooks/remove': (body, who) => {
      const { target, scope, project } = this.hookPlace(body);
      const done = uninstallHooks(target, scope, project);
      if (!done || done.removed === 0) throw new Error('No hook of Hawkeye there');
      this.note(who, `Hooks of ${target} removed: its actions are no longer checked`, {
        action: done.file,
        project,
      });
      return done;
    },

    'work/start': ({ hours, why }, who) =>
      startWork(this.store, this.project, who.name, Number(hours), line(why, 300)),
    'work/stop': (_, who) => {
      if (!endWork(this.store, this.project, who.name)) throw new Error('No work session is open');
    },
    'allowed/revoke': ({ id }, who) => {
      const wanted = line(id, 20);
      if (!this.store.revoke(wanted, who.name) && !takeBack(this.store, wanted, who.name))
        throw new Error('It is not allowed any more');
    },
    trust: ({ hash }, who) => {
      const now = projectTrust(readProjectConfig(this.project) ?? {}, this.project);
      if (now.needed.length === 0) throw new Error('Nothing in this project needs your trust');
      // Exactly what the person read, not what the file became since.
      if (hash !== now.hash) throw new Error('These settings changed: read them again');
      this.store.trust(this.project, now.hash, who.name);
    },

    'approvers/add': ({ name, newCode }, who) => {
      const added = line(name, 40);
      // With somebody else first, the person who signed in could not answer any more.
      if (approvers(this.store).length === 0 && added !== who.name)
        throw new Error(`Register yourself first, as ${who.name}`);
      addApprover(this.store, added, typeof newCode === 'string' ? newCode : '', who.name);
    },
    'approvers/remove': ({ name }, who) => {
      if (!removeApprover(this.store, line(name, 40), who.name)) throw new Error('Not an approver');
    },
    'access/link': (body, who) => {
      const { name, role } = this.newcomer(body);
      this.store.append({
        kind: 'access',
        actor: who.name,
        reason: `Sign-in link made for ${name}, as ${role}`,
      });
      return { code: createLink(this.store, { name, role }) };
    },
    'access/token': (body, who) => {
      const { name, role } = this.newcomer(body);
      this.store.append({
        kind: 'access',
        actor: who.name,
        reason: `API token made for ${name}, as ${role}`,
      });
      return { token: createToken(this.store, { name, role }, days(body.days, 90, 365)) };
    },
    'access/remove': ({ id }, who) => {
      if (revokeAccess(this.store, line(id, 60), who.name) === 0) throw new Error('No such access');
    },

    'keys/add': (body, who) => {
      const name = line(body.name, 64);
      const provider = body.host
        ? {
            host: line(body.host),
            header: line(body.header) || 'authorization',
            prefix: typeof body.prefix === 'string' ? body.prefix.slice(0, 40) : 'Bearer ',
          }
        : PROVIDERS[line(body.provider)];
      if (!provider) throw new Error('Say which host receives the key');
      const value = typeof body.value === 'string' ? body.value.trim() : '';
      const { host, header, prefix } = provider;
      const pass = addKey(
        this.store,
        { name, project: this.project, host, header, prefix, value, by: who.name },
        days(body.days, 30, 365),
      );
      const door = `http://127.0.0.1:${DOOR_PORT}`;
      const env = 'env' in provider ? provider.env : null;
      return {
        host,
        settings: env ? `${env.key}=${pass}\n${env.url}=${door}${env.path}` : `${door}\n${pass}`,
      };
    },
    'keys/remove': ({ name }, who) => {
      if (!removeKey(this.store, line(name, 64), who.name)) throw new Error('No such key');
    },

    // How many, never where: the page must not become a map of the traps.
    'traps/plant': (_, who) => ({ planted: plantHoneytokens(this.store, who.name).length }),
    'traps/remove': (_, who) => ({ removed: removeHoneytokens(this.store, who.name).length }),

    'governor/shims/install': ({ tools }, who) => {
      const wanted = Array.isArray(tools) ? tools.map((t) => line(t, 40)).filter(Boolean) : [];
      const done = installShims(wanted.length > 0 ? wanted : undefined, this.store.home);
      this.note(who, `Hawkeye is in front of ${done.join(', ')}`);
      return { installed: done };
    },
    'governor/shims/remove': (_, who) => {
      const removed = removeShims(this.store.home);
      if (removed.length === 0) throw new Error('Nothing to remove');
      this.note(who, `Hawkeye is no longer in front of ${removed.join(', ')}`);
      return { removed };
    },
    'governor/keygen': () => {
      const { privateKey, publicKey } = generateKeyPairSync('ed25519');
      return {
        privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }),
        publicKey: publicKeyText(publicKey),
      };
    },
    'governor/sign': async ({ key, source }) => {
      const text = whole(source, 'The policy');
      await parsePolicy(text);
      let signer;
      try {
        signer = createPrivateKey(whole(key, 'The private key', 10_000));
      } catch {
        // Its own message could repeat what was pasted.
        throw new Error('This is not a private key made by Hawkeye');
      }
      return { text: `${JSON.stringify(signSource(text, signer), null, 2)}\n` };
    },
    'governor/trust-signer': ({ name, key }, who) => {
      if (!line(name, 60)) throw new Error('Say who signs');
      trustSignerKey(this.store, line(name, 60), line(key, 1000), who.name);
    },
    'policy/test': async ({ command }) => {
      const guard = await Guard.open(this.project);
      try {
        const { decision, score, signals } = await guard.preview({
          tool: 'Bash',
          input: { command: whole(command, 'The command', 20_000) },
          session: 'test',
          agent: 'test',
          cwd: this.project,
          interactive: true,
        });
        return { decision, score, signals };
      } finally {
        guard.close();
      }
    },
    'policies/create': ({ source }, who) => {
      if (policyExists(this.project)) throw new Error('There is already a file: replace it');
      return this.share(source, who);
    },
    'policies/replace': ({ source }, who) => this.share(source, who),

    'mcp/proxy': ({ server }, who) => {
      const name = line(server, 200);
      proxyServer(this.project, name, true);
      this.note(who, `MCP server ${name} goes through Hawkeye`, { project: this.project });
    },
    'mcp/direct': ({ server }, who) => {
      const name = line(server, 200);
      proxyServer(this.project, name, false);
      this.note(who, `MCP server ${name} no longer goes through Hawkeye`, {
        project: this.project,
      });
    },

    'service/install': (_, who) => {
      const file = installService();
      this.note(who, 'The monitor runs in the background, from each login', { action: file });
      return { file };
    },
    'service/remove': (_, who) => {
      if (!uninstallService()) throw new Error('The service is not installed');
      this.note(who, 'The monitor no longer runs in the background');
    },

    'app/install': async (_, who) => {
      const file = await installApp();
      this.note(who, 'The Mac application is installed', { action: file });
      return { file };
    },
    'app/remove': (_, who) => {
      if (!removeApp()) throw new Error('The application is not installed');
      this.note(who, 'The Mac application is removed');
    },

    'packages/scan': () => {
      const { scanned, threats, duration } = scanPackages(
        this.project,
        loadIocDatabase(this.store.home),
      );
      return { project: this.project, scanned, threats, duration, time: new Date().toISOString() };
    },
    'packages/update': async ({ url }, who) => {
      const feed = line(url, 2000) || loadIocDatabase(this.store.home).feedUrl || '';
      if (!/^https:\/\//i.test(feed)) throw new Error('Give an https address');
      const { added, error } = await updateFromFeed(feed, this.store.home);
      if (error) throw new Error(error);
      this.note(who, `${added} lines added to the list of bad packages`, {
        action: new URL(feed).host,
      });
      return { added };
    },
    // Only packages: the engine does not read the hosts and the files of this list.
    'packages/add': ({ value, description }, who) => {
      const bad = line(value, 300);
      addThreat({
        kind: 'package',
        value: bad,
        severity: 'critical',
        ...(line(description) ? { description: line(description) } : {}),
      });
      this.note(who, 'Known as a bad package from now on', { action: bad });
    },
    'packages/old-hook': () => {
      if (!hasLegacyHook()) throw new Error('Nothing to remove');
      removeLegacyHook();
    },

    'team/invite': ({ name }, who) => {
      const { url, code } = invitation(this.store, line(name, 40), who.name);
      return { url, invitation: code };
    },
    'team/remove': ({ name }, who) => {
      if (!removeMachine(this.store, line(name, 40), who.name)) throw new Error('No such machine');
    },
    'team/join': async ({ url, invitation: given }, who) => {
      const server = await joinTeam(this.store, line(url, 500), line(given, 500), who.name);
      await sync(this.store);
      return { name: server.name, machine: server.machine };
    },
    'team/leave': (_, who) => {
      if (!leave(this.store, who.name)) throw new Error('This machine joined no team');
    },

    'cluster/certificate': ({ hosts }) => ({
      file: admissionCertificate(
        this.store,
        line(hosts, 1000)
          .split(/[\s,]+/)
          .filter(Boolean),
      ),
    }),
    'cluster/file': ({ url, cluster }) =>
      clusterFile(this.store, { url: line(url, 500), cluster: line(cluster, 100) || 'kubernetes' }),

    'journal/check': ({ text, key }) => {
      const { header, ...check } = verifyJournal(
        whole(text, 'The file', 4_000_000),
        line(key, 1000) || undefined,
      );
      return {
        ...check,
        machine: header?.machine ?? null,
        created: header?.created ?? null,
        /** The journal was already changed when somebody exported it. */
        before: header?.source.ok === false ? (header.source.problem ?? 'It was changed') : null,
      };
    },
    'journal/prune': ({ days: keep }, who) => {
      if (!(Number(keep) >= 1)) throw new Error('Keep at least one day');
      return { removed: this.store.prune(ago(Number(keep)), who.name) };
    },
  };

  private hookPlace(body: Body): { target: HookTarget; scope: HookScope; project: string } {
    const project = body.project === undefined ? this.project : line(body.project, 1000);
    if (!this.knownProjects().includes(project)) throw new Error('Add this folder first');
    return {
      target: oneOf(body.target, ['claude', 'codex'] as const, 'target'),
      scope: oneOf(body.scope, ['project', 'local', 'user'] as const, 'scope'),
      project,
    };
  }

  private newcomer(body: Body): Identity {
    const name = line(body.name, 60);
    if (!/^[\w.@ -]+$/.test(name)) throw new Error('A name has letters, digits, and . _ @ - only');
    return { name, role: oneOf(body.role, ROLES, 'role') };
  }

  /** Writes the rules shared through git. Without a text: the rules of this project, or a first list. */
  private share(source: unknown, who: Identity): { rules: number } {
    let policy: PolicyFile;
    if (source === undefined) {
      const config = loadConfig(this.project);
      policy =
        config.guardrails.length > 0
          ? { ...configToPolicy(config), name: 'project' }
          : generateTemplate();
    } else {
      policy = yamlToPolicy(whole(source, 'The file'));
      if (typeof policy !== 'object' || policy === null || !Array.isArray(policy.rules))
        throw new Error('This file has no list of rules');
      const errors = validatePolicy(policy);
      if (errors.length > 0)
        throw new Error(errors.map((e) => `${e.rule}, ${e.field}: ${e.message}`).join('. '));
    }
    savePolicy(this.project, policy);
    this.note(who, `Shared rules written, ${policy.rules.length} in all`, {
      project: this.project,
    });
    return { rules: policy.rules.filter((r) => r.enabled).length };
  }

  private async session(id: string, action: string, body: Body, who: Identity): Promise<unknown> {
    if (action === 'restart') {
      const { id: started } = restartSession(this.storage, this.project, { from: id });
      return { id: started };
    }
    const endpoint = line(body.endpoint, 2000);
    if (!/^https?:\/\//i.test(endpoint)) throw new Error('Give an http or https address');
    const trace = sessionTrace(this.storage, id);
    await pushTrace(endpoint, trace);
    this.note(who, `Session ${id.slice(0, 8)} sent as traces`, {
      action: new URL(endpoint).host,
      project: this.project,
    });
    return { spans: trace.spans };
  }

  async post(path: string, body: Body, who: Identity): Promise<Reply | null> {
    const name = path.replace(/^\/api\//, '');
    const session = /^sessions\/([^/]+)\/(restart|send)$/.exec(name);
    const action = Object.hasOwn(this.actions, name) ? this.actions[name] : undefined;
    if (!action && !session) return null;
    if (NEEDS_CODE.has(session?.[2] ?? name)) {
      const problem = prove(this.store, who, body.code);
      if (problem) return bad(problem, 403);
    }
    try {
      const done = action
        ? await action(body, who)
        : await this.session(decodeURIComponent(session![1]!), session![2]!, body, who);
      return ok(done ?? { ok: true });
    } catch (error) {
      return bad((error as Error).message);
    }
  }
}
