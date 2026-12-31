/**
 * Lets an agent use an API key without seeing it. The program calls a door on this machine with a
 * pass that is worth nothing elsewhere. The door puts the real key in its place and sends the
 * request to one host, the one a person chose for this key.
 *
 * It does not hide the key from a program written to read the files of Hawkeye: both run under the
 * same account. `run --contain` does.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { request as httpsRequest } from 'node:https';
import { setTimeout as sleep } from 'node:timers/promises';
import { GuardStore } from '@mklamine/hawkeye-core/protection';

const KEYS = 'keys';
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
export const DOOR_PORT = 4243;

export interface Provider {
  host: string;
  /** Header that carries the key, and what comes before it. */
  header: string;
  prefix: string;
  /** Names that the usual libraries read. */
  env?: { key: string; url: string; path: string };
}

export const PROVIDERS: Record<string, Provider> = {
  openai: {
    host: 'api.openai.com',
    header: 'authorization',
    prefix: 'Bearer ',
    env: { key: 'OPENAI_API_KEY', url: 'OPENAI_BASE_URL', path: '/v1' },
  },
  anthropic: {
    host: 'api.anthropic.com',
    header: 'x-api-key',
    prefix: '',
    env: { key: 'ANTHROPIC_API_KEY', url: 'ANTHROPIC_BASE_URL', path: '' },
  },
};

export interface StoredKey extends Pick<Provider, 'host' | 'header' | 'prefix'> {
  name: string;
  project: string;
  by: string;
  at: string;
  until: string;
  value: string;
  /** Hash of the pass: the pass itself is shown once. */
  pass: string;
}

const hash = (value: string): string => createHash('sha256').update(value).digest('hex');

/** Throws when the list was changed: a key must not leave for a host nobody chose. */
export const keys = (store: GuardStore): StoredKey[] =>
  JSON.parse(store.unlock(KEYS) ?? '[]') as StoredKey[];

export function addKey(
  store: GuardStore,
  key: Omit<StoredKey, 'at' | 'until' | 'pass'>,
  days: number,
): string {
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(key.name)) throw new Error('This name is not possible');
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(key.host)) throw new Error(`Not a host: ${key.host}`);
  if (!/^[a-z0-9-]+$/i.test(key.header)) throw new Error(`Not a header: ${key.header}`);
  if (key.value.length < 8 || /[^\x21-\x7e]/.test(key.value))
    throw new Error('This does not look like a key: nothing was stored');
  const pass = `hk-${randomBytes(24).toString('hex')}`;
  const now = Date.now();
  const until = new Date(now + Math.min(Math.max(days, 1), 365) * DAY).toISOString();
  store.lock(
    KEYS,
    JSON.stringify([
      ...keys(store).filter((k) => k.name !== key.name),
      {
        ...key,
        header: key.header.toLowerCase(),
        at: new Date(now).toISOString(),
        until,
        pass: hash(pass),
      },
    ]),
  );
  store.append({
    kind: 'policy',
    actor: key.by,
    project: key.project,
    tool: 'key',
    action: `Key ${key.name}, for ${key.host} only`,
    reason: `Agents can use it until ${until.slice(0, 10)}, without seeing it`,
  });
  return pass;
}

export function removeKey(store: GuardStore, name: string, by: string): boolean {
  const list = keys(store);
  const found = list.find((k) => k.name === name);
  if (!found) return false;
  store.lock(KEYS, JSON.stringify(list.filter((k) => k !== found)));
  store.append({
    kind: 'policy',
    actor: by,
    project: found.project,
    tool: 'key',
    action: `Key ${name}`,
    reason: 'Removed: its pass opens nothing any more',
  });
  return true;
}

/** Said by the program, never sent on. */
const PASS_HEADERS = ['authorization', 'x-api-key', 'api-key'];
const NOT_FORWARDED = new Set([
  ...PASS_HEADERS,
  ...['host', 'connection', 'proxy-connection', 'proxy-authorization', 'keep-alive'],
  ...['transfer-encoding', 'upgrade', 'te', 'trailer', 'cookie', 'forwarded'],
]);

function findKey(list: StoredKey[], req: IncomingMessage): StoredKey | null {
  for (const name of PASS_HEADERS) {
    const said = req.headers[name];
    if (typeof said !== 'string') continue;
    const given = Buffer.from(hash(said.replace(/^Bearer\s+/i, '').trim()));
    const found = list.find((k) => timingSafeEqual(Buffer.from(k.pass), given));
    if (found) return found;
  }
  return null;
}

