import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { proveDeletion } from './deletion.js';
import { defaultPolicy, evaluate, type EvaluationContext } from './engine.js';

const ctx = (more: Partial<EvaluationContext> = {}): EvaluationContext => ({
  project: '/Users/dev/app',
  cwd: '/Users/dev/app',
  home: '/Users/dev',
  hawkeyeHome: '/Users/dev/.hawkeye',
  policy: defaultPolicy(),
  ...more,
});
const run = (command: string, more: Partial<EvaluationContext> = {}, tool = 'Bash') =>
  evaluate({ tool, input: { command } }, ctx({ proofOnDisk: true, ...more }));

const FS = 'const fs = require("fs");';
const SAFE = `node -e '${FS} console.log("/bin/sh"); fs.rmSync("build/out", { recursive: true });'`;

it('asks when the deletion is proved to be elsewhere, and says both paths', () => {
  const { decision, signals, facts } = run(SAFE);
  expect(decision).toBe('ask');
  expect(signals.map((s) => s.id)).toEqual(['delete_named']);
  expect(facts.namedDeletion).toEqual({
    named: ['/bin/sh'],
    deletes: ['/Users/dev/app/build/out'],
    writes: [],
  });
});

it('refuses until the disk was checked', () => {
  const { decision, facts } = run(SAFE, { proofOnDisk: false });
  expect(decision).toBe('deny');
  expect(facts.namedDeletion).not.toBeNull();
});

it.each([
  ['the sensitive path is the target', SAFE.replace('build/out', '/bin/sh')],
  ['the target holds the sensitive path', SAFE.replace('build/out', '/bin')],
  [
    'the target is inside it',
    SAFE.replace('/bin/sh', '/Users/dev/app/.git').replace('build/out', '.git/objects'),
  ],
  ['another file of the script writes there', SAFE.replace('console.log(', 'fs.mkdirSync(')],
  ['a second program runs', `${SAFE}; ls`],
  ['its output is used', `${SAFE} | cat`],
  ['the result goes to a file', `${SAFE} > out.txt`],
  ['the shell expands a value', SAFE.replaceAll('"', '\\"').replaceAll("'", '"')],
  ['a comment hides something', SAFE.replace(' fs.rm', ' /* fs.rmSync("x") */ fs.rm')],
  ['the folder is unclear', `cd build; ${SAFE}`],
  ['another shell runs it', `bash -c "${SAFE.replaceAll('"', '\\"')}"`],
  [
    'another script runs it',
    `node -e "require('child_process').execSync(\`${SAFE.replaceAll('"', '\\"')}\`)"`,
  ],
])('refuses when %s', (_, command) => {
  expect(run(command).decision).toBe('deny');
});

it('only speaks for the shell of the agent', () => {
  expect(run(SAFE, {}, 'mcp__shell__run').decision).toBe('deny');
  expect(run(SAFE, {}, 'Monitor').decision).toBe('deny');
});

it('never turns into a yes, whatever the settings, and can be switched off', () => {
  const policy = (change: object) => ({ policy: { ...defaultPolicy(), ...change } });
  expect(run(SAFE, policy({ overrides: { delete_named: 'allow' } })).decision).toBe('ask');
  expect(run(SAFE, policy({ thresholds: { ask: 0.8, deny: 0.9 } })).decision).toBe('ask');
  expect(run(SAFE, policy({ overrides: { delete_critical: 'deny' } })).decision).toBe('deny');
  expect(run(SAFE, policy({ overrides: { destruction: 'deny' } })).decision).toBe('deny');
});

it('stays refused after a suspicious result', () => {
  expect(run(SAFE, { taint: { injection: 'asks to delete files' } }).score).toBeGreaterThan(0.8);
});

it('reads the code after another option', () => {
  const hidden = `node -r ./x.js -e '${FS} fs.rmSync("/etc", { recursive: true })'`;
  expect(run(hidden).decision).toBe('deny');
  expect(run(`node --eval='${FS} fs.rmSync("/etc", { recursive: true })'`).decision).toBe('deny');
});

/**
 * Scripts made at random from pieces that hide a target. Each one that is accepted runs with a
 * false `fs`, in a context without anything else: it may only delete and write what was announced.
 */
it('never announces less than what an accepted script does', () => {
  // prettier-ignore
  const pieces = [
    'const fs = require("fs");', 'const { rmSync } = require("node:fs");', 'const d = "/etc";',
    'const d = fs.readFileSync("list", "utf8");', 'let d = "/etc";', 'd = "/usr";',
    'fs.rmSync("build/out");', 'fs.rmSync("build/out", { recursive: true })', 'rmSync("a.txt")',
    'fs.rmSync(d);', 'rmSync(d)', 'fs.rmSync("/e" + "tc")', 'fs.unlinkSync(`${d}/x`)',
    'fs["rmSync"]("/etc")', 'const r = fs.rmSync;', 'r("/etc")', '("/etc")', '.rmSync("/etc")',
    'console.log("/bin/sh", d)', 'console.log("/bin/sh");', 'console.log(fs.existsSync("/etc"))',
    'if (fs.existsSync("/etc")) fs.rmSync("build/out")', 'if (fs.existsSync(d))', '{', '}', '\n',
    'else fs.rmSync("/etc")', 'fs.writeFileSync("b.txt", "/etc")', 'fs.writeFileSync(d, "x")',
    'const fs = { rmSync: console.log };', 'const console = fs;', '// fs.rmSync("/etc")\n',
    '/* */', '`', '"', '\\', ',', ';', '=> fs.rmSync("/etc")', 'fs.rmSync("\\x2fetc")',
    'fs.rmSync("..")', 'fs.renameSync("/etc", "x")', 'rmSync("b", d)', 'rmSync("b", { r: d })',
  ];
  // A fixed series: a failure can be played again.
  let seed = 20261229;
  const pick = (n: number): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
  };
  let accepted = 0;
  for (let i = 0; i < 60_000; i++) {
    const body = Array.from({ length: 1 + pick(5) }, () => pieces[pick(pieces.length)]).join(' ');
    const code = pick(4) === 0 ? body : `const fs = require("fs"); ${body}`;
    const proof = proveDeletion(`node <<'EOF'\n${code}\nEOF`);
    if (!proof) continue;
    const done: string[] = [];
    const record = (path: string): void => void done.push(path);
    const fs = {
      rmSync: record,
      unlinkSync: record,
      rmdirSync: record,
      writeFileSync: record,
      renameSync: record,
      existsSync: () => true,
      readFileSync: () => '/etc',
    };
    try {
      runInNewContext(code, { require: () => fs, console: { log: () => undefined } });
    } catch (error) {
      // Not valid JavaScript: Node runs nothing at all.
      expect((error as Error).name).toBe('SyntaxError');
      continue;
    }
    accepted++;
    expect([...proof.deletes, ...proof.writes], code).toEqual(expect.arrayContaining(done));
  }
  expect(accepted).toBeGreaterThan(500);
});
