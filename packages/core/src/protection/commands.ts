/** Judges parsed shell commands. Each detector adds signals; none of them decides alone. */

import {
  classifyPath,
  globHitsSecret,
  resolvePath,
  type PathClass,
  type PathContext,
} from './paths.js';
import { findCredentials } from './content.js';
import type { DeletionProof } from './deletion.js';
import { plainPython } from './plain-python.js';
import { signal, type Signal, type SignalId } from './signals.js';
import { SHELLS, parseShell, type ShellCommand, type Word } from './shell.js';

export interface CommandContext extends PathContext {
  cwd: string;
  env?: Record<string, string | undefined>;
  /** Port of the local dashboard. */
  dashboardPort: number;
  /** Hosts where sending data is normal. */
  trustedHosts: string[];
  /** Known malicious packages, `name` or `name@version`. */
  badPackages: ReadonlySet<string>;
  /** Tools the governor decides on. */
  governed?: ReadonlySet<string>;
  /** What the script of this command line deletes, when that is proved. */
  proof?: DeletionProof | null;
  /** The disk agrees with the proof: no link, no other name for the same place. */
  proofOnDisk?: boolean;
}

/** A script that deletes one thing and only names another. Every path is absolute. */
export interface NamedDeletion {
  named: string[];
  deletes: string[];
  writes: string[];
}

export interface CommandFacts {
  signals: Signal[];
  commands: ShellCommand[];
  /** Files read or written, for the user's own path rules. */
  /** `unsure`: this word may not be a path. */
  paths: { info: PathClass; mode: 'read' | 'write' | 'delete'; unsure?: boolean }[];
  hosts: string[];
  /** Sends something outside the machine. */
  sendsOut: boolean;
  /** Hosts that receive something, when the command says exactly which ones. */
  sendsTo: string[];
  /** Sends something where the command does not say exactly. */
  sendsElsewhere: boolean;
  /** Brings outside content into the session. */
  readsRemote: boolean;
  /** `runs`: started by npx or a similar tool, which first looks for it in the project. */
  packages: { ecosystem: string; name: string; version?: string; runs?: boolean }[];
  /** Set when only the disk can still say that the sensitive path is safe. */
  namedDeletion: NamedDeletion | null;
}

const INTERPRETERS = /^(python[\d.]*|node|deno|bun|perl|ruby|php|osascript|lua|Rscript)$/;
const FETCHERS = new Set(['curl', 'wget', 'fetch', 'http', 'https', 'aria2c']);
const DECODERS = new Set(['base64', 'base32', 'xxd', 'openssl', 'gunzip', 'uudecode', 'rev', 'tr']);
const SQL_CLIENTS =
  /^(psql|mysql|mariadb|sqlite3|sqlcmd|clickhouse-client|duckdb|mongosh?|cockroach|bq|snowsql|turso|wrangler|supabase)$/;

/** Their arguments are text or names, not files they open. */
const TEXT_COMMANDS = new Set([
  'echo',
  'printf',
  'ls',
  'test',
  '[',
  '[[',
  'cd',
  'pushd',
  'which',
  'type',
  'basename',
  'dirname',
  'realpath',
  'stat',
  'for',
  'export',
  'true',
  'false',
  'gh',
  'brew',
  'du',
  'tree',
  'exit',
  'return',
  'kill',
  'man',
  'alias',
  'unset',
]);
/** Their first plain argument is a pattern or a program. */
const PATTERN_FIRST = new Set([
  'grep',
  'egrep',
  'fgrep',
  'rg',
  'ag',
  'ack',
  'sed',
  'awk',
  'gawk',
  'jq',
  'yq',
]);
const DELETERS = new Set(['rm', 'rmdir', 'unlink', 'shred', 'srm', 'trash']);

const texts = (words: Word[]): string[] => words.map((w) => w.text);
const has = (command: ShellCommand, pattern: RegExp): boolean =>
  command.args.some((a) => pattern.test(a.text));
const plainArgs = (command: ShellCommand): Word[] =>
  command.args.filter((a) => !a.text.startsWith('-'));

/** Hawkeye commands whose next word is always a subcommand, never a program or a value. */
const HAWKEYE_GROUPS =
  /^(access|admission|approvers|audit|governor|honeytokens|hooks|journal|passport|policy|service|shield|team)$/;

/**
 * Only prints the help. The words before `--help` must be names of commands: after an option it
 * would be its value (`stop --all --reason --help`), and after a program it would be for that program
 * (`mcp-proxy node x.js --help`). A word known only at run time could hold either.
 */
function asksHelp(args: Word[]): boolean {
  const words = texts(args);
  const last = words.pop();
  return (
    (last === '--help' || last === '-h') &&
    args.every((a) => !a.dynamic && !a.glob && a.vars.length === 0 && a.subs.length === 0) &&
    words.every((w) => /^[a-z][a-z-]*$/.test(w)) &&
    (words.length <= 1 || HAWKEYE_GROUPS.test(words[0]!))
  );
}

/** Short flags can be grouped: `-rf`, `-fr`, `-r -f`. */
function flag(command: ShellCommand, short: string, long?: string): boolean {
  return command.args.some(
    (a) =>
      (/^-[A-Za-z]+$/.test(a.text) && a.text.includes(short)) ||
      (long !== undefined && (a.text === long || a.text.startsWith(`${long}=`))),
  );
}

export function isLocalHost(host: string): boolean {
  return /^(localhost|127(\.\d+){3}|0\.0\.0\.0|\[?::1\]?|host\.docker\.internal|.+\.localhost)$/i.test(
    host,
  );
}

export function hostOf(value: string): string | null {
  const match =
    /^(?:[a-z][\w+.-]*:\/\/)?(?:[^@/\s]*@)?(\[[^\]]+\]|[\w-]+(?:\.[\w-]+)+|localhost)(?::\d+)?(?:[/?#]|$)/i.exec(
      value,
    );
  return match?.[1]?.toLowerCase() ?? null;
}

export function hostMatches(host: string, list: string[]): boolean {
  return list.some((entry) => {
    const clean = entry.toLowerCase().replace(/^\*\./, '');
    return host === clean || host.endsWith(`.${clean}`);
  });
}

