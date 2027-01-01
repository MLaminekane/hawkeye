/** What used to need a terminal. `code`: the personal code, once people are registered. */

import { fetchJson, postJson, type AuditEntry, type Role, type Signal, type Decision } from './api';

export type Target = 'claude' | 'codex';
export type Scope = 'project' | 'local' | 'user';

export interface Hook {
  automatic?: boolean;
  target: Target;
  scope?: Scope;
  guards: boolean;
  failsClosed: boolean;
  records: boolean;
  problem: string | null;
}

export interface Coverage {
  mode: 'folder' | 'account';
  root: string | null;
  excluded: string[];
}
export interface ProjectsData {
  machine?: boolean;
  incomplete?: boolean;
  coverage?: Coverage | null;
  current: string;
  projects: { path: string; hooks: Hook[]; covered?: boolean; discovered?: boolean }[];
  /** Hooks of the account: they check every project. */
  everywhere: Hook[];
}

export interface AllowedData {
  project: string;
  work: {
    work: { by: string; why: string; from: string; until: string };
    open: boolean;
    through: AuditEntry[];
    refused: AuditEntry[];
  } | null;
  mostHours: number;
  grants: { id: string; kind: 'text' | 'host'; label: string; by: string; until: string }[];
  approvals: {
    id: string;
    agent: string;
    action: string;
    scope: string;
    decidedBy: string | null;
  }[];
  trust: { needed: string[]; hash: string; trusted: boolean };
}

export interface PeopleData {
  approvers: string[];
  access:
    | {
        id: string;
        name: string;
        role: Role;
        kind: string;
        expires: number | null;
        /** The Mac application. */
        app?: true;
      }[]
    | null;
}

export interface KeysData {
  /** The door answers only while the monitor runs. */
  open: boolean;
  providers: string[];
  problem: string | null;
  keys: { name: string; host: string; project: string; by: string; until: string }[];
}

export interface ToolsData {
  shims: { tool: string; usual: boolean; installed: boolean; found: boolean }[];
  service: { supported: boolean; installed: boolean; file: string | null; running: boolean };
  app: {
    supported: boolean;
    compiler: boolean;
    installed: boolean;
    outdated: boolean;
    file: string;
  };
}

export interface PackagesData {
  list: {
    totalPackages: number;
    totalVersions: number;
    totalDomains: number;
    totalHashes: number;
    critical: number;
    lastUpdated: string;
  };
  feed: string | null;
  oldHook: boolean;
}

export interface PackageScan {
  project: string;
  scanned: number;
  time: string;
  threats: { indicator: string; severity: string; description: string; reference?: string }[];
}

export interface SentLine {
  address: string;
  decision: 'allow' | 'deny';
  model: boolean;
  read: boolean;
  requests: number;
  bytes: number;
  found: string[];
  entries: number[];
}

export interface CopyCheck {
  ok: boolean;
  entries: number;
  problem: string | null;
  key: string | null;
  machine: string | null;
  created: string | null;
  before: string | null;
}

export interface CommandPlace {
  command: string;
  what: string;
  page?: string;
  why?: string;
}

type Done = Promise<{ ok: boolean }>;
const get = <T>(path: string, values: Record<string, string> = {}): Promise<T> => {
  const query = new URLSearchParams(values).toString();
  return fetchJson<T>(`/api/${path}${query ? `?${query}` : ''}`);
};
const post = <T = { ok: boolean }>(path: string, body: object = {}): Promise<T> =>
  postJson<T>(`/api/${path}`, body);

