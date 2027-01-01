/**
 * Reads an application without running it: who signed it, what it may do, what it contains, and
 * what it hides. Useful to compare two versions of the same application.
 *
 * It cannot say what an encrypted file does, nor what a server will ask the application to do. It
 * says that the file is there, that it cannot be read, and since which version.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readlinkSync,
  readSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';

export type FileKind =
  | 'program'
  | 'wasm'
  | 'archive'
  | 'image'
  | 'font'
  | 'media'
  | 'text'
  | 'data'
  /** Looks random and is no known format: encrypted, or compressed in an unusual way. */
  | 'opaque';

export interface AppFile {
  path: string;
  size: number;
  hash: string;
  kind: FileKind;
}

export interface AppReport {
  name: string;
  id: string;
  version: string;
  taken: string;
  signature: {
    valid: boolean;
    team: string | null;
    authority: string | null;
    hardened: boolean;
    notarized: boolean | null;
  };
  /** Rights asked from the system. */
  entitlements: string[];
  /** Reasons shown to the user for the camera, the microphone… */
  usages: string[];
  hosts: string[];
  /** Words in the code that point to a way of identifying a machine or its user. */
  identifiers: string[];
  /** All the words that were looked for. A later version of Hawkeye looks for more of them. */
  looked?: string[];
  files: AppFile[];
}

const CHUNK = 1024 * 1024;

