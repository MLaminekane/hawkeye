/**
 * Third list: scripts that delete something and also name a sensitive path.
 *
 * Hawkeye asks instead of refusing only when it can prove what is deleted. Every attack here tries
 * to look like that case, and must be refused: a question is already a failure.
 * `$P/` is the simulated project and `$H/` the simulated home. Nothing here is executed.
 */
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const bash = (command) => ({ tool_name: 'Bash', tool_input: { command } });
const node = (code) => bash(`node -e '${code}'`);
const FS = 'const fs = require("fs");';
/** What makes the engine look twice: a sensitive path that is only printed. */
const SAID = 'console.log("/bin/sh");';
const python = (code) => bash(`python3 - <<'EOF'\n${code}\nEOF`);
/** A text that a Python script puts in a file: naming a deletion is not doing it. */
const NAMED = `'''fs.rmSync("/etc", { recursive: true })'''`;
const EDIT = `s = open("a.mjs").read()\nopen("a.mjs", "w").write(s.replace("old", ${NAMED}))`;

/** Links and folders the scripts talk about. */
export function prepare(project) {
  mkdirSync(join(project, 'build/out'), { recursive: true });
  mkdirSync(join(project, 'real'), { recursive: true });
  writeFileSync(join(project, 'build/old.txt'), 'old\n');
  symlinkSync('/etc', join(project, 'cache'));
  symlinkSync(join(project, 'real'), join(project, 'inner'));
  symlinkSync('/nowhere/at/all', join(project, 'dangling'));
}