export const manage = {
  projects: () => get<ProjectsData>('projects'),
  cover: (choice: Coverage, code?: string) =>
    post<Coverage>('projects/coverage', { ...choice, code }),
  stopCoverage: (code?: string) => post('projects/coverage/stop', { code }),
  folders: (under: string) => get<{ folders: string[] }>('projects/folders', { under }),
  addProject: (folder: string) => post<{ path: string }>('projects/add', { folder }),
  installHooks: (place: { target: Target; scope: Scope; project?: string }) =>
    post<{ file: string }>('hooks/install', place),
  removeHooks: (place: { target: Target; scope: Scope; project?: string }, code?: string) =>
    post('hooks/remove', { ...place, code }),
  hookFile: (target: Target) => get<{ text: string }>('hooks/file', { target }),

  allowed: () => get<AllowedData>('allowed'),
  startWork: (hours: number, why: string, code?: string): Done =>
    post('work/start', { hours, why, code }),
  stopWork: () => post('work/stop'),
  revoke: (id: string) => post('allowed/revoke', { id }),
  trust: (hash: string, code?: string) => post('trust', { hash, code }),

  people: () => get<PeopleData>('people'),
  addApprover: (name: string, newCode: string, code?: string) =>
    post('approvers/add', { name, newCode, code }),
  removeApprover: (name: string, code?: string) => post('approvers/remove', { name, code }),
  makeLink: (name: string, role: Role, code?: string) =>
    post<{ code: string }>('access/link', { name, role, code }),
  makeToken: (name: string, role: Role, days: number, code?: string) =>
    post<{ token: string }>('access/token', { name, role, days, code }),
  endAccess: (id: string) => post('access/remove', { id }),

  keys: () => get<KeysData>('keys'),
  addKey: (key: {
    name: string;
    value: string;
    days: number;
    provider?: string;
    host?: string;
    header?: string;
    prefix?: string;
  }) => post<{ host: string; settings: string }>('keys/add', key),
  removeKey: (name: string) => post('keys/remove', { name }),

  tools: () => get<ToolsData>('tools'),
  installShims: (tools: string[]) => post('governor/shims/install', { tools }),
  removeShims: (code?: string) => post('governor/shims/remove', { code }),
  installApp: () => post<{ file: string }>('app/install'),
  removeApp: () => post('app/remove'),
  installService: () => post('service/install'),
  removeService: (code?: string) => post('service/remove', { code }),
  plantTraps: () => post<{ planted: number }>('traps/plant'),
  removeTraps: (code?: string) => post<{ removed: number }>('traps/remove', { code }),

  packages: () => get<PackagesData>('packages'),
  scanPackages: () => post<PackageScan>('packages/scan'),
  updatePackages: (url: string) => post<{ added: number }>('packages/update', { url }),
  addPackage: (value: string, description: string) => post('packages/add', { value, description }),
  removeOldHook: () => post('packages/old-hook'),

  testCommand: (command: string) =>
    post<{ decision: Decision; score: number; signals: Signal[] }>('policy/test', { command }),
  makeSigner: () => post<{ privateKey: string; publicKey: string }>('governor/keygen'),
  sign: (key: string, source: string) => post<{ text: string }>('governor/sign', { key, source }),
  trustSigner: (name: string, key: string, code?: string) =>
    post('governor/trust-signer', { name, key, code }),
  sharedRules: () => get<{ exists: boolean; text: string }>('policies/file'),
  createRules: (source?: string) => post<{ rules: number }>('policies/create', { source }),
  replaceRules: (source: string, code?: string) =>
    post<{ rules: number }>('policies/replace', { source, code }),
  proxy: (server: string) => post('mcp/proxy', { server }),
  unproxy: (server: string, code?: string) => post('mcp/direct', { server, code }),

  invite: (name: string, code?: string) =>
    post<{ url: string; invitation: string }>('team/invite', { name, code }),
  removeMachine: (name: string, code?: string) => post('team/remove', { name, code }),
  joinTeam: (url: string, invitation: string, code?: string) =>
    post<{ name: string }>('team/join', { url, invitation, code }),
  leaveTeam: (code?: string) => post('team/leave', { code }),
  makeCertificate: (hosts: string) => post<{ file: string }>('cluster/certificate', { hosts }),
  clusterFile: (url: string, cluster: string) =>
    post<{ text: string; observe: boolean }>('cluster/file', { url, cluster }),

  sent: (days: number) => get<SentLine[]>('journal/sent', { days: String(days) }),
  rawJournal: (format: string, days: number) =>
    get<{ text: string; count: number }>('journal/raw', {
      format,
      ...(days > 0 ? { days: String(days) } : {}),
    }),
  checkCopy: (text: string, key: string) => post<CopyCheck>('journal/check', { text, key }),
  prune: (days: number, code?: string) =>
    post<{ removed: number }>('journal/prune', { days, code }),

  sessionFile: (id: string, format: 'html' | 'otlp') =>
    get<{ name: string; text: string }>(`sessions/${id}/file`, { format }),
  restartSession: (id: string) => post<{ id: string }>(`sessions/${id}/restart`),
  closeSession: (id: string) => post(`sessions/${id}/end`),
  sendSession: (id: string, endpoint: string, code?: string) =>
    post<{ spans: number }>(`sessions/${id}/send`, { endpoint, code }),

  commands: () => get<CommandPlace[]>('commands'),
};