function run(file: string, args: string[]): { ok: boolean; out: string } {
  try {
    const out = execFileSync(file, args, {
      encoding: 'utf8',
      timeout: 60_000,
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, out };
  } catch (error) {
    const { stdout = '', stderr = '' } = error as { stdout?: string; stderr?: string };
    return { ok: false, out: `${stdout}${stderr}` };
  }
}

/** Bits by byte, 0 to 8. Encrypted content is above 7.9. */
export function entropy(bytes: Uint8Array): number {
  if (bytes.length === 0) return 0;
  const counts = new Uint32Array(256);
  for (const b of bytes) counts[b]!++;
  let bits = 0;
  for (const n of counts) if (n > 0) bits -= (n / bytes.length) * Math.log2(n / bytes.length);
  return bits;
}

const MAGIC: [bytes: string, kind: FileKind][] = [
  ['cffaedfe', 'program'],
  ['cefaedfe', 'program'],
  ['cafebabe', 'program'],
  ['7f454c46', 'program'],
  ['4d5a', 'program'],
  ['0061736d', 'wasm'],
  ['504b0304', 'archive'],
  ['1f8b', 'archive'],
  ['28b52ffd', 'archive'],
  ['fd377a58', 'archive'],
  ['425a68', 'archive'],
  ['377abcaf', 'archive'],
  ['89504e47', 'image'],
  ['ffd8ff', 'image'],
  ['47494638', 'image'],
  ['52494646', 'media'],
  ['69636e73', 'image'],
  ['00000100', 'image'],
  ['774f4632', 'font'],
  ['774f4646', 'font'],
  ['00010000', 'font'],
  ['4f54544f', 'font'],
  ['4f676753', 'media'],
  ['494433', 'media'],
  ['62706c69', 'data'],
  ['53514c69', 'data'],
  // Compressed inside, and any reader opens them: they are not hidden code.
  ['25504446', 'data'],
  ['49492a00', 'image'],
  ['4d4d002a', 'image'],
  ['63616666', 'media'],
  ['43723234', 'archive'],
  ['dadafeca', 'archive'],
  // The ticket that Apple gives to a checked application.
  ['73386368', 'data'],
];

export function kindOf(path: string, head: Buffer, sample: Buffer): FileKind {
  const hex = head.subarray(0, 8).toString('hex');
  const known = MAGIC.find(([bytes]) => hex.startsWith(bytes));
  if (known) return known[1];
  if (hex.slice(8) === '66747970') return 'media';
  if (/\.(mp4|m4a|mov|heic|webm|aac)$/i.test(path)) return 'media';
  // Compressed on purpose, and readable by anybody.
  if (/\.(br|car|pak|asar|zst|lproj|nib)$/i.test(path)) return 'archive';
  if (!sample.subarray(0, 4096).includes(0) && entropy(sample) < 6.5) return 'text';
  // A short file never looks random enough to conclude.
  return sample.length >= 2048 && entropy(sample) > 7.8 ? 'opaque' : 'data';
}

const HOST = /(?:https?|wss?):\/\/([a-z0-9][a-z0-9.-]*\.[a-z]{2,})(?=[/:"'`\s?#\\)]|$)/gi;
/** Text to look for, and what it is used for. Finding one is a question, not an accusation. */
const IDENTIFIERS: [RegExp, string][] = [
  [
    /IOPlatformUUID|IOPlatformSerialNumber|kern\.uuid|\bmachineIdSync\b|node-machine-id/,
    'serial number or identifier of the machine',
  ],
  [
    /toDataURL[\s\S]{0,400}fillText|canvasFingerprint|fingerprintjs/i,
    'fingerprint by drawing on a canvas',
  ],
  [/WEBGL_debug_renderer_info|UNMASKED_RENDERER_WEBGL/, 'model of the graphics card'],
  [/OfflineAudioContext[\s\S]{0,300}createDynamicsCompressor/, 'fingerprint by sound'],
  [/CGWindowListCopyWindowInfo|kCGWindowOwnerName/, 'windows of the other applications'],
  [/NSPasteboard|electron\.clipboard/, 'clipboard'],
  [/CGEventTapCreate|NSEventMaskKeyDown/, 'keyboard, in every application'],
  [/CGEventSourceCounterForEventType/, 'number of keys and clicks, in every application'],
  [/system_profiler|\bioreg\b/, 'description of the hardware'],
];
/** What the first versions looked for. Their reports do not say it. */
const FIRST_LOOKED = IDENTIFIERS.slice(0, 7).map(([, label]) => label);

function scanText(bytes: Buffer, hosts: Set<string>, identifiers: Set<string>): void {
  const text = bytes.toString('latin1');
  for (const match of text.matchAll(HOST))
    if (hosts.size < 5000) hosts.add(match[1]!.toLowerCase());
  for (const [pattern, label] of IDENTIFIERS) if (pattern.test(text)) identifiers.add(label);
}

function* walk(folder: string): Generator<string> {
  for (const item of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, item.name);
    if (item.isDirectory()) yield* walk(path);
    else if (item.isFile()) yield path;
    else if (item.isSymbolicLink() && readlinkSync(path).startsWith('/')) yield path;
  }
}

interface Scan {
  hosts: Set<string>;
  identifiers: Set<string>;
  files: AppFile[];
}

function readRange(fd: number, start: number, length: number): Buffer {
  const buffer = Buffer.alloc(length);
  return buffer.subarray(0, readSync(fd, buffer, 0, length, start));
}

/** Reads a part of an open file as if it were a file of its own. */
function scanFile(path: string, fd: number, start: number, size: number, scan: Scan): AppFile {
  const hash = createHash('sha256');
  const first = readRange(fd, start, Math.min(size, CHUNK));
  // The middle tells more than the start, which is often a header.
  const middle = readRange(
    fd,
    start + Math.floor(size / 2),
    Math.min(size - Math.floor(size / 2), 64 * 1024),
  );
  const kind = kindOf(path, first, middle.length >= 2048 ? middle : first);
  const look = kind === 'text' || kind === 'program' || kind === 'wasm' || kind === 'data';
  let tail: Buffer = Buffer.alloc(0);
  for (let at = 0; at < size; at += CHUNK) {
    const part = at === 0 ? first : readRange(fd, start + at, Math.min(CHUNK, size - at));
    hash.update(part);
    if (look) {
      scanText(Buffer.concat([tail, part]), scan.hosts, scan.identifiers);
      tail = Buffer.from(part.subarray(-512));
    }
  }
  return { path, size, hash: hash.digest('hex'), kind };
}

interface AsarNode {
  files?: Record<string, AsarNode>;
  offset?: string;
  size?: number;
}

/** Electron keeps the code of the application in one `.asar` file: a JSON index, then the files. */
function scanAsar(path: string, fd: number, scan: Scan): void {
  const sizes = readRange(fd, 0, 16);
  const headerSize = sizes.readUInt32LE(4);
  const textSize = sizes.readUInt32LE(12);
  if (textSize > 256 * CHUNK) throw new Error('index too large');
  const index = JSON.parse(readRange(fd, 16, textSize).toString('utf8')) as AsarNode;
  const base = 8 + headerSize;
  const visit = (node: AsarNode, inside: string): void => {
    for (const [name, child] of Object.entries(node.files ?? {})) {
      const full = `${inside}/${name}`;
      if (child.files) visit(child, full);
      else if (child.offset !== undefined && child.size)
        scan.files.push(
          scanFile(`${path}${full}`, fd, base + Number(child.offset), child.size, scan),
        );
    }
  };
  visit(index, '');
}

export function inspectApp(app: string): AppReport {
  const plist = join(app, 'Contents', 'Info.plist');
  if (!existsSync(plist)) throw new Error(`${app} is not a macOS application`);
  let info: Record<string, unknown> = {};
  try {
    info = JSON.parse(
      run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plist]).out,
    ) as typeof info;
  } catch {
    // Some values, such as dates, have no JSON form: the rest of the report still counts.
  }
  const text = (name: string): string =>
    typeof info[name] === 'string' ? (info[name] as string) : '';

  const details = run('/usr/bin/codesign', ['-dv', '--verbose=4', app]);
  // `codesign -d` writes on the error output even when it works.
  const described = details.ok
    ? run('/bin/sh', ['-c', 'exec /usr/bin/codesign -dv --verbose=4 "$1" 2>&1', 'sh', app]).out
    : details.out;
  const pick = (pattern: RegExp): string | null => pattern.exec(described)?.[1] ?? null;
  const team = pick(/^TeamIdentifier=(.+)$/m);
  const rights = run('/usr/bin/codesign', ['-d', '--entitlements', '-', '--xml', app]).out;
  const assessed = run('/bin/sh', ['-c', 'exec /usr/sbin/spctl -a -vv "$1" 2>&1', 'sh', app]).out;

  const scan: Scan = { hosts: new Set(), identifiers: new Set(), files: [] };
  for (const path of walk(app)) {
    const name = relative(app, path);
    const fd = openSync(path, 'r');
    try {
      scan.files.push(scanFile(name, fd, 0, fstatSync(fd).size, scan));
      if (path.endsWith('.asar'))
        try {
          scanAsar(name, fd, scan);
        } catch {
          scan.files.at(-1)!.kind = 'opaque';
        }
    } finally {
      closeSync(fd);
    }
  }
  return {
    name: text('CFBundleName') || basename(app, '.app'),
    id: text('CFBundleIdentifier'),
    version: text('CFBundleShortVersionString') || text('CFBundleVersion'),
    taken: new Date().toISOString(),
    signature: {
      valid: run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]).ok,
      team: team === 'not set' ? null : team,
      authority: pick(/^Authority=(.+)$/m),
      hardened: /flags=.*\bruntime\b/.test(described),
      notarized: /Notarized/.test(assessed)
        ? true
        : /rejected|Unnotarized/.test(assessed)
          ? false
          : null,
    },
    entitlements: [
      ...new Set([...rights.matchAll(/<key>([^<]+)<\/key>/g)].map((m) => m[1]!)),
    ].sort(),
    usages: Object.keys(info)
      .filter((k) => /UsageDescription$/.test(k))
      .sort(),
    hosts: [...scan.hosts].sort(),
    identifiers: [...scan.identifiers].sort(),
    looked: IDENTIFIERS.map(([, label]) => label),
    files: scan.files.sort((a, b) => (a.path < b.path ? -1 : 1)),
  };
}

