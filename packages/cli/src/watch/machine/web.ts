/**
 * Reads the access log of a web server, as nginx and Apache write it, and finds robots and attackers.
 * It sees what the log says: who came through a proxy has the address of the proxy.
 */

import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import type { Reading } from './sources.js';
import type { Signal, Step } from './signals.js';

export interface Hit {
  time: number;
  ip: string;
  path: string;
  status: number;
  bytes: number;
  agent: string;
}

const MONTHS = 'JanFebMarAprMayJunJulAugSepOctNovDec';

/** Common and combined formats. Anything else gives null. */
export function readHit(line: string): Hit | null {
  const found =
    /^(\S+) \S+ .*?\[(\d\d)\/(\w{3})\/(\d{4}):(\d\d:\d\d:\d\d) ([+-]\d\d)(\d\d)\] "(?:[A-Z]+ )?(\S*)[^"]*" (\d{3}) (\d+|-)(?: "[^"]*" "([^"]*)")?/.exec(
      line,
    );
  if (!found) return null;
  const month = String(MONTHS.indexOf(found[3]!) / 3 + 1).padStart(2, '0');
  const time = Date.parse(`${found[4]}-${month}-${found[2]}T${found[5]}${found[6]}:${found[7]}`);
  if (!Number.isFinite(time)) return null;
  return {
    time,
    ip: found[1]!,
    path: found[8]!,
    status: Number(found[9]),
    bytes: found[10] === '-' ? 0 : Number(found[10]),
    agent: (found[11] ?? '').slice(0, 200),
  };
}

/** Files that no visitor asks for. */
const PRIVATE =
  /^\/(.*\/)?(\.env(\.\w+)?|\.git\/|\.aws\/|\.ssh\/|\.htpasswd|id_rsa|wp-config\.php|.*\.(sql|bak|pem|key)$|backup\.(zip|tar\.gz)$)/i;
const HUNTED =
  /^\/(wp-login\.php|wp-admin|xmlrpc\.php|phpmyadmin|pma\/|actuator|server-status|cgi-bin\/|vendor\/phpunit|solr\/|manager\/html|\.well-known\/\.|\.DS_Store)/i;
