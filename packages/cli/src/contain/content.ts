/**
 * Says whether a request carries code of the project or a key. It recognises what it knows: a diff,
 * lines that are in the files of the project, the usual keys. Text that was encrypted first is not
 * seen, and `hidden` says when a part could not be read.
 */

import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join, relative } from 'node:path';
import * as zlib from 'node:zlib';
import { findCredentials } from '@mklamine/hawkeye-core/protection';

const MB = 1024 * 1024;
/** A request larger than this is not kept in memory, so it cannot be judged. */
export const READABLE = 10 * MB;
const limits = { maxOutputLength: 5 * READABLE };

type Unpack = (data: Buffer, options: { maxOutputLength: number }) => Buffer;
/** Missing before Node 22.15. */
const unzstd = (zlib as { zstdDecompressSync?: Unpack }).zstdDecompressSync;

function unpack(data: Buffer, encoding: string): Buffer | null {
  try {
    switch (encoding) {
      case '':
      case 'identity':
        return data;
      case 'gzip':
      case 'x-gzip':
        return zlib.gunzipSync(data, limits);
      case 'br':
        return zlib.brotliDecompressSync(data, limits);
      case 'deflate':
        return zlib.inflateSync(data, limits);
      case 'zstd':
        return unzstd ? unzstd(data, limits) : null;
      default:
        return null;
    }
  } catch {
    return null;
  }
}

const packed = (data: Buffer): string =>
  data[0] === 0x1f && data[1] === 0x8b
    ? 'gzip'
    : data.length > 4 && data.readUInt32LE(0) === 0xfd2fb528
      ? 'zstd'
      : '';

/** The body without its compression, or null when it cannot be opened. */
export function opened(body: Buffer, encodings: string | undefined): Buffer | null {
  let data: Buffer | null = body;
  if (body.length === 0) return body;
  for (const encoding of (encodings ?? '').toLowerCase().split(',').reverse())
    if (data) data = unpack(data, encoding.trim());
  // Compressed by the program itself, without saying so.
  return data && packed(data) ? unpack(data, packed(data)) : data;
}

const ESCAPE = /\\(?:u([0-9a-fA-F]{4})|(.))/gs;
const LETTERS: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '', f: '' };
const unescaped = (text: string): string =>
  text.replace(ESCAPE, (_, code: string | undefined, letter: string) =>
    code ? String.fromCharCode(parseInt(code, 16)) : (LETTERS[letter] ?? letter),
  );
const unquoted = (text: string): string => {
  try {
    return decodeURIComponent(text.replace(/\+/g, ' '));
  } catch {
    return text;
  }
};

const readable = (data: Buffer): boolean => {
  const start = data.subarray(0, 4096).toString('utf8');
  // eslint-disable-next-line no-control-regex
  const odd = start.match(/[\u0000-\u0008\u000e-\u001f\ufffd]/g)?.length ?? 0;
  return odd <= start.length / 50;
};
const PICTURE = /^(?:\x89PNG|\xff\xd8\xff|GIF8|RIFF|%PDF)/;

/** Every way to read the same bytes: JSON inside JSON, a form, base64. */
export function readings(data: Buffer): { texts: string[]; hidden: number } {
  const texts: string[] = [];
  let hidden = 0;
  const add = (text: string, depth: number): void => {
    if (texts.length >= 40 || texts.includes(text)) return;
    texts.push(text);
    if (depth >= 5) return;
    if (/%(?:0A|20|22|2B)/i.test(text)) add(unquoted(text), depth + 1);
    if (text.includes('\\')) add(unescaped(text), depth + 1);
    for (const [found] of text.matchAll(/[A-Za-z0-9+/_-]{120,}={0,2}/g)) {
      const raw = Buffer.from(found, 'base64');
      const inside = packed(raw) ? unpack(raw, packed(raw)) : raw;
      if (inside && readable(inside)) add(inside.toString('utf8'), depth + 1);
      else if (raw.length >= 1024 && !PICTURE.test(raw.toString('latin1', 0, 8))) hidden++;
    }
  };
  add(data.toString('utf8'), 0);
  return { texts, hidden };
}

const SKIPPED = new Set(
  '.git node_modules .hawkeye dist build out .next .nuxt .turbo .cache target vendor .venv venv __pycache__ coverage'.split(
    ' ',
  ),
);
/** Shorter lines, such as `return result;`, are in every project. */
const LINE = 16;
const hash = (line: string): string => createHash('sha1').update(line).digest('latin1').slice(0, 8);

