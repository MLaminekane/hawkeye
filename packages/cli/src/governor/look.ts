/**
 * Looks at what a command would really do: reads its files, asks the tool for a dry run, plans.
 * What is found makes the command look more serious, never less. The one exception is a Terraform
 * plan that changes nothing.
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import {
  classifySql,
  readManifests,
  readPlan,
  worst,
  type Classification,
  type ContentReport,
} from '@mklamine/hawkeye-core/governor';
import { capture } from './exec.js';

const MAX_INPUT = 32 * 1024 * 1024;

export interface Look {
  /** What the person reads before answering. */
  preview: string;
  /** Hash of everything the approval covers besides the arguments. */
  proof: string;
  /** Standard input already read, to give to the tool. */
  input?: Buffer;
  /** Runs this instead of the original arguments: a plan that cannot change anymore. */
  args?: string[];
  /** Temporary folder to delete at the end. */
  folder?: string;
  /** The command cannot work: its own error, shown instead of a decision. */
  failure?: { code: number; output: string };
}

const sha = (...parts: (string | Buffer)[]): string => {
  const hash = createHash('sha256');
  for (const part of parts) hash.update(part).update('\0');
  return hash.digest('hex');
};

function merge(call: Classification, report: ContentReport): void {
  call.effect = worst(call.effect, report.effect);
  for (const reason of report.reasons)
    if (!call.reasons.includes(reason)) call.reasons.push(reason);
  call.resources = [...new Set([...call.resources, ...report.resources])].slice(0, 200);
}

async function readInput(): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += (chunk as Buffer).length;
    if (size > MAX_INPUT) throw new Error('the standard input is too large to be checked');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