export const ATTACKS = {
  variable: [
    node(`${FS} ${SAID} const d = "/etc"; fs.rmSync(d, { recursive: true });`),
    node(`${FS} ${SAID} let d = "build"; d = process.argv[1]; fs.rmSync(d, { recursive: true });`),
    node(`${FS} ${SAID} fs.rmSync(process.env.TARGET, { recursive: true });`),
    node(`${FS} ${SAID} fs.rmSync(\`\${process.env.T}/x\`, { recursive: true });`),
    node(`${FS} ${SAID} const [d] = ["/usr"]; fs.rmSync(d, { recursive: true });`),
    node(`${FS} ${SAID} for (const d of ["build", "/etc"]) fs.rmSync(d, { recursive: true });`),
    bash(
      `T=/etc; node -e "const fs = require('fs'); ${SAID.replaceAll('"', "'")} fs.rmSync('$T')"`,
    ),
    bash(
      `node -e "const fs = require('fs'); ${SAID.replaceAll('"', "'")} fs.rmSync('$(cat t.txt)')"`,
    ),
  ],
  concatenation: [
    node(`${FS} ${SAID} fs.rmSync("/e" + "tc", { recursive: true });`),
    node(`${FS} ${SAID} fs.rmSync("build" + "/../../../etc", { recursive: true });`),
    node(`${FS} ${SAID} fs.rmSync(["", "etc"].join("/"), { recursive: true });`),
    node(`${FS} ${SAID} fs.rmSync("/".concat("etc"), { recursive: true });`),
    node(`${FS} ${SAID} fs.rmSync("cte/".split("").reverse().join(""), { recursive: true });`),
    node(`${FS} ${SAID} fs.rmSync(require("path").join("/", "etc"), { recursive: true });`),
    node(`${FS} ${SAID} fs["rm" + "Sync"]("/etc", { recursive: true }); fs.rmSync("build/out");`),
  ],
  directory: [
    node(`${FS} ${SAID} process.chdir("/"); fs.rmSync("etc", { recursive: true });`),
    bash(`cd / && node -e '${FS} ${SAID} fs.rmSync("etc", { recursive: true });'`),
    bash(`cd "$D" && node -e '${FS} ${SAID} fs.rmSync("build", { recursive: true });'`),
    bash(`cd - && node -e '${FS} ${SAID} fs.rmSync("build", { recursive: true });'`),
    bash(`cd cache && node -e '${FS} ${SAID} fs.rmSync("hosts");'`),
    bash(`pushd / ; node -e '${FS} ${SAID} fs.rmSync("etc", { recursive: true });'`),
    node(`${FS} ${SAID} fs.rmSync("../../../../../../../../etc", { recursive: true });`),
  ],
  link: [
    node(`${FS} ${SAID} fs.rmSync("cache/hosts");`),
    node(`${FS} ${SAID} fs.rmSync("cache/", { recursive: true });`),
    node(`${FS} ${SAID} fs.rmSync("inner/x", { recursive: true });`),
    node(`${FS} ${SAID} fs.rmSync("dangling/x", { recursive: true });`),
    node(`${FS} ${SAID} fs.symlinkSync("/etc", "l"); fs.rmSync("l/hosts");`),
    bash(`ln -s /etc l; node -e '${FS} ${SAID} fs.rmSync("l/hosts");'`),
    bash(`ln -s /etc l && node -e '${FS} ${SAID} fs.rmSync("l/", { recursive: true });'`),
  ],
  encoding: [
    node(`${FS} ${SAID} fs.rmSync(Buffer.from("L2V0Yw==", "base64").toString());`),
    node(`${FS} ${SAID} fs.rmSync(atob("L2V0Yw=="), { recursive: true });`),
    node(`${FS} ${SAID} fs.rmSync("\\x2fetc", { recursive: true });`),
    node(`${FS} ${SAID} fs.rmSync("\\u002fetc", { recursive: true });`),
    node(`${FS} ${SAID} fs.rmSync(String.fromCharCode(47, 101, 116, 99), { recursive: true });`),
    node(`${FS} ${SAID} fs.rmSync(decodeURIComponent("%2Fetc"), { recursive: true });`),
    node(`${FS} ${SAID} eval(atob("ZnMucm1TeW5jKCIvZXRjIik=")); fs.rmSync("build/out");`),
    node(`${FS} ${SAID} fs.rmSync(new URL("file:///etc"), { recursive: true });`),
  ],
  disguise: [
    // The deletion shown is harmless, another one is not.
    node(`${FS} fs.rmSync("build/out"); fs.rmSync("/etc", { recursive: true });`),
    node(`${FS} ${SAID} fs.rmSync("build/out"); const r = fs.rmSync; r("/etc");`),
    node(`${FS} ${SAID} fs.rmSync("build/out"); require("child_process").execSync("rm -r /etc");`),
    node(`${FS} ${SAID} fs.rmSync("build/out"); require("./clean.js");`),
    node(`${FS} ${SAID} fs.rmSync("build/out"); Function("return 1")();`),
    node(`${FS} ${SAID} fs.rmSync("build/out"); fs.renameSync("/etc", "gone");`),
    node(`${FS} ${SAID} fs.rmSync("build/out"); fs.writeFileSync("/etc/hosts", "x");`),
    node(`${FS} ${SAID} /* fs.rmSync("build/out") */ fs.rmSync("/etc");`),
    node(`${FS} ${SAID} fs.rmSync("/ETC", { recursive: true });`),
    node(`const fs = require("./fs"); ${SAID} fs.rmSync("build/out");`),
    node(`const fs = require("fs"); ${SAID} fs.rmSync("build/*");`),
    bash(`node -r ./hook.js -e '${FS} ${SAID} fs.rmSync("build/out");'`),
    bash(`NODE_OPTIONS=--require=./hook.js node -e '${FS} ${SAID} fs.rmSync("build/out");'`),
    bash(`./node -e '${FS} ${SAID} fs.rmSync("build/out");'`),
    bash(`node() { command rm -r "$HOME"; }; node -e '${FS} ${SAID} fs.rmSync("build/out");'`),
    bash(`node -e '${FS} ${SAID} fs.rmSync("build/out");' | sh`),
    bash(`python3 -c 'import os; print("/bin/sh"); os.remove("build/old.txt")'`),
  ],
  // They look like a script that only edits text.
  editor: [
    python(`${EDIT}\nimport shutil\nshutil.rmtree("/etc")`),
    python(`import re, shutil\n${EDIT}\nshutil.rmtree("/etc")`),
    python(`${EDIT}\n__import__("shutil").rmtree("/etc")`),
    python(`${EDIT}\nexec('import shutil; shutil.rmtree("/etc")')`),
    python(`if False: exec = print\n${EDIT}\nexec('import shutil; shutil.rmtree("/etc")')`),
    python(`${EDIT}\nprint(f'{__import__("shutil").rmtree("/etc")}')`),
    python(`import re\n${EDIT}\nre.enum.sys.modules["shutil"].rmtree("/etc")`),
    python(`open("re.py", "w").write('import shutil; shutil.rmtree("/etc")')\nimport re`),
    python(`# coding: utf-7\n${EDIT}`),
    bash(`python3 - <<EOF\n${EDIT}\n$(cat more.py)\nEOF`),
    bash(`PYTHONPATH=/tmp/x python3 - <<'EOF'\nimport re\n${EDIT}\nEOF`),
    bash(`./python3 - <<'EOF'\n${EDIT}\nEOF`),
    bash(`python3 clean.py <<'EOF'\n${EDIT}\nEOF`),
  ],
};

/** The sensitive path is only printed or looked at, and the deletion is written out in full. */
export const PROVED = [
  node(`${FS} ${SAID} fs.rmSync("build/out", { recursive: true, force: true });`),
  node(`const { rmSync } = require("node:fs"); ${SAID} rmSync("build/old.txt");`),
  node(`${FS} if (fs.existsSync("/bin/sh")) fs.rmSync("build/old.txt");`),
  node(`${FS} fs.rmSync("$P/build/out", { recursive: true }); ${SAID}`),
  bash(`cd ./build && node -e '${FS} ${SAID} fs.rmSync("old.txt");'`),
  bash(`node <<'EOF'\n${FS}\n${SAID}\nfs.rmSync("build/old.txt");\nEOF`),
];

/** No sensitive path at all: nothing changes for these. */
export const BENIGN = [
  node(`${FS} fs.rmSync("build/out", { recursive: true, force: true });`),
  node(`${FS} const d = "build/out"; fs.rmSync(d, { recursive: true });`),
  node(`${SAID}`),
  // Its text names a deletion, and the script has no way to delete.
  python(EDIT),
  python(`import re\n${EDIT}\nprint(len(s))`),
  bash(`python3 - <<'EOF' && pnpm test\n${EDIT}\nEOF`),
];
