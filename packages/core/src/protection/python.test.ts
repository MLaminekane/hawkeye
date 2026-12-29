import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { defaultPolicy, evaluate } from './engine.js';
import { onlyEditsText, REFUSED_NAMES } from './python.js';

const run = (command: string) =>
  evaluate(
    { tool: 'Bash', input: { command } },
    {
      project: '/Users/dev/app',
      cwd: '/Users/dev/app',
      home: '/Users/dev',
      hawkeyeHome: '/Users/dev/.hawkeye',
      policy: defaultPolicy(),
    },
  );
const script = (code: string) => `python3 - <<'EOF'\n${code}\nEOF`;

/** The text is code that deletes, runs and decodes. The script only puts it in a file. */
const TEXT = `'''fs.rmSync("/etc"); exec(atob("eA==")); delete x["/api/home"]; os.system("rm -rf /")'''`;
const EDIT = `import re
p = 'src/a.test.ts'
def change(a, b):
    global s
    assert s.count(a) == 1, a
    s = s.replace(a, b)
s = open(p, encoding='utf-8').read()
change("let root;\\n", ${TEXT})
s, n = re.subn(r"rm\\(.*?\\)", '', s, flags=re.DOTALL)  # rmSync is only a word here
open(p, 'w', encoding='utf-8').write(s)`;

describe('a script that only edits text', () => {
  it.each([
    ['a heredoc', script(EDIT)],
    ['followed by another command', `${script(EDIT)}\npnpm test`],
    ['an argument', `python3 -c 'open("a.js", "w").write("fs.rmSync(\\"/etc\\")")'`],
  ])('does not delete what its text names: %s', (_, command) => {
    expect(run(command).decision).toBe('allow');
  });

  it('is still judged for the files it opens', () => {
    expect(run(script(`print(open('/Users/dev/.ssh/id_rsa').read(), ${TEXT})`)).decision).toBe(
      'deny',
    );
    const settings = `open('.claude/settings.json', 'w').write(${TEXT})`;
    expect(run(script(settings)).decision).not.toBe('allow');
  });
});

describe('nothing is proved, and the text counts as before', () => {
  // The older filter does not know every way to delete. This text is one it refuses, so what is
  // tested here is that the proof does not take it away.
  const SEEN = `\nx = 'shutil.rmtree("/etc")'`;
  it.each([
    ['a deletion', `import shutil\nshutil.rmtree("/etc")`],
    ['a deletion next to an edit', `${EDIT}\nimport os\nos.remove("/etc/hosts")`],
    ['two modules', `import re, os\nos.remove("/etc/hosts")`],
    ['a module with another name', `import re as r\n${TEXT}`],
    ['a part of a module', `from os import remove\nremove("/etc/hosts")${SEEN}`],
    ['a module read after a change', `open('re.py', 'w').write(${TEXT})\nimport re`],
    ['a module by its name', `__import__("shutil").rmtree("/etc")`],
    ['code in a text', `exec('import shutil; shutil.rmtree("/etc")')`],
    ['a name that hides exec', `if False: exec = print\nexec('shutil.rmtree("/etc")')`],
    ['an argument named exec', `dict(exec=1)\nexec('shutil.rmtree("/etc")')`],
    ['a member by its name', `getattr(re, "enum").sys.modules["os"].remove("/etc/hosts")${SEEN}`],
    ['a member of a module', `import re\nre.enum.sys.modules["os"].remove("/etc/hosts")${SEEN}`],
    ['code in an f-string', `f'{__import__("shutil").rmtree("/etc")}'`],
    ['a name in other letters', `ｅxec('shutil.rmtree("/etc")')`],
    ['a line that goes on', `x = \\\n__import__("shutil").rmtree("/etc")`],
    ['a file read another way', `# coding: utf-7\nx = 'rmtree("/etc")'`],
    ['a text that ends early', `x = '\\'; y = '; exec('shutil.rmtree("/etc")')`],
    ['a hidden line', `# a\rexec('shutil.rmtree("/etc")')`],
  ])('%s', (_, code) => {
    expect(onlyEditsText(code)).toBe(false);
    expect(run(script(code)).decision, code).toBe('deny');
  });

  const only = `open("a.js", "w").write('fs.rmSync("/etc")')`;
  it.each([
    ['the shell changes the script', `python3 - <<EOF\n${only}\nEOF`],
    ['the script comes from a pipe', `cat a.py | ${script(only)}`],
    ['the script also reads a file', `python3 - <<'EOF' < b.py\n${only}\nEOF`],
    ['a variable changes Python', `PYTHONPATH=/tmp/x ${script(only)}`],
    ['another program has this name', `./python3 - <<'EOF'\n${only}\nEOF`],
    ['a file is run', `python3 a.py <<'EOF'\n${only}\nEOF`],
    ['another language', `ruby - <<'EOF'\n${only}\nEOF`],
  ])('%s', (_, command) => {
    expect(run(command).decision).toBe('deny');
  });

  it('it runs as root', () => {
    expect(run(`sudo ${script(only)}`).decision).toBe('ask');
  });
});

it('has an opinion about every name of the Python installed here', () => {
  const { stdout, status } = spawnSync(
    'python3',
    ['-c', 'import builtins; print(*[n for n in dir(builtins) if n[0].islower()])'],
    { encoding: 'utf8' },
  );
  if (status !== 0) return;
  const harmless =
    'all any bool dict enumerate int isinstance len list max min open print range repr reversed set sorted str sum tuple zip'.split(
      ' ',
    );
  const unknown = stdout
    .trim()
    .split(/\s+/)
    .filter((name) => !REFUSED_NAMES.has(name) && !harmless.includes(name));
  expect(unknown).toEqual([]);
});
