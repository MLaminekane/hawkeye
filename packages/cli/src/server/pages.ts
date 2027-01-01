/**
 * The files of the dashboard, read once when the server starts.
 *
 * Read at each request, they would come from the next version as soon as Hawkeye is updated, and a new
 * page does not understand the answers of an old server.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { extname, join, relative, sep } from 'node:path';
import { CLI_ENTRY } from '../guard.js';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

export interface Pages {
  send(url: string, res: ServerResponse): void;
  /** True once the files on the disk are not those of this server any more. */
  updated(): boolean;
}

export function loadPages(folder: string): Pages {
  const files = new Map<string, Buffer>(
    readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const path = join(entry.parentPath, entry.name);
        return [`/${relative(folder, path).split(sep).join('/')}`, readFileSync(path)] as const;
      }),
  );
  // A build writes both again.
  const stamp = (): string =>
    [join(folder, 'index.html'), CLI_ENTRY]
      .map((file) => statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0)
      .join(' ');
  const started = stamp();
  return {
    updated: () => stamp() !== started,
    send(url, res) {
      let path = '/';
      try {
        path = decodeURIComponent(url.split(/[?#]/)[0]!);
      } catch {
        // Not an address: the first page.
      }
      // The dashboard has its own routes: an unknown path is one of them.
      if (!files.has(path)) path = '/index.html';
      const body = files.get(path);
      if (!body) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, {
        'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream',
        'Cache-Control': path.startsWith('/assets/')
          ? 'public, max-age=31536000, immutable'
          : 'no-cache',
      });
      res.end(body);
    },
  };
}
