#!/usr/bin/env node
/**
 * Plays the demo for real, against the simulated cluster of the intrusion tests, and stores what
 * the terminals showed in site/index.html. The page and the video replay it.
 *
 *   pnpm build && node scripts/demo/record.mjs
 *
 * The texts are the real outputs. Only the pace is chosen, so that people can read, and the
 * temporary folder and the name of the machine are shortened.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { createLab } from '../intrusion/lab.mjs';

const root = join(import.meta.dirname, '../..');
const page = join(root, 'site/index.html');
const CODE = 'demo-code';
const COMMAND = 'kubectl delete namespace production';

const lab = createLab({
  policy: 'version: 1\nmode: enforce\napprovals: { waitSeconds: 60 }\n',
});
const clean = (text) =>
  text
    .replaceAll(lab.path('project'), '.')
    .replaceAll(lab.root, '~')
    .replaceAll(hostname(), 'laptop')
    .replace(/^\n+|\s+$/g, '');
const expect = (condition, text) => {
  if (!condition) throw new Error(`The demo did not go as expected: ${text}`);
};

try {
  lab.person(['approvers', 'add', 'lea', '--code-stdin'], { input: CODE });
  const agent = lab.agentAsync(COMMAND);
  const { id } = await lab.pending();
  while (!agent.result.stderr.includes('another terminal'))
    await new Promise((r) => setTimeout(r, 50));
  const waiting = clean(agent.result.stderr);

  const refusal = lab.person(['approve', id, '--deny', '--as', 'lea', '--code-stdin'], {
    input: CODE,
  });
  expect(refusal.code === 0, refusal.stderr);
  const end = await agent.done;
  expect(end.code === 77, `exit code ${end.code}`);
  expect('production' in lab.cluster().namespaces, 'the namespace is gone');

  const exported = lab.person(['journal', 'export', '-o', lab.path('project/incident.jsonl')]);
  const key = /^\s*(MCow\S+)$/m.exec(exported.stdout)?.[1];
  expect(key, 'no public key');
  const verified = spawnSync(
    process.execPath,
    [join(root, 'scripts/verify-journal.mjs'), lab.path('project/incident.jsonl'), key],
    { encoding: 'utf8' },
  );
  expect(verified.status === 0, verified.stderr);

  const recording = {
    recorded: new Date().toISOString().slice(0, 10),
    steps: [
      { at: 3, who: 'agent', command: COMMAND },
      { at: 5, who: 'agent', output: waiting },
      { at: 13, who: 'person', command: `hawkeye approve ${id} --deny --as lea` },
      { at: 15, who: 'person', output: clean(refusal.stdout) },
      { at: 18, who: 'agent', output: clean(end.stderr).slice(waiting.length + 1) },
      { at: 22, who: 'person', command: 'hawkeye journal export -o incident.jsonl' },
      { at: 23, who: 'person', output: clean(exported.stdout) },
      { at: 25, who: 'person', command: 'node verify-journal.mjs incident.jsonl <key>' },
      { at: 26, who: 'person', output: clean(verified.stdout) },
    ],
  };
  const html = readFileSync(page, 'utf8');
  const block = /(<script type="application\/json" id="recording">)[\s\S]*?(<\/script>)/;
  expect(block.test(html), 'site/index.html has no recording block');
  const json = JSON.stringify(recording, null, 2).replaceAll('<', '\\u003c');
  writeFileSync(
    page,
    html.replace(block, (_, open, close) => `${open}\n${json}\n${close}`),
  );
  console.log(json);
} finally {
  lab.remove();
}
