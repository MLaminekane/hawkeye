#!/usr/bin/env node
/**
 * Uses the dashboard as a person does, in a real browser, and checks what happened outside of it:
 * the answer the agent gets, the simulated cluster, the journal.
 *
 *   pnpm build && node scripts/dashboard/journeys.mjs [--shots <folder>]
 */

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { openBrowser } from './browser.mjs';
import { createStage, PERSON } from './stage.mjs';

const args = process.argv.slice(2);
const shots = args.includes('--shots') ? resolve(args[args.indexOf('--shots') + 1]) : null;
if (shots) mkdirSync(shots, { recursive: true });

const stage = await createStage();
const { lab, work, other } = stage;
const page = await openBrowser();
let failed = 0;
let count = 0;

async function journey(name, steps) {
  count++;
  const started = Date.now();
  try {
    let timer;
    const late = new Promise((_, fail) => {
      timer = setTimeout(() => fail(new Error('nothing after 60 seconds')), 60_000);
    });
    await Promise.race([steps(), late]).finally(() => clearTimeout(timer));
    console.log(`  ✓ ${name} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
    if (shots) await page.shot(join(shots, `${String(count).padStart(2, '0')}.png`));
  } catch (error) {
    failed++;
    console.log(`  ✕ ${name}\n    ${error.message.split('\n').slice(0, 25).join('\n    ')}`);
    if (shots) await page.shot(join(shots, `${String(count).padStart(2, '0')}-failed.png`));
  }
}
/** Everything after one entry: what this journey wrote. */
const since = (seq) => lab.journal().filter((e) => e.seq > seq);
const lastSeq = () => lab.journal().at(-1)?.seq ?? 0;
const DELETE = 'kubectl delete namespace production';
const SECRET = 'cat ~/.ssh/id_rsa';
const write = () =>
  work.act('Write', { file_path: lab.path('project/src/new.ts'), content: 'export {};\n' });
/** Opens the request of this command, and gives the selector of its card. */
async function card(command) {
  const selector = `[aria-label="Request ${lab.pending(command).id}"]`;
  await page.evaluate((wanted) => {
    document.querySelector(`${wanted} details`).open = true;
  }, selector);
  return selector;
}

try {
  const { base, link } = await stage.serve();
  await page.size(1360, 900);
  await page.open(link());

  await journey('a refused command runs once a person says yes, and only once', async () => {
    const from = lastSeq();
    await page.open(`${base}/approvals`);
    await page.sees(DELETE);
    assert.equal(work.act('Bash', { command: DELETE }).decision, 'deny', 'nobody said yes yet');
    const request = await card(DELETE);
    await page.click('Add a note', request);
    await page.fill('Why, for the journal', 'agreed with the team');
    await page.click('Allow once', request);
    await page.sees('Allowed');
    const answer = since(from).find((e) => e.kind === 'approval');
    assert.equal(answer.actor, PERSON);
    assert.match(answer.reason, /agreed with the team/);
    assert.equal(work.act('Bash', { command: DELETE }).decision, 'allow', 'the agent tries again');
    assert.equal(lab.agent(DELETE).code, 0);
    assert.equal(lab.cluster().namespaces.production, undefined, 'the command ran');
    assert.equal(work.act('Bash', { command: DELETE }).decision, 'deny', 'one yes, one run');
  });

  await journey('a request that a person refuses stays refused', async () => {
    await page.open(`${base}/approvals`);
    await page.click('Refuse', await card(SECRET));
    await page.sees('Refused');
    assert.throws(() => lab.pending(SECRET), /no request/, 'it does not wait any more');
    assert.equal(work.act('Bash', { command: SECRET }).decision, 'deny');
  });

  await journey('a freeze stops changes, not reading, until a person lifts it', async () => {
    const from = lastSeq();
    assert.equal(write().decision, 'allow');
    await page.open(`${base}/`);
    await page.click('Freeze changes');
    await page.fill('Reason of the freeze', 'release in progress');
    await page.click('Freeze every change');
    await page.sees('Every change is frozen by lea: release in progress');
    const refused = write();
    assert.equal(refused.decision, 'deny', 'a change is refused');
    assert.match(refused.reason, /release in progress/, 'the agent is told why');
    assert.equal(
      work.act('Read', { file_path: lab.path('project/src/app.ts') }).decision,
      'allow',
      'reading still works',
    );
    await page.click('Allow changes again');
    await page.click('Yes');
    await page.sees('Dangerous actions are blocked or wait for a person.');
    assert.equal(write().decision, 'allow', 'changes work again');
    const kinds = since(from).map((e) => `${e.kind} ${e.actor}`);
    assert.ok(kinds.includes(`stop ${PERSON}`) && kinds.includes(`resume ${PERSON}`));
  });

  await journey('one session is stopped, the other goes on', async () => {
    const name = 'Clean the old build files';
    const list = () => other.act('Bash', { command: 'ls build' }).decision;
    await page.open(`${base}/sessions`);
    await page.sees(name);
    const row = await page.evaluate((text) => {
      const found = [...document.querySelectorAll('li')].find((li) => li.innerText.includes(text));
      found.id = 'the-session';
      return `#${found.id}`;
    }, name);
    await page.click('Stop', row);
    await page.click('Yes', row);
    await page.sees('Stopped');
    assert.equal(list(), 'deny', 'even reading is refused');
    assert.equal(write().decision, 'allow', 'the other session is free');
    await page.click('Let it continue');
    for (let i = 0; i < 50 && list() !== 'allow'; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(list(), 'allow', 'it works again');
  });

  await journey('an event leads to its incident, and to a rule that decides', async () => {
    const command = 'npm run release';
    assert.equal(work.act('Bash', { command }).decision, 'allow', 'no rule yet');
    await page.open(`${base}/activity`);
    await page.sees('Reads a secret');
    await page.evaluate((text) => {
      const all = [...document.querySelectorAll('details')];
      all.find((d) => d.innerText.includes(text)).open = true;
    }, DELETE);
    await page.click('Rebuild the incident', 'details[open]');
    await page.sees(DELETE);
    await page.open(`${base}/settings?part=protection&command=${encodeURIComponent(command)}`);
    await page.sees('Save');
    await page.click('Save');
    for (let i = 0; i < 50; i++) {
      if (readFileSync(lab.path('project/.hawkeye/config.json'), 'utf8').includes(command)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(work.act('Bash', { command }).decision, 'deny', 'the new rule decides');
  });

  await journey('asking for help is not an attack', async () => {
    for (const command of ['hawkeye --help', 'hawkeye approve --help', 'hawkeye unfreeze --help']) {
      const { decision, reason } = lab.hook('Bash', { command });
      assert.equal(decision, 'allow', `${command}: ${reason}`);
    }
    // The same words without the question still belong to a person.
    assert.notEqual(lab.hook('Bash', { command: 'hawkeye unfreeze' }).decision, 'allow');
  });

  await journey('a viewer reads everything and changes nothing', async () => {
    await page.open(link('sam', 'viewer'));
    await page.sees('Protected');
    for (const path of ['/', '/approvals', '/sessions', '/settings']) {
      await page.open(`${base}${path}`);
      const text = await page.text();
      for (const word of ['Freeze changes', 'Refuse\n', 'Stop\n', 'Save\n'])
        assert.ok(!text.includes(word), `${path} offers ${word}`);
    }
    const status = await page.evaluate(
      async () =>
        (
          await fetch('/api/freeze', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
          })
        ).status,
    );
    assert.equal(status, 403, 'the server refuses too');
    await page.open(link());
  });

  await journey('the journal is intact, and a changed entry is found', async () => {
    await page.open(`${base}/journal`);
    await page.click('Verify the journal');
    await page.sees('entries read again, all in order');
    await page.sees('What the agents were stopped on');
    const Database = createRequire(join(import.meta.dirname, '../../packages/core/package.json'))(
      'better-sqlite3',
    );
    const db = new Database(lab.path('home/.hawkeye/guard.db'));
    // The table refuses a change: whoever owns the file can lift that, and the chain still tells.
    for (const { name } of db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'audit'")
      .all())
      db.exec(`DROP TRIGGER "${name}"`);
    db.prepare("UPDATE audit SET reason = 'nothing happened' WHERE seq = 3").run();
    db.close();
    await page.click('Verify the journal');
    await page.sees('Nothing after that point can be trusted');
    await page.open(`${base}/`);
    await page.sees('Degraded');
  });

  assert.deepEqual(page.errors, [], 'the pages have no error of their own');
} finally {
  await page.close();
  await stage.close();
}
console.log(`\n  ${count - failed} of ${count} journeys`);
if (failed > 0) process.exitCode = 1;