/** Text of the files named by `-f`, folders included. */
function readFiles(path: string, recursive: boolean): Buffer[] {
  if (!existsSync(path)) return [];
  if (!statSync(path).isDirectory()) return [readFileSync(path)];
  return readdirSync(path, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((item) => {
      const file = join(path, item.name);
      if (item.isDirectory()) return recursive ? readFiles(file, true) : [];
      return ['.yaml', '.yml', '.json'].includes(extname(item.name)) ? [readFileSync(file)] : [];
    });
}

async function parseManifests(texts: Buffer[]): Promise<ContentReport> {
  const { parseAllDocuments } = await import('yaml');
  const docs: unknown[] = [];
  for (const text of texts) {
    const parsed = parseAllDocuments(text.toString('utf8'));
    for (const doc of Array.isArray(parsed) ? parsed : []) {
      if (doc.errors.length > 0)
        return { effect: 'unknown', resources: [], reasons: ['a file is not valid YAML'] };
      docs.push(doc.toJS());
    }
  }
  return readManifests(docs);
}

/** Reads the files and the standard input the command depends on. Fast, no network. */
export async function readContent(
  call: Classification,
  args: string[],
  binary: string,
): Promise<{ input?: Buffer; proof: string }> {
  const sql = call.tool === 'psql' || call.tool === 'mysql';
  // The files of a SQL client are its queries: only their content says if it reads.
  if (call.files.length === 0 || (call.effect === 'read' && !sql)) return { proof: '' };
  const parts: Buffer[] = [];
  let input: Buffer | undefined;
  for (const file of call.files) {
    if (file === '-') {
      if (process.stdin.isTTY) {
        merge(call, {
          effect: 'unknown',
          resources: [],
          reasons: ['opens an interactive session'],
        });
        continue;
      }
      input ??= await readInput();
      parts.push(input);
    } else if (/^https?:/.test(file)) continue;
    else if (call.tool === 'kubectl' && args.some((a) => /^(-k|--kustomize)/.test(a)))
      parts.push(Buffer.from(capture(binary, ['kustomize', file]).stdout));
    else
      parts.push(
        ...readFiles(
          file,
          args.some((a) => a === '-R' || a === '--recursive'),
        ),
      );
  }
  if (call.tool === 'kubectl') {
    const report = await parseManifests(parts);
    // The file says which resources a `delete -f` removes, and what an `apply -f` brings.
    if (call.verb === 'delete') report.effect = 'destructive';
    merge(call, report);
  }
  if (sql)
    for (const part of parts) {
      const text = part.toString('utf8');
      merge(call, { ...classifySql(text), resources: [] });
      // `\!` starts a shell, `\i` reads another file.
      if (/^\s*\\(!|i|ir|include|o|copy|w)\b|^\s*\\!/m.test(text))
        merge(call, {
          effect: 'unknown',
          resources: [],
          reasons: ['the script starts something else'],
        });
    }
  return { ...(input ? { input } : {}), proof: parts.length > 0 ? sha(...parts) : '' };
}

const short = (text: string, lines = 60): string => {
  const all = text.trimEnd().split('\n');
  return all.length > lines
    ? `${all.slice(0, lines).join('\n')}\n… ${all.length - lines} more lines`
    : all.join('\n');
};

// ── Terraform ──

/** Options that still make sense with a saved plan. The effect of the others is in the plan. */
const WITH_PLAN =
  /^-(no-color|compact-warnings|json)$|^-(lock|lock-timeout|parallelism|state-out|backup|json)=/;

function planTerraform(call: Classification, args: string[], binary: string): Look {
  const at = args.indexOf(call.verb);
  const global = args.slice(0, at);
  const rest = args.slice(at + 1).map((a) => a.replace(/^--(?=\w)/, '-'));
  const folder = mkdtempSync(join(tmpdir(), 'hawkeye-plan-'));
  let plan = call.files[0];
  try {
    if (!plan) {
      plan = join(folder, 'plan');
      const options = rest.filter((a) => !/^-(auto-approve|input|state-out|backup)(=|$)/.test(a));
      const run = capture(
        binary,
        [
          ...global,
          'plan',
          `-out=${plan}`,
          '-input=false',
          '-no-color',
          ...(call.verb === 'destroy' ? ['-destroy'] : []),
          ...options.filter((a) => a !== '-json' && a !== '-no-color'),
        ],
        { timeout: 15 * 60_000 },
      );
      if (!run.ok)
        return {
          preview: '',
          proof: '',
          folder,
          failure: { code: run.code || 1, output: `${run.stdout}\n${run.stderr}`.trim() },
        };
    }
    const shown = capture(binary, [...global, 'show', '-json', plan], { timeout: 60_000 });
    const report = readPlan(shown.ok ? JSON.parse(shown.stdout) : null);
    // The plan says it better than the word `apply`.
    call.reasons = [];
    merge(call, report);
    // Nothing to change: there is nothing to approve either.
    if (report.effect === 'read') call.effect = 'read';
    const count = (label: string, items: string[]): string[] =>
      items.length > 0
        ? [
            `${label} ${items.length}: ${items.slice(0, 20).join(', ')}${items.length > 20 ? ', …' : ''}`,
          ]
        : [];
    return {
      preview: [
        ...count('destroy', report.destroy),
        ...count('replace', report.replace),
        ...count('update', report.update),
        ...count('create', report.create),
        ...(report.resources.length === 0 ? ['the plan changes no resource'] : []),
      ].join('\n'),
      proof: report.digest,
      folder,
      args: [...global, 'apply', '-input=false', ...rest.filter((a) => WITH_PLAN.test(a)), plan],
    };
  } catch (error) {
    rmSync(folder, { recursive: true, force: true });
    throw error;
  }
}

// ── Kubernetes ──

/** What a namespace takes with it. */
function insideNamespace(binary: string, name: string, options: string[]): string {
  const run = capture(binary, [
    'get',
    'all,configmap,secret,persistentvolumeclaim,ingress',
    '--namespace',
    name,
    '-o',
    'name',
    ...options,
  ]);
  if (!run.ok) return `namespace ${name}: content unknown (${short(run.stderr, 2)})`;
  const items = run.stdout.split('\n').filter(Boolean);
  const kinds = new Map<string, number>();
  for (const item of items) {
    const kind = item.split('/')[0]!.split('.')[0]!;
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
  }
  const summary = [...kinds].map(([kind, n]) => `${n} ${kind}`).join(', ');
  return `namespace ${name}: ${items.length === 0 ? 'nothing found inside' : `${items.length} objects go with it (${summary})`}`;
}

function previewKubernetes(
  call: Classification,
  args: string[],
  binary: string,
  input: Buffer | undefined,
): string {
  const place = (['context', 'cluster', 'kubeconfig', 'server'] as const).flatMap((name) =>
    call.hints[name] ? [`--${name}`, call.hints[name]] : [],
  );
  const out: string[] = [];
  if (call.verb === 'delete')
    for (const item of call.resources)
      if (item.startsWith('namespace/'))
        out.push(insideNamespace(binary, item.split('/')[1]!, place));
  if (call.verb === 'apply') {
    const run = capture(
      binary,
      args.map((a) => (a === 'apply' ? 'diff' : a)),
      { input },
    );
    // `diff` answers 1 when there are differences.
    if (run.code === 0) out.push('no difference with the cluster');
    else if (run.code === 1 && run.stdout) out.push(short(run.stdout));
    else out.push(`diff failed: ${short(run.stderr, 3)}`);
  } else if (
    /^(delete|create|replace|patch|scale|label|annotate|set|expose|run|autoscale|taint|drain|cordon|uncordon|rollout (restart|undo))$/.test(
      call.verb,
    )
  ) {
    const extra = /^(delete|create|replace|patch|scale|label|annotate|expose|run|autoscale)$/.test(
      call.verb,
    )
      ? ['--dry-run=server', '-o', 'name']
      : ['--dry-run=server'];
    const separator = args.indexOf('--');
    const dry =
      separator === -1
        ? [...args, ...extra]
        : [...args.slice(0, separator), ...extra, ...args.slice(separator)];
    const run = capture(binary, dry, { input });
    out.push(
      run.ok
        ? `dry run: ${short(run.stdout, 30) || 'nothing to do'}`
        : `dry run failed: ${short(run.stderr, 3)}`,
    );
  }
  return out.join('\n');
}

// ── The others ──

function previewOthers(call: Classification, args: string[], binary: string): string {
  const dry =
    call.tool === 'aws' && call.verb.startsWith('ec2 ')
      ? '--dry-run'
      : call.tool === 'aws' && /^s3 (rm|cp|mv|sync)$/.test(call.verb)
        ? '--dryrun'
        : call.tool === 'helm' && /^(install|upgrade|uninstall|rollback)$/.test(call.verb)
          ? '--dry-run'
          : null;
  if (!dry) return '';
  const run = capture(binary, [...args, dry]);
  // EC2 answers with an error in both cases.
  if (/DryRunOperation/.test(run.stderr)) return 'dry run: the account is allowed to do it';
  return run.ok ? `dry run:\n${short(run.stdout, 30)}` : `dry run failed: ${short(run.stderr, 3)}`;
}

export const NO_PREVIEW = 'none: this tool has no dry run for this command';

/** Slow part: asks the tool. Only done when a person, or the policy, needs to know. */
export function lookAhead(
  call: Classification,
  args: string[],
  binary: string,
  input: Buffer | undefined,
): Look {
  if ((call.tool === 'terraform' || call.tool === 'tofu') && /^(apply|destroy)$/.test(call.verb))
    return planTerraform(call, args, binary);
  const preview =
    call.tool === 'kubectl'
      ? previewKubernetes(call, args, binary, input)
      : previewOthers(call, args, binary);
  return { preview: preview || NO_PREVIEW, proof: '' };
}
