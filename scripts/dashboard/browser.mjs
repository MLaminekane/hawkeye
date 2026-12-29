/** A headless Chrome with an empty profile, driven without any library. Needs Chrome, or CHROME=/path. */

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dirname, '../..');
const { WebSocket } = createRequire(join(root, 'packages/cli/package.json'))('ws');
const chrome =
  process.env.CHROME ??
  (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : 'google-chrome');

export async function openBrowser() {
  const profile = mkdtempSync(join(tmpdir(), 'hawkeye-browser-'));
  const child = spawn(
    chrome,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--hide-scrollbars',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  const address = await new Promise((done, fail) => {
    let log = '';
    child.on('error', fail);
    child.on('exit', () => fail(new Error(`Chrome stopped: ${log.slice(-300)}`)));
    child.stderr.on('data', (chunk) => {
      log += chunk;
      const found = /DevTools listening on ws:\/\/([^/]+)/.exec(log);
      if (found) done(found[1]);
    });
  });
  const [target] = (await (await fetch(`http://${address}/json`)).json()).filter(
    (t) => t.type === 'page',
  );
  const socket = new WebSocket(target.webSocketDebuggerUrl, { maxPayload: 1 << 28 });
  await new Promise((done, fail) => socket.on('open', done).on('error', fail));

  let last = 0;
  const waiting = new Map();
  const errors = [];
  socket.on('message', (raw) => {
    const message = JSON.parse(String(raw));
    if (message.id) {
      const { done, fail } = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) fail(new Error(message.error.message));
      else done(message.result);
    } else if (message.method === 'Runtime.exceptionThrown')
      errors.push(message.params.exceptionDetails.exception?.description ?? 'unknown error');
  });
  const send = (method, params = {}) =>
    new Promise((done, fail) => {
      const id = ++last;
      waiting.set(id, { done, fail });
      socket.send(JSON.stringify({ id, method, params }));
    });
  await send('Runtime.enable');
  await send('Page.enable');

  const evaluate = async (fn, ...args) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression: `(${fn})(...${JSON.stringify(args)})`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails)
      throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  const page = {
    /** Errors of the page itself. */
    errors,
    send,
    evaluate,
    async size(width, height, mobile = false) {
      await send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: mobile ? 2 : 1,
        mobile,
      });
    },
    async open(url) {
      await send('Page.navigate', { url });
      await page.settled();
    },
    /** Loaded, and nothing says "loading" any more. */
    async settled(limit = 20_000) {
      const end = Date.now() + limit;
      await new Promise((r) => setTimeout(r, 250));
      while (Date.now() < end) {
        const ready = await evaluate(
          () =>
            document.readyState === 'complete' &&
            !document.querySelector('[role=status] .animate-pulse') &&
            (document.querySelector('#root')?.childElementCount ?? 1) > 0,
        ).catch(() => false);
        if (ready) return new Promise((r) => setTimeout(r, 200));
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error('the page does not settle');
    },
    text: () => evaluate(() => document.body.innerText),
    async sees(text, limit = 15_000) {
      const end = Date.now() + limit;
      while (Date.now() < end) {
        if ((await page.text()).includes(text)) return true;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error(`the page never shows "${text}"\n${(await page.text()).slice(0, 1500)}`);
    },
    /** Clicks the first visible button or link with this text, inside `scope` when given. */
    async click(text, scope = 'body') {
      const end = Date.now() + 10_000;
      while (Date.now() < end) {
        const done = await evaluate(
          (wanted, within) => {
            const all = [...document.querySelectorAll(within)].flatMap((box) => [
              ...box.querySelectorAll('button, a, summary, label'),
            ]);
            const found = all.find(
              (e) =>
                !e.disabled &&
                e.getClientRects().length > 0 &&
                (e.innerText.trim() === wanted || e.getAttribute('aria-label') === wanted),
            );
            found?.click();
            return Boolean(found);
          },
          text,
          scope,
        );
        if (done) return new Promise((r) => setTimeout(r, 150));
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error(`nothing to click named "${text}"`);
    },
    /** Types in the field with this label, as a person does. */
    async fill(label, value) {
      const found = await evaluate((wanted) => {
        const field = [...document.querySelectorAll('input, textarea, select')].find(
          (e) =>
            e.getClientRects().length > 0 &&
            (e.getAttribute('aria-label') === wanted ||
              e.closest('label')?.innerText.trim().startsWith(wanted)),
        );
        field?.focus();
        field?.select?.();
        return Boolean(field);
      }, label);
      if (!found) throw new Error(`no field named "${label}"`);
      await send('Input.insertText', { text: value });
    },
    async theme(name) {
      await evaluate((theme) => {
        localStorage.setItem('hawkeye-theme', theme);
        document.documentElement.classList.remove('dark', 'light');
        document.documentElement.classList.add(theme);
      }, name);
      await new Promise((r) => setTimeout(r, 300));
    },
    async shot(file, { full = true } = {}) {
      const { data } = await send('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: full,
        ...(full
          ? {
              clip: {
                x: 0,
                y: 0,
                ...(await evaluate(() => ({
                  width: innerWidth,
                  height: Math.min(document.documentElement.scrollHeight, 6000),
                }))),
                scale: 1,
              },
            }
          : {}),
      });
      writeFileSync(file, Buffer.from(data, 'base64'));
    },
    async close() {
      socket.close();
      const closed = new Promise((done) => child.once('exit', done));
      if (child.exitCode === null && child.kill()) await closed;
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    },
  };
  return page;
}