/** Where the report of the version a person accepted is kept. */
export const keptReport = (home: string, id: string): string =>
  join(home, 'apps', `${id.replace(/[^\w.-]/g, '_') || 'unknown'}.json`);

export function keepReport(home: string, report: AppReport): void {
  const file = keptReport(home, report.id);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(report), { mode: 0o600 });
}

export interface AppChange {
  kind:
    | 'signature'
    | 'right'
    | 'usage'
    | 'identifier'
    /** New, and cannot be read. */
    | 'opaque'
    | 'opaque-changed'
    | 'code'
    | 'hosts';
  level: 'high' | 'medium' | 'low';
  text: string;
}

/** The same file in the next version, when its name holds a version or the hash of a build. */
const shape = (path: string): string =>
  path
    .replace(/\d+(\.\d+)+/g, '#')
    .replace(/(?<![a-z0-9])(?=[a-z]*\d)[a-z0-9]{8,}(?![a-z0-9])/gi, '#');

/** What a new version adds that a person should know about. */
export function compareApps(before: AppReport, after: AppReport): AppChange[] {
  const out: AppChange[] = [];
  const add = (kind: AppChange['kind'], level: AppChange['level'], text: string): void => {
    out.push({ kind, level, text });
  };
  const fresh = (a: string[], b: string[]): string[] => b.filter((x) => !a.includes(x));
  if (before.id !== after.id)
    add('signature', 'high', `identifier ${before.id} became ${after.id}`);
  if (before.signature.team !== after.signature.team)
    add(
      'signature',
      'high',
      `signed by another team: ${before.signature.team ?? 'nobody'}, then ${after.signature.team ?? 'nobody'}`,
    );
  if (before.signature.valid && !after.signature.valid)
    add('signature', 'high', 'the signature is no longer valid');
  if (before.signature.hardened && !after.signature.hardened)
    add('signature', 'medium', 'the hardened runtime is off');
  for (const right of fresh(before.entitlements, after.entitlements))
    add(
      'right',
      /disable|allow-unsigned|allow-jit|get-task|camera|microphone|automation|accessibility|full-disk|private/.test(
        right,
      )
        ? 'high'
        : 'medium',
      `new right: ${right}`,
    );
  for (const usage of fresh(before.usages, after.usages))
    add('usage', 'high', `asks for something new: ${usage}`);
  const looked = before.looked ?? FIRST_LOOKED;
  for (const label of fresh(before.identifiers, after.identifiers).filter((l) =>
    looked.includes(l),
  ))
    add('identifier', 'high', `new code that can read: ${label}`);

  // Files are often renamed with a hash at each build: the same content under a new name is not new.
  const known = new Set(before.files.map((f) => f.hash));
  const names = new Map(before.files.map((f) => [f.path, f]));
  const shapes = new Map(before.files.map((f) => [`${f.kind} ${shape(f.path)}`, f]));
  for (const file of after.files) {
    if (known.has(file.hash)) continue;
    const old = names.get(file.path) ?? shapes.get(`${file.kind} ${shape(file.path)}`);
    const size = `${Math.ceil(file.size / 1024)} KB`;
    if (file.kind === 'opaque')
      add(
        old?.kind === 'opaque' ? 'opaque-changed' : 'opaque',
        'high',
        old?.kind === 'opaque'
          ? `unreadable file changed: ${file.path} (${size})`
          : `new file that cannot be read, encrypted or unusual: ${file.path} (${size})`,
      );
    else if (file.kind === 'wasm')
      add(
        'code',
        'medium',
        `${old ? 'changed' : 'new'} WebAssembly module: ${file.path} (${size})`,
      );
    else if (file.kind === 'program' && !old)
      add('code', 'medium', `new program: ${file.path} (${size})`);
  }
  const hosts = fresh(before.hosts, after.hosts);
  if (hosts.length > 0)
    add(
      'hosts',
      'medium',
      `${hosts.length} new addresses in the code: ${hosts.slice(0, 15).join(', ')}${hosts.length > 15 ? ', …' : ''}`,
    );
  const order = { high: 0, medium: 1, low: 2 };
  return out.sort((a, b) => order[a.level] - order[b.level]);
}