/** The lines of a text, without the sign that a diff puts in front of them. */
function linesOf(text: string): string[] {
  const out = new Set<string>();
  // In JSON, the first and the last line of a value touch its quotes.
  const pieces = [...text.split(/\r?\n/), ...text.split(/\r?\n|[{[,]\s*"|"\s*:\s*"?|"\s*[\]},]/)];
  for (const raw of pieces) {
    const line = raw.trim();
    if (line.length >= LINE) out.add(line);
    if (/^\s*[+\- ]/.test(raw)) {
      const bare = raw.replace(/^\s*[+-]/, '').trim();
      if (bare.length >= LINE) out.add(bare);
    }
  }
  return [...out];
}

/**
 * Fingerprints of the lines of a project. The files are read directly: `git` would obey settings
 * that the agent can write, and this runs outside of the sandbox.
 */
export class ProjectLines {
  /** Some files were left out: too many, or too large. */
  partial = false;
  private readonly lines = new Map<string, number>();
  private readonly files: string[] = [];
  private readonly seen = new Map<string, { version: string; size: number }>();
  private read = 0;
  private last = 0;
  private running: Promise<void> | null = null;

  constructor(
    private readonly project: string,
    private readonly most = { files: 20_000, bytes: 100 * MB },
  ) {}

  /** Lines that were removed stay known: they are still code of the project. */
  async refresh(): Promise<void> {
    if (Date.now() - this.last < 1000) return;
    this.running ??= this.walk(this.project).finally(() => {
      this.last = Date.now();
      this.running = null;
    });
    await this.running;
  }

  private async walk(folder: string): Promise<void> {
    for (const entry of await fs.readdir(folder, { withFileTypes: true }).catch(() => [])) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED.has(entry.name)) await this.walk(path);
      } else if (entry.isFile()) await this.file(path);
    }
  }

  private async file(path: string): Promise<void> {
    const info = await fs.lstat(path).catch(() => null);
    if (!info?.isFile()) return;
    const version = `${info.mtimeMs}:${info.size}`;
    const before = this.seen.get(path);
    if (before?.version === version) return;
    const total = this.read - (before?.size ?? 0) + info.size;
    if (
      info.size > 2 * MB ||
      total > this.most.bytes ||
      (!before && this.seen.size >= this.most.files)
    ) {
      this.partial = true;
      return;
    }
    this.read = total;
    this.seen.set(path, { version, size: info.size });
    const data = await fs.readFile(path).catch(() => null);
    if (!data || data.subarray(0, 4096).includes(0)) return;
    const index = this.files.push(relative(this.project, path)) - 1;
    for (const line of linesOf(data.toString('utf8'))) this.lines.set(hash(line), index);
  }

  /** Lines of the project in these, and the files they come from. */
  match(lines: string[]): { count: number; length: number; files: string[]; settings: boolean } {
    const files = new Set<string>();
    let count = 0;
    let length = 0;
    let settings = false;
    for (const line of lines) {
      const index = this.lines.get(hash(line));
      if (index === undefined) continue;
      const file = this.files[index]!;
      count++;
      length += line.length;
      files.add(file);
      settings ||= /(?:^|\/)\.env[^/]*$/.test(file) && !/example|sample|template/.test(file);
    }
    return { count, length, files: [...files], settings };
  }
}

export interface Found {
  /** In words, for a person. Never the text itself. */
  what: string[];
  files: string[];
  /** Parts that could not be read. */
  hidden: number;
  /** Of the words it was asked to look for. */
  marks: string[];
}

const DIFF = /^diff --git |^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/m;

export async function inspect(
  data: Buffer,
  project: ProjectLines,
  marks: string[] = [],
): Promise<Found> {
  const { texts, hidden } = readings(data);
  const what: string[] = [];
  if (texts.some((t) => DIFF.test(t))) what.push('a diff');
  const lines = [...new Set(texts.flatMap(linesOf))];
  let files: string[] = [];
  if (lines.length > 0) {
    await project.refresh();
    const own = project.match(lines);
    if ((own.count >= 3 && own.length >= 60) || (own.count > 0 && own.length >= 200)) {
      what.push(`${own.count} ${own.count === 1 ? 'line' : 'lines'} of the project`);
      files = own.files;
    } else if (own.settings) {
      what.push('a line of a settings file');
      files = own.files;
    } else if (what.length > 0) files = own.files;
  }
  // The application sends its own session token to its own maker: that is not a leak.
  const keys = new Set(texts.flatMap(findCredentials).filter((name) => name !== 'JWT'));
  what.push(...[...keys].map((name) => `a secret (${name})`));
  return { what, files, hidden, marks: marks.filter((m) => texts.some((t) => t.includes(m))) };
}