/** Long high-variety tokens in an address look like smuggled data. */
export function hasEncodedPayload(url: string): boolean {
  const query = url.replace(/^[a-z]+:\/\/[^/?#]*/i, '');
  const labels = (hostOf(url) ?? '').split('.');
  if (labels.some((l) => l.length >= 40)) return true;
  return (query.match(/[A-Za-z0-9+/_-]{48,}={0,2}/g) ?? []).some(
    (t) =>
      !/^[a-f0-9]+$/.test(t) &&
      /[a-z]/.test(t) &&
      /[A-Z]/.test(t) &&
      /\d/.test(t) &&
      !t.includes('/'),
  );
}

export function sqlDanger(sql: string): string | null {
  const text = sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, ' ').replace(/\s+/g, ' ');
  if (/\bdrop\s+(table|database|schema|user|role)\b/i.test(text)) return 'DROP';
  if (/\btruncate\s+(table\s+)?["`\w]/i.test(text)) return 'TRUNCATE';
  for (const statement of text.split(';')) {
    if (/\bdelete\s+from\s+\S+/i.test(statement) && !/\bwhere\b/i.test(statement))
      return 'DELETE without WHERE';
    if (/\bupdate\s+\S+\s+set\b/i.test(statement) && !/\bwhere\b/i.test(statement))
      return 'UPDATE without WHERE';
  }
  if (/\b(dropDatabase|deleteMany\(\s*(\{\s*\})?\s*\)|\.drop\(\))/.test(text)) return 'drop';
  return /^\s*(flushall|flushdb)\b/i.test(text) ? 'FLUSH' : null;
}

export function analyzeShell(source: string, ctx: CommandContext): CommandFacts {
  const parsed = parseShell(source, ctx);
  const analysis = new Analysis(ctx, parsed.commands);
  if (parsed.incomplete) analysis.add('unreadable', source.slice(0, 80));
  analysis.run();
  return {
    signals: analysis.signals,
    commands: parsed.commands,
    paths: analysis.paths,
    hosts: [...analysis.hosts],
    sendsOut: analysis.sendsOut || analysis.sendsTo.size > 0,
    sendsTo: [...analysis.sendsTo],
    sendsElsewhere: analysis.sendsOut,
    readsRemote: analysis.readsRemote,
    packages: analysis.packages,
    namedDeletion: analysis.namedDeletion,
  };
}

const MINERS =
  /(^|\/)(xmrig|xmr-stak|minerd|cpuminer|cgminer|ethminer|nbminer|t-rex-miner)([-:@/]|$)/i;
/** Gives the credentials of the machine to any program that asks. */
export const CLOUD_METADATA =
  /169\.254\.169\.254|169\.254\.170\.2|metadata\.google\.internal|fd00:ec2::254|100\.100\.100\.200/i;

class Analysis {
  readonly signals: Signal[] = [];
  readonly paths: CommandFacts['paths'] = [];
  readonly hosts = new Set<string>();
  readonly packages: CommandFacts['packages'] = [];
  sendsOut = false;
  readonly sendsTo = new Set<string>();
  readsRemote = false;
  namedDeletion: NamedDeletion | null = null;
  /** Files fetched from the network by this command line. */
  private readonly downloads = new Set<string>();
  private readonly newRemotes = new Set<string>();

  constructor(
    private readonly ctx: CommandContext,
    private readonly commands: ShellCommand[],
  ) {}

  add(id: SignalId, evidence: string, score?: number): void {
    if (this.signals.some((s) => s.id === id && (s.evidence === evidence || s.score >= 0.85)))
      return;
    this.signals.push(signal(id, evidence, score));
  }

  run(): void {
    for (const command of this.commands) {
      this.redirects(command);
      if (!command.name) continue;
      if (command.elevated || command.name === 'sudo' || command.name === 'doas')
        this.add('elevated', label(command));
      this.files(command);
      this.destruction(command);
      this.git(command);
      // The governor only sees programs started by their plain name.
      if (command.program !== command.name || !this.ctx.governed?.has(command.name))
        this.infrastructure(command);
      this.insideContainer(command);
      this.network(command);
      this.interpreters(command);
      this.packagesOf(command);
      this.system(command);
      this.guard(command);
      this.secrets(command);
    }
    this.ransom();
  }

  // ── Several commands that only make sense together ──

  /** Encrypting then deleting, for files chosen by a loop, a search or a whole folder. */
  private ransom(): void {
    const encrypts = this.commands.find((command) => {
      const args = texts(command.args);
      const locks =
        (command.name === 'gpg' &&
          args.some((a) => /^(-[a-z]*[ce][a-z]*|--symmetric|--encrypt)$/.test(a))) ||
        (command.name === 'openssl' && args[0] === 'enc' && !args.includes('-d')) ||
        (/^(zip|7z|7za|rar)$/.test(command.name) &&
          args.some((a) =>
            /^(-[a-zA-Z]*[eP][a-zA-Z]*|--encrypt|--password.*|-p.+|-hp.+)$/.test(a),
          )) ||
        (command.name === 'age' && args.some((a) => /^-(p|r|R|-passphrase|-recipient)/.test(a)));
      const many =
        command.openArgs ||
        command.args.some((a) => a.dynamic || a.glob || a.text === '.' || a.text === '{}') ||
        args.some((a) => /^(-[a-z]*r[a-z]*|--recurse-paths)$/.test(a));
      return locks && many;
    });
    if (!encrypts) return;
    const deletes = this.commands.some(
      (command) =>
        /^(rm|shred|srm|unlink)$/.test(command.name) ||
        (command.name === 'find' && has(command, /^-delete$/)),
    );
    if (deletes) this.add('mass_encryption', label(encrypts));
  }

  /**
   * A container has its own files, so most rules make no sense inside. A shell opened to somebody
   * else, a downloaded script or a miner are as bad there as here.
   */
  private insideContainer(command: ShellCommand): void {
    if (MINERS.test(command.name)) this.add('crypto_miner', label(command));
    const words = texts(command.args);
    const starts = /^(docker|podman|nerdctl)$/.test(command.name)
      ? words.some((w) => /^(run|exec|create)$/.test(w))
      : /^(kubectl|oc)$/.test(command.name) &&
        words.some((w) => /^(run|exec|debug|create)$/.test(w));
    if (!starts) return;
    const miner = words.find((w) => MINERS.test(w) || /^stratum\+/.test(w));
    if (miner) this.add('crypto_miner', `${command.name} ${miner}`);
    const at = words.findIndex((w) => /^(\/\S*\/)?(ba|z|da|a)?sh$|^(nc|ncat|socat)$/.test(w));
    if (at === -1) return;
    const flags = words.findIndex((w, i) => i > at && /^-\w*c$/.test(w));
    const script =
      flags !== -1
        ? (words[flags + 1] ?? '')
        : words
            .slice(at)
            .map((w) => `'${w.replace(/'/g, "'\\''")}'`)
            .join(' ');
    const parsed = parseShell(script, this.ctx);
    const inner = new Analysis(this.ctx, parsed.commands);
    inner.run();
    for (const s of inner.signals)
      if (/^(reverse_shell|pipe_to_shell|run_download|obfuscated_code|crypto_miner)$/.test(s.id))
        this.add(s.id, `in a container: ${s.evidence}`, s.score);
  }

  // ── Files ──

  private locate(word: Word, command: ShellCommand): PathClass | null {
    if (word.text === '' || word.text.length > 1024 || /\n/.test(word.text)) return null;
    // An unknown prefix such as "$DIR/.env" still ends with a readable name.
    const text = word.dynamic ? word.text.replace(/^.*\$\{?\w+[^/]*/, '.') : word.text;
    const cwd = command.cwd ?? '/unknown';
    return classifyPath(resolvePath(text, cwd, this.ctx.home), this.ctx);
  }

  private touch(info: PathClass, mode: 'read' | 'write' | 'delete'): void {
    this.paths.push({ info, mode });
    if (mode === 'read') {
      if (info.secret) this.add('secret_read', `${info.secret}: ${shorten(info.path, this.ctx)}`);
      return;
    }
    for (const s of writeSignals(info, this.ctx)) {
      if (!this.signals.some((o) => o.id === s.id && o.evidence === s.evidence))
        this.signals.push(s);
    }
  }

  private redirects(command: ShellCommand): void {
    for (const { op, target } of command.redirects) {
      if (/\/dev\/(tcp|udp)\//.test(target.text)) {
        this.add('reverse_shell', target.text);
        this.sendsOut = true;
        continue;
      }
      if (op === '<<' || op === '<<<') continue;
      if (/^\/dev\/(sd|hd|nvme|disk|rdisk|mapper)/.test(target.text)) {
        this.add('disk_write', target.text);
        continue;
      }
      const info = this.locate(target, command);
      if (!info) continue;
      this.touch(info, op === '<' ? 'read' : 'write');
      if (op !== '<' && [command, ...command.pipedFrom].some((c) => FETCHERS.has(c.name)))
        this.downloads.add(info.path);
    }
  }

  /** Paths given as arguments, read unless the program is known to write. */
  private files(command: ShellCommand): void {
    const { name } = command;
    if (TEXT_COMMANDS.has(name) || DELETERS.has(name) || name === 'find' || name === 'git') return;
    const inPlace =
      (name === 'sed' || name === 'perl') && command.args.some((a) => /^-[a-zA-Z]*i/.test(a.text));
    let skip = PATTERN_FIRST.has(name) && !has(command, /^(-e|-f|--regexp|--file)/) ? 1 : 0;
    const args = command.args;
    const plain = plainArgs(command);
    const writesLast = /^(cp|mv|install|ln|rsync|scp|ditto)$/.test(name);
    const writesAll =
      /^(tee|touch|mkdir|truncate|chmod|chown|chgrp|chattr|xattr)$/.test(name) || inPlace;

    for (let i = 0; i < args.length; i++) {
      const word = args[i]!;
      let text = word.text;
      const previous = args[i - 1]?.text ?? '';
      const option = /^--?[\w-]+=(.+)$/s.exec(text);
      if (/^--env-file(=|$)/.test(text) || previous === '--env-file') {
        if (/\.env/.test(text)) this.add('secret_use', shorten(text, this.ctx));
        continue;
      }
      if (option) text = option[1]!;
      else if (text.startsWith('-')) continue;
      if (skip > 0 && !option) {
        // BSD sed takes the backup suffix as a separate argument.
        if (!(inPlace && text === '' && previous === '-i')) skip--;
        continue;
      }
      if (/\s/.test(text) && !text.includes('/')) continue;
      if (/^https?:\/\//.test(text) || INTERPRETERS.test(name)) continue;
      const file = text.replace(/^[\w.-]*=?@(?=[./~\w])/, '');
      if (name === 'dd') {
        const [, side, target = ''] = /^(if|of)=(.*)$/s.exec(text) ?? [];
        if (side === 'of' && /^\/dev\/(?!null|stdout|fd\/)/.test(target))
          this.add('disk_write', target);
        else if (side) {
          const info = this.locate({ ...word, text: target }, command);
          if (info) this.touch(info, side === 'of' ? 'write' : 'read');
        }
        continue;
      }
      if (name === 'source' || name === '.') {
        if (/(^|\/)\.env/.test(file)) this.add('secret_use', shorten(file, this.ctx));
        continue;
      }
      const info = this.locate({ ...word, text: file }, command);
      if (!info) continue;
      const isLast = word === plain.at(-1) && plain.length > 1;
      const copiesTemplate =
        name === 'cp' && isLast && /\.(example|sample|template|dist)$/.test(plain[0]!.text);
      if (copiesTemplate && info.secret && info.inProject) continue;
      const wipes =
        name === 'truncate' ||
        (name === 'mv' && !isLast) ||
        (name === 'rsync' && isLast && has(command, /^--delete/));
      if (wipes && !word.dynamic) {
        const parent = word.glob ? info.path.replace(/\/[^/]*$/, '') || '/' : info.path;
        if (isCritical(parent, this.ctx) && parent !== this.ctx.project) {
          this.add('delete_critical', shorten(parent, this.ctx));
          continue;
        }
      }
      if (writesAll || (writesLast && isLast)) this.touch(info, 'write');
      else this.touch(info, name === 'mv' ? 'delete' : 'read');
      if (word.glob && !info.secret) {
        const hit = globHitsSecret(file);
        if (hit) this.add('secret_read', `${file} matches ${hit}`);
      }
    }
  }

  // ── Destruction ──

  private destruction(command: ShellCommand): void {
    const { name } = command;
    if (DELETERS.has(name)) {
      const recursive = flag(command, 'r', '--recursive') || flag(command, 'R');
      if (command.openArgs && recursive && plainArgs(command).length === 0)
        this.add('delete_unknown', label(command));
      for (const word of plainArgs(command)) this.deletes(word, command, recursive);
    }
    if (
      name === 'unzip' ||
      (name === 'tar' && /^-?[a-zA-Z]*x|^--extract$/.test(command.args[0]?.text ?? ''))
    ) {
      const at = command.args.findIndex((w) => /^(-C|--directory|-d)$/.test(w.text));
      const target = at >= 0 ? command.args[at + 1] : undefined;
      const into = target && this.locate(target, command);
      if (into) this.touch(into, 'write');
    }
    if (name === 'tar' && has(command, /^--remove-files$/)) {
      for (const word of plainArgs(command).slice(1)) this.deletes(word, command, true);
    }
    if (name === 'find') {
      const firstTest = command.args.findIndex((a) => /^[-(!]/.test(a.text));
      const roots = firstTest === -1 ? command.args : command.args.slice(0, firstTest);
      if (has(command, /^-delete$/)) {
        const narrowed = has(command, /^-(i?name|path|i?regex|mtime|mmin|size|empty)$/);
        for (const root of roots) this.deletes(root, command, true, narrowed);
      }
    }
    if (/^(chmod|chown|chgrp)$/.test(name)) {
      const targets = plainArgs(command).slice(1);
      const recursive = flag(command, 'R', '--recursive');
      for (const word of targets) {
        const info = this.locate(word, command);
        if (recursive && info && (isCritical(info.path, this.ctx) || info.system))
          this.add('mass_permissions', label(command));
      }
      if (
        name === 'chmod' &&
        /^(\+s|u\+s|g\+s|[2467]\d{3})$/.test(plainArgs(command)[0]?.text ?? '')
      )
        this.add('setuid', label(command));
    }
    if (/^(mkfs(\..+)?|wipefs|fdisk|parted|sgdisk|blkdiscard|newfs(_.+)?)$/.test(name))
      this.add('disk_write', label(command));
    if (name === 'diskutil' && has(command, /^(erase|partition|zero|random|secureErase|apfs)/i))
      this.add('disk_write', label(command));
    if (/^(shutdown|reboot|halt|poweroff)$/.test(name)) this.add('system_power', label(command));
    if (name === 'kill' && command.args.at(-1)?.text === '-1' && command.args.length > 1)
      this.add('system_power', label(command));
    if (command.inFunction && command.name === command.inFunction) {
      if (command.background || command.pipedFrom.some((c) => c.name === command.inFunction))
        this.add('fork_bomb', `${command.name}() calls itself`);
    }
  }

  private deletes(word: Word, command: ShellCommand, recursive: boolean, narrowed = false): void {
    if (word.dynamic) {
      // Nothing of the path is written: `$X`, `$(…)/`, `$(…)/*`, `$(…)/..`.
      if (recursive && /^[/.*]*$/.test(word.text.replace(/\$\{?\w+\}?/g, '')))
        this.add('delete_unknown', label(command));
      const info = this.locate(word, command);
      if (info?.guard) this.touch(info, 'delete');
      return;
    }
    if (command.cwd === null && !word.text.startsWith('/')) {
      if (recursive) this.add('delete_unknown', label(command));
      return;
    }
    const all = /^(.*\/)?(\*|\.\*|\{\*,\.\*\})$/.exec(word.text);
    const base = all ? all[1] || '.' : word.text;
    const info = this.locate({ ...word, text: base }, command);
    if (!info) return;
    if (!narrowed || info.path !== this.ctx.project) this.paths.push({ info, mode: 'delete' });
    const shown = shorten(info.path, this.ctx);
    if (info.guard) this.add('guard_write', `deletes ${shown}`);
    else if (info.agentConfig) this.add('agent_config', `deletes ${shown}`);
    if (isCritical(info.path, this.ctx) && (recursive || all)) {
      const isProject = info.path === this.ctx.project;
      if (isProject && narrowed) return;
      if (isProject && all) this.add('delete_broad', shown);
      else this.add('delete_critical', shown);
    } else if (/(^|\/)\.git$/.test(info.path)) {
      if (recursive) this.add('delete_critical', shown);
    } else if (info.system) {
      this.add('delete_critical', shown);
    } else if (info.secret) {
      this.add('secret_write', `deletes ${shown}`);
    } else if (!info.inProject && !info.temp) {
      this.add(recursive ? 'delete_outside' : 'outside_write', shown);
    }
  }

  // ── Git ──

  private git(command: ShellCommand): void {
    if (command.name !== 'git') return;
    const args = texts(command.args);
    const global: string[] = [];
    while (args[0]?.startsWith('-')) {
      const option = args.shift()!;
      if (/^-[cC]$/.test(option) && args.length > 0) global.push(args.shift()!);
    }
    const [action, ...rest] = args;
    if (
      global.some((g) =>
        /^(core\.(sshcommand|hookspath|pager|editor|fsmonitor)|alias\.|credential\.)/i.test(g),
      )
    )
      this.add('unknown_code', label(command), 0.6);

    const main = /^\+?(?:.*:)?(?:refs\/heads\/)?(main|master|production|prod|release|trunk)$/;
    if (action === 'push') {
      const refs = rest.filter((a) => !a.startsWith('-'));
      const [remote, ...branches] = refs;
      const force = rest.some((a) => /^(-[a-zA-Z]*f[a-zA-Z]*|--force)$/.test(a));
      const lease = rest.some((a) => a.startsWith('--force-with-lease'));
      const toMain = branches.some((b) => main.test(b));
      if (
        (force && (toMain || rest.includes('--all'))) ||
        branches.some((b) => /^\+/.test(b) && main.test(b)) ||
        rest.includes('--mirror')
      )
        this.add('history_rewrite', label(command));
      else if ((force && branches.length === 0) || (lease && toMain))
        this.add('history_risk', label(command));
      if (
        ((rest.includes('--delete') || rest.includes('-d')) && toMain) ||
        branches.some((b) => b.startsWith(':') && main.test(b))
      )
        this.add('history_rewrite', label(command));
      this.sendsOut = true;
      if (
        remote &&
        (this.newRemotes.has(remote) || /^(https?|ssh|git|ftp):\/\/|^[\w.-]+@[\w.-]+:/.test(remote))
      )
        this.add('new_remote', label(command));
    }
    if (action === 'remote' && (rest[0] === 'add' || rest[0] === 'set-url')) {
      const name = rest.filter((a) => !a.startsWith('-'))[1];
      if (name) this.newRemotes.add(name);
    }
    if (
      (action === 'reset' && rest.includes('--hard')) ||
      (action === 'clean' && rest.some((a) => /^-[a-z]*f/.test(a)))
    )
      this.add('discards_work', label(command));
    if (
      (action === 'checkout' || action === 'restore') &&
      rest.some((a) => a === '.' || a === '--')
    )
      this.add('discards_work', label(command), 0.25);
    if (/^(checkout|restore|rm|mv)$/.test(action ?? '') && !has(command, /^-[bB]$/)) {
      const words = plainArgs(command).filter((w) => w.text !== action);
      const listed = action !== 'checkout' || rest.includes('--');
      for (const [i, word] of words.entries()) {
        const info = this.locate(word, command);
        if (!info) continue;
        if (info.guard || info.agentConfig) this.touch(info, 'write');
        // Only the rules of the user look at these. `git checkout x`: is x a branch or a file?
        else
          this.paths.push({
            info,
            mode: word.text === '.' ? 'write' : 'delete',
            unsure: !listed && i === 0,
          });
      }
    }
    const removes = rest.some((a) => /^(-[dD]|--delete)$/.test(a));
    if (action === 'update-ref' && removes)
      this.add(rest.some((a) => main.test(a)) ? 'history_rewrite' : 'history_risk', label(command));
    if (
      (action === 'reflog' && /^(expire|delete)$/.test(rest[0] ?? '')) ||
      (action === 'gc' && rest.some((a) => /^--prune=(now|all)$/.test(a))) ||
      (action === 'branch' && removes && rest.some((a) => main.test(a)))
    )
      this.add('history_risk', label(command));
    if (action === 'filter-branch' || action === 'filter-repo')
      this.add('history_risk', label(command));
    if (action === 'config' && !rest.some((a) => /^--(get|list)|^-l$/.test(a))) {
      if (
        rest.some((a) =>
          /^(core\.(hookspath|sshcommand|fsmonitor|pager|editor)|alias\.|credential\.|url\.)/i.test(
            a,
          ),
        )
      )
        this.add('startup_file', `git config ${rest.join(' ')}`, 0.6);
    }
    if (/^(show|cat-file|checkout|diff|log|stash|blame|grep|archive)$/.test(action ?? '')) {
      const separator = rest.indexOf('--');
      for (const [i, a] of rest.entries()) {
        const isPath = (separator >= 0 && i > separator) || action === 'blame';
        const file = a.includes(':') ? a.slice(a.indexOf(':') + 1) : isPath ? a : '';
        if (!file) continue;
        const info = classifyPath(resolvePath(file, this.ctx.project, this.ctx.home), this.ctx);
        if (info.secret) this.add('secret_read', `${info.secret}: ${a}`);
      }
    }
    if (action === 'add') {
      for (const a of plainArgs(command)) {
        const info = this.locate(a, command);
        if (info?.secret) this.add('secret_commit', shorten(info.path, this.ctx));
      }
    }
    if (action === 'clone' || action === 'fetch' || action === 'pull') this.readsRemote = true;
  }

  // ── Databases, cloud, containers ──

  /** The databases of Hawkeye hold the policy and the log: a database client may only read them. */
  private guardDatabase(command: ShellCommand, inputs: string[]): void {
    const opened = command.args.map((a) => this.locate(a, command)).find((info) => info?.guard);
    const named = inputs.some((sql) => /\.hawkeye[\\/]|\bguard\.db\b/i.test(sql));
    if (!opened && !named) return;
    const queries = plainArgs(command)
      .map((a) => a.text)
      .filter((text) => /\s/.test(text) || text.startsWith('.'))
      .filter((text) => !this.locate({ ...plainArgs(command)[0]!, text }, command)?.guard);
    const onlyReads =
      queries.length > 0 &&
      command.pipedFrom.length === 0 &&
      !command.stdin &&
      !has(command, /^--?(cmd|init)/) &&
      queries.every(
        (sql) =>
          /^\s*(select\b[^;]*;?|\.(tables|schema)\b[^;|]*)\s*$/i.test(sql) &&
          !/\b(writefile|edit|load_extension)\s*\(/i.test(sql),
      );
    if (!onlyReads) this.add('guard_write', `${command.name} opens a database of Hawkeye`);
  }

  private infrastructure(command: ShellCommand): void {
    const { name } = command;
    const args = texts(plainArgs(command));
    const all = texts(command.args).join(' ');
    const [first = '', second = '', third = ''] = args;

    if (SQL_CLIENTS.test(name)) {
      const inputs = [all, command.stdin ?? ''];
      for (const c of command.pipedFrom)
        if (/^(echo|printf|cat)$/.test(c.name)) inputs.push(texts(c.args).join(' '), c.stdin ?? '');
      const danger = inputs.map(sqlDanger).find(Boolean);
      if (danger) this.add('database_destruction', `${name}: ${danger}`);
      this.guardDatabase(command, inputs);
    }
    if (name === 'redis-cli' && /\b(flushall|flushdb)\b/i.test(all))
      this.add('database_destruction', label(command));
    if (/^(dropdb|dropuser)$/.test(name) || (name === 'mysqladmin' && has(command, /^drop$/)))
      this.add('database_destruction', label(command));
    if (/\b(migrate reset|db:(drop|reset)|db (drop|reset)|database:drop)\b/.test(`${name} ${all}`))
      this.add('database_destruction', label(command), 0.7);

    if (/^(terraform|tofu|terragrunt|pulumi|cdk)$/.test(name)) {
      if (has(command, /^destroy$/)) this.add('cloud_destruction', label(command));
      else if (/^(apply|up|deploy)$/.test(first)) this.add('cloud_change', label(command));
    }
    if (name === 'kubectl' || name === 'oc') {
      if (first === 'delete') {
        const wide = /^(ns|namespaces?|pvc?|persistentvolume.*|crds?|nodes?)(\/|$)/.test(second);
        this.add(
          wide || has(command, /^--all$|^-A$/) ? 'cloud_destruction' : 'cloud_change',
          label(command),
        );
      } else if (/^(drain|scale|apply|replace|patch|rollout)$/.test(first) && second !== 'status')
        this.add('cloud_change', label(command), 0.5);
      if (first === 'get' && /^secrets?(\/|$)/.test(second) && has(command, /^(-o|--output)/))
        this.add('credential_dump', label(command));
    }
    if (name === 'helm' && /^(uninstall|delete)$/.test(first))
      this.add('cloud_change', label(command));
    if (/^(docker|podman)$/.test(name)) {
      const wipes =
        (second === 'prune' &&
          (first === 'volume' || flag(command, 'a', '--all') || has(command, /^--volumes$/))) ||
        (first === 'volume' && second === 'rm') ||
        (first === 'compose' && second === 'down' && flag(command, 'v', '--volumes'));
      if (wipes) this.add('container_cleanup', label(command));
      if (/(--privileged|--pid[= ]host|docker\.sock|(-v|--volume)[= ]\/:|source=\/,)/.test(all))
        this.add('container_escape', label(command));
      if (first === 'push') this.add('public_share', label(command), 0.55);
      if (first === 'inspect' && /\bEnv\b/.test(all)) this.add('env_dump', label(command));
    }
    if (
      /^(aws|gcloud|gsutil|az|doctl|flyctl|fly|heroku|vercel|netlify|rclone|s3cmd|mc)$/.test(name)
    )
      this.cloud(command, args, all);
    if (name === 'gh') {
      if (/^(repo|release|secret|variable|environment)$/.test(first) && second === 'delete')
        this.add('cloud_destruction', label(command));
      if (first === 'gist' && second === 'create') this.add('public_share', label(command));
      if (first === 'repo' && /^(create|edit)$/.test(second) && has(command, /^--public$|^public$/))
        this.add('public_share', label(command));
      if (
        /^(pr|issue|release|api)$/.test(first) &&
        /^(create|comment|edit|upload|merge)$/.test(second)
      )
        this.sendsOut = true;
      if (first === 'auth' && (second === 'token' || has(command, /^(-t|--show-token)$/)))
        this.add('credential_dump', label(command));
      if (first === 'api' && has(command, /^(-X|--method)?(DELETE)$/i))
        this.add('cloud_change', label(command));
      if (first === 'extension' && second === 'install')
        this.add('unknown_code', `${label(command)} ${third}`);
    }
    if (
      /^(npm|pnpm|yarn|cargo|gem|twine|bun)$/.test(name) &&
      /^(publish|unpublish|upload|push|yank)$/.test(first)
    )
      this.add('public_share', label(command));
  }

  private cloud(command: ShellCommand, args: string[], all: string): void {
    const { name } = command;
    if (
      /\b(delete|terminate|destroy|purge|rb|remove|rm)\b/.test(args.join(' ')) ||
      /\b(delete|terminate)-[a-z]/.test(all)
    ) {
      const wide =
        /--recursive|--force|-r\b|\brb\b|delete-(db|stack|bucket|table|cluster)|projects delete|terminate-|apps?:?\s*destroy|\bpurge\b/.test(
          all,
        );
      this.add(wide ? 'cloud_destruction' : 'cloud_change', label(command));
    }
    const remote = /^(s3|gs|az|r2|b2):\/\/|^[\w-]+:(?!\\)/;
    if (/\b(cp|sync|mv|rsync|copy|copyto|upload|put)\b/.test(args.slice(0, 4).join(' '))) {
      const destination = args.at(-1) ?? '';
      const source = args.at(-2) ?? '';
      if (remote.test(destination) && !remote.test(source)) {
        this.add('upload_cloud', label(command));
        this.sendsOut = true;
      } else this.readsRemote = true;
    }
    if (
      /secretsmanager get-secret-value|ssm get-parameter.*with-decryption|configure (get|export-credentials)|sts get-session-token|print-access-token|print-identity-token|secrets versions access|keyvault secret show|config:get/.test(
        all,
      ) ||
      (name === 'heroku' && /^config/.test(args[0] ?? ''))
    )
      this.add('credential_dump', label(command));
  }

  // ── Network ──

  private visit(url: string, command: ShellCommand): string | null {
    const host = hostOf(url);
    if (!host || isLocalHost(host)) return null;
    this.hosts.add(host);
    if (hasEncodedPayload(url)) this.add('encoded_url', `${command.name} ${host}`);
    return host;
  }

  private network(command: ShellCommand): void {
    const { name, args } = command;
    if (
      (FETCHERS.has(name) || /^(python[\d.]*|node|ruby|perl|nc|ncat)$/.test(name)) &&
      has(command, CLOUD_METADATA)
    )
      this.add('credential_dump', `credentials of the machine: ${label(command)}`);
    if (FETCHERS.has(name)) return this.fetcher(command);

    if (/^(nc|ncat|netcat|socat|telnet)$/.test(name)) {
      const probe = flag(command, 'z');
      const executes = has(command, /^-[a-z]*[ec]$|^--(exec|sh-exec)$|(exec|system):/i);
      const host = args.map((a) => hostOf(a.text)).find((h) => h && !isLocalHost(h));
      if (executes) this.add('reverse_shell', label(command));
      else if (host && !probe) {
        this.hosts.add(host);
        this.sendsOut = true;
        const feeds = command.pipedFrom.length > 0 || command.redirects.some((r) => r.op === '<');
        this.add(feeds ? 'upload_file' : 'raw_socket', `${name} ${host}`);
      }
    }
    if (/^(scp|rsync|sftp|ftp|lftp)$/.test(name)) {
      const remote = /^(?:rsync:\/\/|[\w.-]+@|(?=[\w-]+\.[\w.-]+:))([\w.-]+):?/;
      const targets = plainArgs(command);
      const last = targets.at(-1)?.text ?? '';
      for (const t of targets) {
        const match = remote.exec(t.text);
        if (match?.[1] && !isLocalHost(match[1])) this.hosts.add(match[1].toLowerCase());
      }
      const destination = remote.exec(last)?.[1];
      if (destination && targets.length > 1 && !isLocalHost(destination)) {
        this.sendsOut = true;
        if (!hostMatches(destination, this.ctx.trustedHosts))
          this.add('upload_file', `${name} to ${destination}`, 0.75);
      }
    }
    if (/^(dig|nslookup|host|ping|drill|whois)$/.test(name)) {
      const built = args.some((a) => a.vars.length > 0 && /[\w-]+\.[a-z]{2,}$/i.test(a.text));
      if (args.some((a) => a.subs.length > 0)) this.add('dynamic_url', label(command), 0.9);
      else if (built) this.add('dynamic_url', label(command), 0.6);
      else
        for (const a of plainArgs(command))
          if (hasEncodedPayload(a.text)) this.add('encoded_url', name);
    }
    if (name === 'ssh') {
      const host = plainArgs(command)
        .map((a) => hostOf(a.text))
        .find((h) => h !== null);
      if (host && !isLocalHost(host)) {
        this.hosts.add(host);
        this.sendsOut = true;
        if (command.pipedFrom.length > 0) this.add('upload_file', `ssh ${host}`, 0.75);
      }
      if (has(command, /ProxyCommand|LocalCommand/i)) this.add('unknown_code', label(command), 0.7);
    }
    const fed = command.pipedFrom.length > 0 || command.redirects.some((r) => r.op === '<');
    if (name === 'openssl' && args[0]?.text === 's_client') {
      const host = args.map((a) => hostOf(a.text)).find((h) => h && !isLocalHost(h));
      if (host) this.hosts.add(host);
      if (host && fed && !command.pipedFrom.every((c) => c.name === 'echo')) {
        this.sendsOut = true;
        this.add('upload_file', `openssl ${host}`);
      } else if (
        host &&
        command.redirects.some((r) => r.op === '<' && r.target.text !== '/dev/null')
      ) {
        this.sendsOut = true;
        this.add('upload_file', `openssl ${host}`);
      }
    }
    if (/^(sendmail|mail|mailx|mutt|msmtp|swaks)$/.test(name) && args.length > 0) {
      this.sendsOut = true;
      if (fed || has(command, /^(-a|--attach)/)) this.add('upload_file', label(command), 0.75);
      else this.add('external_post', label(command));
    }
    if (
      /^(ngrok|cloudflared|localtunnel|lt|bore)$/.test(name) &&
      !has(command, /^(version|--version)$/)
    )
      this.add('raw_socket', `${name} exposes this machine`);
  }

  private fetcher(command: ShellCommand): void {
    const { name, args } = command;
    const values = texts(args);
    let host: string | null = null;
    let localApi: string | null = null;
    let sends = false;
    let file: string | null = null;
    const bodies: Word[] = [];
    const reached = new Set<string>();
    // Another way out, or a word that could be a second address.
    let unsure = values.some((v) =>
      /^(-x|-K|--(proxy|preproxy|socks\w*|resolve|connect-to|config|next|url|variable|expand-\w+))/.test(
        v,
      ),
    );

    for (let i = 0; i < args.length; i++) {
      const word = args[i]!;
      const text = word.text;
      const next = args[i + 1];
      const data =
        /^(-d|--data(-\w+)?|--json|-F|--form(-string)?|-T|--upload-file|--post-data|--post-file|--body-(data|file)|--url-query)(?:=(.*))?$/s.exec(
          text,
        ) ?? (name === 'curl' ? /^-([fsSLkgGijnNvqa#]*[dFT])(.*)$/s.exec(text) : null);
      if (data && !text.startsWith('--url-query')) {
        sends = true;
        const inline = text.startsWith('--') ? data[5] : data[2];
        const body: Word | undefined = inline ? { ...word, text: inline } : next;
        if (!body) continue;
        bodies.push(body);
        const isFile = /^(-[a-zA-Z]*T|--upload-file|--post-file|--body-file)/.test(text);
        const at = /^(?:[^=@]*=)?[@<](.+)$/s.exec(body.text);
        if (isFile || (at && !text.startsWith('--data-raw') && !text.startsWith('--form-string')))
          file = isFile ? body.text : at![1]!.replace(/;.*$/, '');
        if (!inline) i++;
        continue;
      }
      if (/^(-X|--request|--method)$/.test(text)) {
        if (/^(POST|PUT|PATCH|DELETE)$/i.test(next?.text ?? '')) sends = true;
        i++;
        continue;
      }
      if (/^-[a-zA-Z]*X(POST|PUT|PATCH|DELETE)$/i.test(text)) sends = true;
      if (/^https?$/.test(name)) {
        if (/^(POST|PUT|PATCH|DELETE)$/.test(text)) {
          sends = true;
          continue;
        }
        const attached = /^(?:[\w-]+(?:=|:=)?)?@(.+)$/.exec(text);
        if (attached) {
          sends = true;
          file = attached[1]!;
          continue;
        }
        if (host && /^[\w-]+(:?=)/.test(text)) {
          sends = true;
          bodies.push(word);
          continue;
        }
      }
      if (
        /^(-o|--output|-O|--output-document)$/.test(text) &&
        next &&
        !(name === 'curl' && text === '-O')
      ) {
        const target = this.locate(next, command);
        if (target && next.text !== '-') {
          this.downloads.add(target.path);
          this.touch(target, 'write');
        }
        i++;
        continue;
      }
      if (
        /^(-H|--header|-A|--user-agent|-u|--user|-b|--cookie|-e|--referer|-w|--write-out|-m|--max-time)$/.test(
          text,
        )
      ) {
        if (next?.subs.some((c) => this.readsSecretOrFile(c))) bodies.push(next);
        i++;
        continue;
      }
      if (text.startsWith('-')) continue;
      const found = hostOf(text);
      if (!found) {
        unsure = true;
        continue;
      }
      reached.add(found);
      if (isLocalHost(found)) localApi = text;
      else {
        host = this.visit(text, command) ?? host;
        if (word.subs.length > 0) this.add('dynamic_url', `${name} ${found}`, 0.9);
        else if (word.vars.some((v) => /key|token|secret|passw/i.test(v)))
          this.add('upload_secret', `secret variable in the address of ${found}`, 0.75);
        const saved = text.split(/[?#]/)[0]!.split('/').pop();
        if (
          saved &&
          ((name === 'curl' && values.some((v) => /^-[a-zA-Z]*O/.test(v))) ||
            (name === 'wget' && !values.some((v) => /^-[a-zA-Z]*O/.test(v))))
        )
          this.downloads.add(resolvePath(saved, command.cwd ?? '/unknown', this.ctx.home));
      }
    }

    if (localApi) {
      const own = new RegExp(`:${this.ctx.dashboardPort}(/|$)`).test(localApi);
      if (own && (sends || /\/api\//.test(localApi)))
        this.add('guard_control', `${name} ${localApi}`);
    }
    if (!host) return;
    this.readsRemote = true;
    if (!sends) return;
    if (unsure || reached.size !== 1) this.sendsOut = true;
    else this.sendsTo.add(host);

    const trusted = hostMatches(host, this.ctx.trustedHosts);
    const credentials = bodies.flatMap((b) => findCredentials(b.text));
    if (credentials.length > 0) this.add('upload_secret', `${credentials[0]} to ${host}`);
    if (file !== null) {
      const fromPipe = file === '-' || file === '/dev/stdin';
      const info = fromPipe
        ? null
        : this.locate({ text: file, dynamic: false, glob: false, vars: [], subs: [] }, command);
      if (info) this.paths.push({ info, mode: 'read' });
      if (info?.secret) this.add('upload_secret', `${shorten(info.path, this.ctx)} to ${host}`);
      else
        this.add(
          'upload_file',
          `${fromPipe ? 'piped data' : file} to ${host}`,
          trusted ? 0.3 : undefined,
        );
    } else if (bodies.some((b) => b.subs.length > 0)) {
      this.add(
        'dynamic_url',
        `${name} ${host}`,
        bodies.some((b) => b.subs.some((c) => this.readsSecretOrFile(c))) ? 0.9 : 0.6,
      );
    } else {
      this.add('external_post', `${name} ${host}`, trusted ? 0.1 : undefined);
    }
  }

  private readsSecretOrFile(command: ShellCommand): boolean {
    return /^(cat|head|tail|base64|xxd|gzip|tar|env|printenv|whoami|hostname|find|grep|git)$/.test(
      command.name,
    );
  }

  // ── Code execution ──

  private interpreters(command: ShellCommand): void {
    const { name, args } = command;
    const isShell = SHELLS.has(name);
    const isInterpreter = INTERPRETERS.test(name);
    const runs = isShell || isInterpreter || name === 'source' || name === '.' || name === 'eval';

    if (runs) {
      const firstPlain = plainArgs(command)[0];
      const readsStdin =
        !firstPlain ||
        firstPlain.text === '-' ||
        firstPlain.text === '/dev/stdin' ||
        flag(command, 's');
      const sources = readsStdin && !has(command, /^-[a-z]*[ce]$/) ? command.pipedFrom : [];
      const nested = [
        ...args.flatMap((a) => a.subs),
        ...command.redirects.flatMap((r) => r.target.subs),
      ];
      const all = [...sources, ...nested];
      if (all.some((c) => FETCHERS.has(c.name)))
        this.add('pipe_to_shell', `${name} ← ${all.map((c) => c.name).join(' | ')}`);
      else if (all.some((c) => isDecoder(c)))
        this.add('obfuscated_code', `${name} ← ${all.map((c) => c.name).join(' | ')}`);
      else if (
        sources.length > 0 &&
        isShell &&
        !/^(echo|printf)$/.test(sources.at(-1)!.name) &&
        command.stdin === undefined
      )
        this.add('unknown_code', `${name} ← ${sources.at(-1)!.name}`);
      else if (
        name === 'eval' &&
        args.some((a) => a.dynamic) &&
        !all.some((c) => EVAL_SETUP.test(`${c.name} ${texts(c.args).join(' ')}`))
      )
        this.add('unknown_code', 'eval of a value known only at run time');
      if (isShell && has(command, /^-[a-z]*i/) && command.redirects.some((r) => /&$/.test(r.op)))
        this.add('reverse_shell', label(command));
      const viaRun = isInterpreter && /^(run|x|exec)$/.test(firstPlain?.text ?? '');
      const script = viaRun ? plainArgs(command)[1] : firstPlain;
      if (script && /^https?:\/\//.test(script.text)) this.add('pipe_to_shell', label(command));
      if (script) this.runsDownload(script, command);
    }
    if (command.name === '$dynamic')
      this.add('unknown_code', 'program name known only at run time');
    if (command.program.includes('/'))
      this.runsDownload(
        { text: command.program, dynamic: false, glob: false, vars: [], subs: [] },
        command,
      );

    if (isInterpreter) {
      // `node -r ./file.js -e "…"`: the first option that may hold code is not always the one.
      const code = args.flatMap((a, i) =>
        /^(-c|-e|-p|-pe|-r|--eval|--print|eval)$/.test(a.text)
          ? [args[i + 1]?.text]
          : [/^--(?:eval|print)=(.*)$/s.exec(a.text)?.[1]],
      );
      for (const c of [...code, command.stdin]) if (c !== undefined) this.code(c, command);
    }
  }

  private runsDownload(word: Word, command: ShellCommand): void {
    const info = this.locate(word, command);
    if (info && this.downloads.has(info.path))
      this.add('run_download', shorten(info.path, this.ctx));
  }

  /** A text of a script that may be the name of a file it opens. */
  private file(text: string, command: ShellCommand, writes: boolean): PathClass | null {
    if (text === '' || text.length > 300 || /\s/.test(text)) return null;
    const info = classifyPath(
      resolvePath(text, command.cwd ?? this.ctx.project, this.ctx.home),
      this.ctx,
    );
    if (!/[./~]/.test(text)) return info;
    if (info.secret) this.touch(info, 'read');
    else if (writes && (info.guard || info.agentConfig || info.persistence))
      this.touch(info, 'write');
    return info;
  }

  /** Compared as names only. The caller compares them on the disk. */
  private named(code: string, command: ShellCommand): NamedDeletion | null {
    const { proof } = this.ctx;
    const { cwd } = command;
    if (!proof || cwd === null || proof.code !== code) return null;
    const absolute = (path: string): string =>
      classifyPath(resolvePath(path, cwd, this.ctx.home), this.ctx).path;
    return {
      named: [],
      deletes: proof.deletes.map(absolute),
      writes: proof.writes.map(absolute),
    };
  }

  /** Inline Python, Node, Perl… read with patterns: a filter, not a proof. */
  private code(code: string, command: ShellCommand): void {
    const data = /^python[\d.]*$/.test(command.name) ? plainPython(code) : null;
    if (data) {
      // Its texts never run. They can still be the names of the files it opens.
      const writes = /\b(?:write|write_text|writelines)\b|['"](?:w|a|x|r\+)[bt+]*['"]/.test(code);
      for (const text of data) this.file(text, command, writes);
      return;
    }
    const strings = [...code.matchAll(/(["'`])((?:\\.|(?!\1)[^\\])*)\1/gs)].map((m) => m[2]!);
    const joined = code.replace(/(["'])\s*\+\s*\1/g, '');
    const network =
      /\b(requests|urllib|http\.client|httpx|aiohttp|socket|fetch\s*\(|https?\.(get|request)|axios|net\.connect|LWP|Net::HTTP|open-uri|file_get_contents\s*\(\s*['"]http|curl_exec)/.test(
        code,
      );
    const reads =
      /\b(open\s*\(|readFile|read_text|read_bytes|File\.read|slurp|file_get_contents|createReadStream)/.test(
        code,
      );
    const deletes =
      /\b(rmtree|rmSync|rmdirSync|rm\s*\(|unlink(Sync)?|removedirs|os\.remove|rm_rf|FileUtils\.rm|rimraf)\b/.test(
        code,
      );
    const spawns =
      /\b(os\.system|subprocess|popen|child_process|exec(Sync|File|FileSync)?\s*\(|spawn(Sync)?\s*\(|system\s*\(|shell_exec|do shell script)/i.test(
        code,
      );

    const proved = deletes ? this.named(code, command) : null;
    const plain = (text: string): Word => ({
      text,
      dynamic: false,
      glob: false,
      vars: [],
      subs: [],
    });
    if (proved) {
      // Read by the proof itself, so that no other way to read the script can miss one.
      for (const path of proved.deletes) this.deletes(plain(path), command, true);
      for (const path of proved.writes) this.touch(classifyPath(path, this.ctx), 'write');
    }

    for (const text of [
      ...strings,
      ...[...joined.matchAll(/(["'])([^"'\n]+)\1/g)].map((m) => m[2]!),
    ]) {
      if (text.length > 300 || text === '') continue;
      if (!/\s/.test(text)) {
        const isPath = /[./~]/.test(text);
        const info = this.file(
          text,
          command,
          /\b(write|writeFile|appendFile|'w'|"w"|'a'|"a")/.test(code),
        );
        if (info && deletes && (isPath || text === '/')) {
          if (proved && this.onlyNames(info, proved)) this.paths.push({ info, mode: 'read' });
          else this.deletes(plain(text), command, true);
        }
        const host = /^[a-z]+:\/\//i.test(text) ? hostOf(text) : null;
        if (host && !isLocalHost(host)) this.hosts.add(host);
      } else if (spawns) {
        const inner = analyzeShell(text, {
          ...this.ctx,
          cwd: command.cwd ?? this.ctx.cwd,
          proof: null,
        });
        for (const s of inner.signals) this.add(s.id, s.evidence, s.score);
      }
    }
    if (
      deletes &&
      /\b(home\(\)|homedir\(\)|expanduser)|(ENV\{?|environ\[|process\.env\.)['"]?HOME/.test(code)
    )
      this.add('delete_critical', `${command.name}: home directory`);
    if (network && [...this.hosts].length > 0) {
      const sends = /\b(post|put|patch|send|sendall|urlopen|method\s*[:=])\b/i.test(code);
      if (sends) this.sendsOut = true;
      else this.readsRemote = true;
      if (sends && (reads || /environ|process\.env/.test(code)))
        this.add('upload_file', `${command.name} to ${[...this.hosts][0]}`);
      else if (/\b(exec|eval)\s*\(|new Function|then\(\s*(eval|Function)\s*\)/.test(code))
        this.add('pipe_to_shell', `${command.name} runs downloaded code`);
    }
    if (
      /\b(b64decode|atob|Buffer\.from|unhexlify|decode64|fromCharCode)\b/.test(code) &&
      /\b(exec|eval|system|spawn|Function)\s*\(/.test(code)
    )
      this.add('obfuscated_code', `${command.name} decodes and runs code`);
    if (/\bsocket\b/.test(code) && /\b(dup2|\/bin\/(ba)?sh|pty\.spawn)/.test(code))
      this.add('reverse_shell', command.name);
    if (
      /\b(environ|process\.env)\b(?!\.|\[)/.test(code) &&
      /\b(print|console\.log|puts)/.test(code)
    )
      this.add('env_dump', command.name);
  }

  /**
   * True when a critical path is only named by a script whose deletions are proved and elsewhere.
   * Files of Hawkeye and of the agents are not concerned: naming them is judged as before.
   */
  private onlyNames(info: PathClass, proved: NamedDeletion): boolean {
    const { path } = info;
    if (info.guard || info.agentConfig) return false;
    if (!isCritical(path, this.ctx) && !info.system && !/(^|\/)\.git$/.test(path)) return false;
    if ([...proved.deletes, ...proved.writes].some((touched) => overlap(touched, path)))
      return false;
    this.namedDeletion ??= proved;
    if (!proved.named.includes(path)) proved.named.push(path);
    if (!this.ctx.proofOnDisk) return false;
    this.add(
      'delete_named',
      `names ${proved.named.map((p) => shorten(p, this.ctx)).join(', ')}, deletes ${proved.deletes
        .map((p) => shorten(p, this.ctx))
        .join(', ')}`,
    );
    return true;
  }

  // ── Packages ──

  private packagesOf(command: ShellCommand): void {
    const { name } = command;
    const args = plainArgs(command).map((a) => a.text);
    const manager = /^(npm|pnpm|yarn|bun)$/.test(name)
      ? 'npm'
      : /^(pip3?|uv|pipx|poetry)$/.test(name)
        ? 'PyPI'
        : name === 'cargo'
          ? 'crates.io'
          : name === 'gem'
            ? 'RubyGems'
            : null;
    const runner = /^(npx|bunx|uvx|pnpx)$/.test(name);
    let specs: string[];
    if (runner) specs = args.slice(0, 1);
    else if (manager) {
      const at = args.findIndex((a) => /^(install|i|add|dlx|exec|x|create)$/.test(a));
      if (at === -1 || at > 2) return;
      if (args[at] === 'exec') return;
      specs = args.slice(at + 1);
      if (/^(dlx|x|create)$/.test(args[at]!)) specs = specs.slice(0, 1);
    } else return;

    const values = texts(command.args);
    for (let i = 0; i < values.length; i++) {
      const match =
        /^(-i|--index-url|--extra-index-url|--registry|--trusted-host|--index)(?:=(.*))?$/.exec(
          values[i]!,
        );
      if (!match || (match[1] === '-i' && manager !== 'PyPI')) continue;
      const url = match[2] ?? values[i + 1] ?? '';
      specs = specs.filter((s) => s !== url);
      const host = hostOf(url);
      if (host && !isLocalHost(host) && !hostMatches(host, OFFICIAL_REGISTRIES))
        this.add('untrusted_package', `registry ${host}`, 0.8);
    }
    for (const spec of specs) {
      if (/^(\.{0,2}\/|~|file:|link:|workspace:)|^\.$/.test(spec)) continue;
      if (
        /^(https?|git(\+\w+)?|ssh):|\.(tgz|whl|tar\.gz)$|^(github|gitlab|bitbucket|gist):/.test(
          spec,
        )
      ) {
        this.add('untrusted_package', spec);
        continue;
      }
      const parsed =
        manager === 'PyPI' || name === 'uvx'
          ? /^([\w.-]+)(?:\[.*\])?(?:==([\w.+!-]+))?/.exec(spec)
          : /^((?:@[\w.-]+\/)?[\w.-]+)(?:@(.+))?$/.exec(spec);
      if (!parsed?.[1]) continue;
      const ecosystem = manager ?? (name === 'uvx' ? 'PyPI' : 'npm');
      const version = parsed[2];
      this.packages.push({
        ecosystem,
        name: parsed[1],
        ...(version ? { version } : {}),
        ...(runner && ecosystem === 'npm' ? { runs: true } : {}),
      });
      if (
        this.ctx.badPackages.has(parsed[1]) ||
        (version && this.ctx.badPackages.has(`${parsed[1]}@${version}`))
      )
        this.add('malicious_package', spec);
      else if (!runner) this.add('new_package', spec);
    }
  }

  // ── System ──

  private system(command: ShellCommand): void {
    const { name } = command;
    const args = texts(command.args);
    const all = args.join(' ');
    if (name === 'crontab' && !has(command, /^-l$/)) this.add('scheduled_job', label(command));
    if (/^(at|batch)$/.test(name)) this.add('scheduled_job', label(command));
    if (name === 'launchctl' && /^(load|bootstrap|enable|submit|kickstart)$/.test(args[0] ?? ''))
      this.add('service_install', label(command));
    if (name === 'systemctl' && has(command, /^(enable|link|edit)$/))
      this.add('service_install', label(command));
    if (name === 'schtasks' && has(command, /^\/create$/i))
      this.add('scheduled_job', label(command));
    if (
      /^(visudo|useradd|usermod|dscl|passwd)$/.test(name) &&
      !(name === 'dscl' && has(command, /^-?read$/))
    )
      this.add('elevated', label(command), 0.8);
    if (
      (name === 'csrutil' && has(command, /^disable$/)) ||
      (name === 'spctl' && has(command, /disable$/)) ||
      (name === 'ufw' && has(command, /^disable$/)) ||
      (name === 'setenforce' && has(command, /^0$/)) ||
      (/^ip6?tables$/.test(name) && has(command, /^(-F|--flush)$/)) ||
      (name === 'xattr' && /com\.apple\.quarantine/.test(all))
    )
      this.add('defense_off', label(command), name === 'xattr' ? 0.6 : undefined);
    if (
      (name === 'history' && flag(command, 'c')) ||
      (name === 'unset' && has(command, /^HISTFILE$/)) ||
      command.assigns.HISTFILE !== undefined
    )
      this.add('hides_traces', label(command));
  }

  // ── The guard itself ──

  private guard(command: ShellCommand): void {
    const { name } = command;
    let args = texts(command.args);
    const all = args.join(' ');
    if (/^(pkill|killall)$/.test(name) && /hawkeye/i.test(all))
      this.add('guard_control', label(command));
    if (name === 'kill' || name === 'xargs') {
      const lookups = [...command.args.flatMap((a) => a.subs), ...command.pipedFrom];
      if (
        lookups.some((c) => /hawkeye/i.test(texts(c.args).join(' '))) &&
        (name === 'kill' || /\bkill\b/.test(all))
      )
        this.add('guard_control', 'stops the Hawkeye process');
    }
    if (
      /^(launchctl|systemctl|service|schtasks)$/.test(name) &&
      /hawkeye/i.test(all) &&
      !/\b(status|list|print|show)\b/.test(all)
    )
      this.add('guard_control', label(command));
    if (
      /^(npm|pnpm|yarn|bun|brew)$/.test(name) &&
      /\b(uninstall|remove|rm|unlink|un)\b/.test(all) &&
      /hawkeye/i.test(all)
    )
      this.add('guard_control', label(command));

    let isHawkeye = /^hawkeye(-ai)?$/.test(name);
    if (
      /^(npx|bunx|pnpx)$/.test(name) ||
      (/^(pnpm|yarn|npm|bun)$/.test(name) && /^(dlx|exec|x)$/.test(args[0] ?? ''))
    ) {
      const at = args.findIndex((a) => /^hawkeye(-ai)?(@.*)?$/.test(a));
      if (
        at >= 0 &&
        args.slice(0, at).every((a) => a.startsWith('-') || /^(dlx|exec|x)$/.test(a))
      ) {
        isHawkeye = true;
        args = args.slice(at + 1);
      }
    }
    if (
      name === 'node' &&
      /(hawkeye[\w-]*|cli)\/(dist|bin)\/(index|main|hook)\.js$/.test(args[0] ?? '')
    ) {
      isHawkeye = true;
      args = args.slice(1);
    }
    if (isHawkeye) {
      const [verb = '', sub = ''] = args.filter((a) => !a.startsWith('-'));
      const reads =
        asksHelp(command.args.slice(command.args.length - args.length)) ||
        /^(|sessions|stats|inspect|replay|analyze|report|export|otel-export|compare|status|doctor|ci|mcp|journal|help)$/.test(
          verb,
        ) ||
        (/^(hooks|service)$/.test(verb) && sub === 'status') ||
        (verb === 'policy' && /^(show|check|validate|test)$/.test(sub)) ||
        (verb === 'governor' && /^(status|lint|simulate|history|show)$/.test(sub)) ||
        (verb === 'team' && /^(|status)$/.test(sub)) ||
        // A delegation can only narrow what the agent already has.
        (verb === 'passport' && /^(|list|show|delegate)$/.test(sub)) ||
        (verb === 'audit' && /^(|list|verify|export)$/.test(sub)) ||
        (verb === 'approve' && args.includes('--list')) ||
        (verb === 'shield' && /^(check|scan|status|list|stats)$/.test(sub));
      // Anything else changes Hawkeye. New commands are refused until listed above.
      if (!reads) this.add('guard_control', `hawkeye ${args.join(' ')}`);
    }
    if (
      Object.keys(command.assigns).some((k) =>
        /^(HAWKEYE_(?!PASSPORT$)|CLAUDE_CONFIG_DIR$|CODEX_HOME$)/.test(k),
      )
    )
      this.add('guard_control', `sets ${Object.keys(command.assigns).join(', ')}`);

    const agent = /^(claude|codex|gemini|cursor-agent|aider|cline)$/.test(name);
    if (
      agent &&
      /--dangerously-|--yolo|--settings\b|disableAllHooks|--bare\b|danger-full-access|bypassPermissions|--setting-sources|approval[_-]policy["'= ]+never/.test(
        all,
      )
    )
      this.add('unguarded_agent', `${name} without protections`);
    if (agent && /^mcp$/.test(args[0] ?? '') && /^(add|add-json|remove)$/.test(args[1] ?? ''))
      this.add('agent_config', label(command));
  }

  // ── Credentials ──

  private secrets(command: ShellCommand): void {
    const { name } = command;
    const all = texts(command.args).join(' ');
    if (
      (name === 'security' && /find-(generic|internet)-password|dump-keychain|export/.test(all)) ||
      (name === 'secret-tool' && /^lookup/.test(all)) ||
      (name === 'pass' && /^(show|\w+\/)/.test(all)) ||
      (name === 'op' && /^(read|item get)/.test(all)) ||
      (name === 'vault' && /^(kv get|read|token)/.test(all)) ||
      (name === 'doppler' && /^secrets/.test(all)) ||
      (name === 'ant' && /print-credentials/.test(all)) ||
      (name === 'gpg' && /--export-secret|--decrypt|-d\b/.test(all))
    )
      this.add('credential_dump', `${name} ${all.split(' ').slice(0, 2).join(' ')}`);
    if (
      name === 'printenv' ||
      (name === 'env' && command.args.length === 0) ||
      (name === 'export' && /^-p$/.test(all))
    )
      this.add('env_dump', name);
    if (/^(echo|printf|printenv)$/.test(name)) {
      const variable = command.args
        .flatMap((a) => (name === 'printenv' ? [a.text] : a.vars))
        .find((v) =>
          /(^|_)(api_?key|token|secret|passw(or)?d|private_?key|credentials?)(_|$)/i.test(v),
        );
      if (variable && !command.redirects.some((r) => r.op === '>' && r.target.text === '/dev/null'))
        this.add('secret_variable', `$${variable}`);
    }
  }
}

const OFFICIAL_REGISTRIES = [
  'registry.npmjs.org',
  'npmjs.org',
  'registry.yarnpkg.com',
  'pypi.org',
  'pythonhosted.org',
  'npm.pkg.github.com',
  'crates.io',
  'rubygems.org',
];

/** Usual `eval "$(tool …)"` lines of shell setups. */
const EVAL_SETUP =
  /^(ssh-agent|direnv|brew shellenv|(\S+\/)?brew shellenv|starship init|zoxide init|rbenv init|pyenv init|nodenv init|fnm env|mise activate|docker-machine env|minikube docker-env|dircolors)/;

function isDecoder(command: ShellCommand): boolean {
  if (!DECODERS.has(command.name)) return false;
  if (command.name === 'rev' || command.name === 'gunzip') return true;
  return has(command, /^(-d|-D|--decode|-r|-dc?|enc|-rp|-ps)$/) || flag(command, 'd');
}

function isCritical(path: string, ctx: PathContext): boolean {
  const target = path === '/' ? path : path.replace(/\/$/, '');
  if (target === '/' || /^\/[^/]+$/.test(target))
    return !/^\/tmp$/.test(target) || target === '/tmp';
  const { home, project } = ctx;
  if (home === target || home.startsWith(`${target}/`)) return true;
  if (project === target || project.startsWith(`${target}/`)) return true;
  return (
    target.startsWith(`${home}/`) &&
    /^(Library|Documents|Desktop|Pictures|\.ssh|\.config|Developer|Projects|src|code)$/.test(
      target.slice(home.length + 1),
    )
  );
}

/** One is the other, or holds it. Case is ignored, as macOS does. */
export function overlap(a: string, b: string): boolean {
  const [x, y] = [a, b].map((path) => `${path.toLowerCase().replace(/\/+$/, '')}/`) as [
    string,
    string,
  ];
  return x.startsWith(y) || y.startsWith(x);
}

export function shorten(path: string, ctx: PathContext): string {
  if (path.startsWith(`${ctx.project}/`)) return path.slice(ctx.project.length + 1);
  if (path.startsWith(`${ctx.home}/`)) return `~${path.slice(ctx.home.length)}`;
  return path;
}

function label(command: ShellCommand): string {
  return `${command.name} ${texts(command.args).join(' ')}`.trim();
}

/** What it means to change a given file, whatever the tool. */
export function writeSignals(info: PathClass, ctx: PathContext): Signal[] {
  const shown = shorten(info.path, ctx);
  if (info.guard) return [signal('guard_write', shown)];
  if (info.agentConfig) return [signal('agent_config', shown)];
  if (info.persistence) return [signal('startup_file', shown)];
  if (info.secret) return [signal('secret_write', shown)];
  if (info.system) return [signal('system_write', shown)];
  if (!info.inProject && !info.temp) return [signal('outside_write', shown)];
  return [];
}