export interface DoorOptions {
  port?: number;
  /** Only a test changes it: the real one is always https on port 443. */
  upstream?: { host: string; port: number };
}

export class KeyDoor {
  private readonly server: Server;
  private readonly uses = new Map<string, { at: number; count: number }>();

  constructor(
    private readonly home: string | undefined,
    private readonly options: DoorOptions = {},
  ) {
    this.server = createServer((req, res) => {
      try {
        this.pass(req, res);
      } catch (error) {
        // Nothing leaves when Hawkeye cannot decide.
        this.refuse(res, 503, error instanceof Error ? error.message : String(error));
      }
    });
  }

  async listen(): Promise<number> {
    await new Promise<void>((done, fail) => {
      this.server.once('error', fail);
      this.server.listen(this.options.port ?? DOOR_PORT, '127.0.0.1', done);
    });
    return (this.server.address() as { port: number }).port;
  }

  close(): void {
    this.server.close();
    this.server.closeAllConnections();
  }

  private refuse(res: ServerResponse, status: number, why: string): void {
    if (res.headersSent) return void res.destroy();
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { type: 'hawkeye', message: `Hawkeye: ${why}` } }));
  }

  private pass(req: IncomingMessage, res: ServerResponse): void {
    // A page open in a browser can reach this address under a name of its own.
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? ''))
      return this.refuse(res, 403, 'this address is not the door');
    const store = new GuardStore(this.home);
    let key: StoredKey | null;
    try {
      key = findKey(keys(store), req);
      const problem = !key
        ? 'this pass opens nothing'
        : Date.parse(key.until) <= Date.now()
          ? `the key ${key.name} ended on ${key.until.slice(0, 10)}`
          : (store.frozen() ?? store.stopped('*'))
            ? 'everything is frozen by a person'
            : null;
      if (!key || problem) {
        this.write(store, key, problem);
        return this.refuse(res, key ? 403 : 401, problem ?? 'refused');
      }
      this.write(store, key, null);
    } finally {
      store.close();
    }

    const { host, header, prefix, value } = key;
    const headers = Object.fromEntries(
      Object.entries(req.headers).filter(([name]) => !NOT_FORWARDED.has(name)),
    );
    const { upstream } = this.options;
    const up = (upstream ? httpRequest : httpsRequest)(
      {
        host: upstream?.host ?? host,
        port: upstream?.port ?? 443,
        method: req.method,
        // The host was chosen by a person: an address given by the program only names a path.
        path: req.url?.startsWith('/') ? req.url : '/',
        headers: { ...headers, host, [header]: prefix + value },
      },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      },
    );
    up.on('error', () => this.refuse(res, 502, `${host} could not be reached`));
    res.on('close', () => up.destroy());
    req.pipe(up);
  }

  /** One line a minute for each key, with the number of requests: a chat makes hundreds. */
  private write(store: GuardStore, key: StoredKey | null, problem: string | null): void {
    const id = `${key?.name ?? '?'} ${problem ?? ''}`;
    const use = this.uses.get(id) ?? { at: 0, count: 0 };
    use.count++;
    this.uses.set(id, use);
    if (Date.now() - use.at < MINUTE) return;
    store.append({
      kind: 'decision',
      actor: 'key door',
      project: key?.project ?? null,
      tool: 'key',
      action: key ? `Key ${key.name} to ${key.host}` : 'Unknown pass',
      decision: problem ? 'deny' : 'allow',
      score: problem ? 0.7 : 0,
      reason:
        problem ?? `${use.count} ${use.count === 1 ? 'request' : 'requests'} since the last line`,
    });
    this.uses.set(id, { at: Date.now(), count: 0 });
  }
}

/** Opens the door while there is a key, and closes it with the last one. */
export async function serveKeys({
  signal,
  log = () => {},
  port = DOOR_PORT,
}: {
  signal: AbortSignal;
  log?: (line: string) => void;
  port?: number;
}): Promise<void> {
  let door: KeyDoor | null = null;
  let known = '';
  while (!signal.aborted) {
    let store: GuardStore | null = null;
    try {
      store = new GuardStore();
      const some = keys(store).length > 0;
      if (some && !door) {
        const next = new KeyDoor(store.home, { port });
        await next.listen();
        door = next;
        log(`Key door open on 127.0.0.1:${port}`);
      } else if (!some && door) {
        door.close();
        door = null;
      }
      known = '';
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      if (text !== known) log(`Key door: ${(known = text)}`);
    } finally {
      store?.close();
    }
    await sleep(5000, undefined, { signal }).catch(() => {});
  }
  door?.close();
}
