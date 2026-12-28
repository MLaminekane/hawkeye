#!/usr/bin/env node
/**
 * Films the recording of site/index.html: a video of 30 seconds, in real time.
 *
 *   node scripts/demo/video.mjs [output.mp4]
 *
 * Needs Google Chrome (or CHROME=/path/to/chrome) and nothing else.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = join(import.meta.dirname, '../..');
const { WebSocket } = createRequire(join(root, 'packages/cli/package.json'))('ws');
const output = resolve(process.argv[2] ?? join(root, 'site/demo.mp4'));
const chrome =
  process.env.CHROME ??
  (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : 'google-chrome');

const html = readFileSync(join(root, 'site/index.html'), 'utf8');
const recording = JSON.parse(/id="recording">([\s\S]*?)<\/script>/.exec(html)[1]);

/** Runs in the page: draws each moment on a canvas, and films the canvas. */
async function film({ steps, recorded }) {
  const LENGTH = 30;
  const captions = [
    [3, 'An agent runs a command that deletes production.'],
    [5, 'Hawkeye holds it, and shows what would go with it.'],
    [13, 'A person decides, in another terminal.'],
    [18, 'The agent gets the reason, and is told not to work around it.'],
    [22, 'The record is signed. Anybody can check it.'],
  ];
  const canvas = Object.assign(document.createElement('canvas'), { width: 1280, height: 720 });
  const c = canvas.getContext('2d');
  const display = '800 58px "Avenir Next Condensed", "Arial Narrow", sans-serif';
  const mono = (weight = 400) => `${weight} 19px Menlo, Consolas, monospace`;

  const wrap = (text, columns) =>
    text.split('\n').flatMap((line) => {
      const out = [];
      let rest = line;
      while (rest.length > columns) {
        const cut = rest.lastIndexOf(' ', columns);
        const at = cut > columns / 2 ? cut : columns;
        out.push(rest.slice(0, at));
        rest = `  ${rest.slice(at).trimStart()}`;
      }
      return [...out, rest];
    });
  const card = (lines, small) => {
    c.fillStyle = '#ff5a1f';
    c.fillRect(0, 0, 1280, 720);
    c.fillStyle = '#141210';
    c.font = display;
    lines.forEach((line, i) => c.fillText(line, 80, 290 + i * 66));
    c.font = '500 24px "Avenir Next", system-ui, sans-serif';
    c.fillText(small, 80, 300 + lines.length * 66);
  };
  const draw = (time) => {
    if (time < 3)
      return card(
        ['An agent has your cluster.', 'What may it touch?'],
        `Real output, recorded ${recorded} on a simulated cluster`,
      );
    if (time >= 28)
      return card(
        ['Agents can operate your infrastructure.', 'Hawkeye decides what they may touch.'],
        'Open source: github.com/MLaminekane/hawkeye',
      );
    const past = steps.filter((s) => s.at <= time);
    const { who } = past.at(-1);
    c.fillStyle = '#ff5a1f';
    c.fillRect(0, 0, 1280, 720);
    c.fillStyle = '#141210';
    c.fillRect(24, 64, 1232, 576);
    c.font = '700 24px "Avenir Next", system-ui, sans-serif';
    c.fillText(who === 'agent' ? 'The agent' : 'Lea, on call', 28, 42);
    c.font = '600 28px "Avenir Next", system-ui, sans-serif';
    c.fillText(captions.findLast(([at]) => at <= time)[1], 28, 689);

    const lines = past
      .filter((s) => s.who === who)
      .flatMap((s) => {
        const typed = s.command?.slice(0, Math.ceil((time - s.at) * 45));
        return s.command
          ? [{ text: `$ ${typed}`, bold: true }]
          : [
              ...wrap(s.output, 100).map((text) => ({
                text,
                no: /^hawkeye: refused|^\s*Refused\.|^\{"hawkeye"/.test(text),
              })),
              { text: '' },
            ];
      })
      .slice(-20);
    lines.forEach(({ text, bold, no }, i) => {
      c.font = mono(bold ? 700 : 400);
      c.fillStyle = no ? '#ff9468' : bold ? '#ffffff' : '#e9e2dc';
      c.fillText(text, 48, 104 + i * 27);
    });
  };

  const type = ['video/mp4;codecs=avc1.640028', 'video/mp4', 'video/webm'].find((t) =>
    MediaRecorder.isTypeSupported(t),
  );
  const recorder = new MediaRecorder(canvas.captureStream(30), {
    mimeType: type,
    videoBitsPerSecond: 2_500_000,
  });
  const chunks = [];
  recorder.ondataavailable = (event) => chunks.push(event.data);
  const stopped = new Promise((done) => (recorder.onstop = done));
  draw(0);
  recorder.start();
  const start = performance.now();
  await new Promise((done) => {
    const timer = setInterval(() => {
      const time = (performance.now() - start) / 1000;
      draw(Math.min(time, LENGTH));
      if (time < LENGTH) return;
      clearInterval(timer);
      done();
    }, 1000 / 30);
  });
  recorder.stop();
  await stopped;
  const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
  let text = '';
  for (let i = 0; i < bytes.length; i += 32_768)
    text += String.fromCharCode(...bytes.subarray(i, i + 32_768));
  return { type, data: btoa(text) };
}

const profile = mkdtempSync(join(tmpdir(), 'hawkeye-film-'));
const browser = spawn(
  chrome,
  ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'],
  { stdio: ['ignore', 'ignore', 'pipe'] },
);
try {
  const address = await new Promise((done, fail) => {
    let log = '';
    browser.on('error', fail);
    browser.on('exit', () => fail(new Error(`Chrome stopped: ${log.slice(-300)}`)));
    browser.stderr.on('data', (chunk) => {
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
  const answer = new Promise((done) => socket.on('message', (m) => done(JSON.parse(String(m)))));
  socket.send(
    JSON.stringify({
      id: 1,
      method: 'Runtime.evaluate',
      params: {
        expression: `(${film})(${JSON.stringify(recording)})`,
        awaitPromise: true,
        returnByValue: true,
      },
    }),
  );
  const { result } = await answer;
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
  const { type, data } = result.result.value;
  const file = type.includes('mp4') ? output : output.replace(/\.mp4$/, '.webm');
  writeFileSync(file, Buffer.from(data, 'base64'));
  console.log(`${file} (${type}, ${Math.round((data.length * 0.75) / 1024)} KB)`);
  socket.close();
} finally {
  const closed = new Promise((done) => browser.once('exit', done));
  if (browser.exitCode === null && browser.kill()) await closed;
  rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