const ATTACK =
  /\$\{jndi:|\.\.[/\\]|union[\s+]+(all[\s+]+)?select|<script|\bor[\s+]+1=1|;\s*(wget|curl|cat|id)\b|\/etc\/passwd|\bphp:\/\//i;
const ASSET = /\.(css|js|mjs|map|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|mp4|webm)$/i;

export const WEB_LIMITS = { minutes: 5, pages: 120, hunted: 5, refused: 20, attacks: 3 };
const VISITORS = 20_000;

const decode = (path: string): string => {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
};

interface Visitor {
  requests: number;
  pages: Set<string>;
  hunted: Set<string>;
  leaked: Map<string, number>;
  attacks: number;
  sample: string;
  refused: number;
  agent: string;
}

/** The last five minutes, by minute and by address. */
export class WebWindow {
  private readonly minutes = new Map<number, Map<string, Visitor>>();
  /** Size of each page that worked. A site that answers the same page to everything leaks nothing. */
  private readonly sizes = new Map<number, string>();
  private readonly generic = new Set<number>();

  add(hit: Hit): void {
    const minute = Math.floor(hit.time / 60_000);
    const visitors = this.minutes.get(minute) ?? new Map<string, Visitor>();
    this.minutes.set(minute, visitors);
    if (!visitors.has(hit.ip) && visitors.size >= VISITORS) return;
    const v: Visitor = visitors.get(hit.ip) ?? {
      requests: 0,
      pages: new Set(),
      hunted: new Set(),
      leaked: new Map(),
      attacks: 0,
      sample: '',
      refused: 0,
      agent: hit.agent,
    };
    visitors.set(hit.ip, v);
    const text = decode(hit.path.slice(0, 2000));
    const page = text.replace(/[?#].*$/, '').slice(0, 300);
    v.requests++;
    if (!ASSET.test(page) && v.pages.size < 1000) v.pages.add(text.slice(0, 300));
    if (hit.status === 401 || hit.status === 403) v.refused++;
    const secret = PRIVATE.test(page);
    if ((secret || HUNTED.test(page)) && v.hunted.size < 100) v.hunted.add(page);
    if (ATTACK.test(text) || text.includes('\0')) {
      v.attacks++;
      v.sample ||= text.slice(0, 200);
    }
    if (hit.status === 200 && hit.bytes > 0) {
      const other = this.sizes.get(hit.bytes);
      if (other !== undefined && other !== page) this.generic.add(hit.bytes);
      if (this.sizes.size < 10_000) this.sizes.set(hit.bytes, page);
      if (secret) v.leaked.set(page, hit.bytes);
    }
  }

  signals(now: number): Signal[] {
    const last = Math.floor(now / 60_000);
    const all = new Map<string, Visitor>();
    for (const [minute, visitors] of this.minutes) {
      if (minute <= last - WEB_LIMITS.minutes) {
        this.minutes.delete(minute);
        continue;
      }
      for (const [ip, v] of visitors) {
        const sum = all.get(ip);
        if (!sum) {
          all.set(ip, {
            ...v,
            pages: new Set(v.pages),
            hunted: new Set(v.hunted),
            leaked: new Map(v.leaked),
          });
          continue;
        }
        sum.requests += v.requests;
        sum.attacks += v.attacks;
        sum.refused += v.refused;
        sum.sample ||= v.sample;
        for (const p of v.pages) sum.pages.add(p);
        for (const p of v.hunted) sum.hunted.add(p);
        for (const [p, size] of v.leaked) sum.leaked.set(p, size);
      }
    }
    if (this.minutes.size === 0) {
      this.sizes.clear();
      this.generic.clear();
    }
    const out: Signal[] = [];
    const hour = Math.floor(now / 3_600_000);
    const add = (
      rule: string,
      severity: Signal['severity'],
      ip: string,
      v: Visitor,
      text: Pick<Signal, 'title' | 'why' | 'normal'>,
      facts: Record<string, string>,
      steps: Step[],
    ): void => {
      out.push({
        rule,
        severity,
        key: ip,
        instance: `${ip} ${hour}`,
        ...text,
        facts: {
          address: ip,
          requests: String(v.requests),
          'calls itself': v.agent || 'nothing',
          ...facts,
        },
        steps,
        process: null,
      });
    };
    const block: Step = {
      text: 'Limit or refuse this address in your web server or its firewall. Hawkeye does not do it.',
    };
    for (const [ip, v] of all) {
      const leaked = [...v.leaked].filter(([, size]) => !this.generic.has(size)).map(([p]) => p);
      if (leaked.length > 0)
        add(
          'web-leak',
          'critical',
          ip,
          v,
          {
            title: `The website gave ${leaked[0]} to ${ip}`,
            why: 'This kind of file holds passwords or the source of the site, and the answer was “found”.',
            normal: 'Some sites answer “found” to everything. Open the address yourself to know.',
          },
          { files: leaked.slice(0, 10).join(', ') },
          [{ text: 'Remove the file from the site, then change every password it held.' }, block],
        );
      if (v.attacks >= WEB_LIMITS.attacks)
        add(
          'web-attack',
          'medium',
          ip,
          v,
          {
            title: `${ip} sent ${v.attacks} requests written to attack`,
            why: 'They try to read files, to question the database or to run a command.',
            normal: 'A security scanner that you started does the same.',
          },
          { example: v.sample },
          [
            { text: 'Check that nothing answered with success, and that the site is up to date.' },
            block,
          ],
        );
      if (v.hunted.size >= WEB_LIMITS.hunted)
        add(
          'web-probe',
          'medium',
          ip,
          v,
          {
            title: `${ip} looked for ${v.hunted.size} files that visitors never ask for`,
            why: 'Robots search every site for forgotten passwords and old software.',
            normal:
              'It happens every day to every public site. What matters is that nothing was found.',
          },
          { looked: [...v.hunted].slice(0, 10).join(', ') },
          [block],
        );
      if (v.refused >= WEB_LIMITS.refused)
        add(
          'web-guess',
          'medium',
          ip,
          v,
          {
            title: `${ip} was refused ${v.refused} times`,
            why: 'Somebody may be trying passwords, or accounts one after the other.',
            normal: 'An application of yours can hold an old password.',
          },
          { refused: String(v.refused) },
          [block],
        );
      if (v.pages.size >= WEB_LIMITS.pages)
        add(
          'web-scraping',
          'medium',
          ip,
          v,
          {
            title: `${ip} read ${v.pages.size} different pages in ${WEB_LIMITS.minutes} minutes`,
            why: 'A person does not read that fast: a robot copies the content.',
            normal:
              'Search engines do it too, and a company can put many people behind one address.',
          },
          { pages: String(v.pages.size) },
          [block],
        );
    }
    return out;
  }
}

const MOST = 8 * 1024 * 1024;

/** Follows log files from the moment it starts, also when they are replaced. */
export class WebLogs {
  private readonly places = new Map<string, { file: number; offset: number; rest: string }>();
  readonly window = new WebWindow();

  read(files: string[]): Reading<true> {
    if (files.length === 0)
      return {
        source: {
          id: 'web',
          state: 'off',
          detail:
            'No log of a web server was given. Visitors, robots and attacks on a website are not seen.',
        },
        data: null,
      };
    const problems: string[] = [];
    let lines = 0;
    let strange = 0;
    for (const path of files) {
      let fd: number | null = null;
      try {
        fd = openSync(path, 'r');
        const { size, ino } = fstatSync(fd);
        let known = this.places.get(path);
        if (!known) {
          known = { file: ino, offset: size, rest: '' };
          this.places.set(path, known);
          continue;
        }
        // Replaced or emptied: start again from its beginning.
        if (known.file !== ino || known.offset > size)
          this.places.set(path, (known = { file: ino, offset: 0, rest: '' }));
        if (size - known.offset > MOST) {
          problems.push(`${path} grows too fast: a part was skipped`);
          known.offset = size - MOST;
          known.rest = '';
        }
        const buffer = Buffer.alloc(size - known.offset);
        const got = readSync(fd, buffer, 0, buffer.length, known.offset);
        known.offset += got;
        const parts = (known.rest + buffer.toString('utf8', 0, got)).split('\n');
        known.rest = parts.pop()!.slice(0, 10_000);
        for (const line of parts) {
          if (!line) continue;
          lines++;
          const hit = readHit(line);
          if (hit) this.window.add(hit);
          else strange++;
        }
      } catch (error) {
        problems.push(`${path}: ${(error as Error).message}`);
      } finally {
        if (fd !== null) closeSync(fd);
      }
    }
    if (lines > 0 && strange > lines / 2)
      problems.push('Most lines are not in the common or combined format');
    return {
      source: {
        id: 'web',
        state: problems.length >= files.length ? 'failed' : problems.length > 0 ? 'limited' : 'ok',
        detail:
          problems.join('. ') ||
          `${files.length} ${files.length === 1 ? 'log' : 'logs'}, from the moment the monitor started. Behind a proxy, the address can be the one of the proxy.`,
      },
      data: true,
    };
  }
}
