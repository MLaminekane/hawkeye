#!/usr/bin/env node
/**
 * Takes a picture of every page of the dashboard, on a simulated machine.
 *
 *   pnpm build && node scripts/dashboard/shots.mjs <folder> [--pages /,/log] [--no-mobile]
 */

import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openBrowser } from './browser.mjs';
import { createStage } from './stage.mjs';

const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const folder = resolve(args[0] ?? 'shots');
const pages = (
  option('--pages') ??
  '/,/approvals,/activity,/agents,/policy,/journal,/intrusion,/apps,/sentinel,/sessions,/session,/compare,/settings'
).split(',');
mkdirSync(folder, { recursive: true });

const stage = await createStage();
const browser = await openBrowser();
try {
  await stage.machine();
  const { base, link } = await stage.serve();
  await browser.size(1360, 900);
  await browser.open(link());
  const sessions = await browser.evaluate(async () => (await fetch('/api/sessions')).json());
  const ids = sessions.map((s) => s.id).join(',');
  for (const page of pages) {
    // The page of one session: its address is only known now.
    const path = page === '/session' ? `/session/${sessions.at(-1).id}` : page;
    const name = page === '/' ? 'home' : page.slice(1).replace(/\W+/g, '-');
    await browser.open(`${base}${path}${path === '/compare' ? `?ids=${ids}` : ''}`);
    for (const theme of ['light', 'dark']) {
      await browser.theme(theme);
      await browser.shot(join(folder, `${name}-${theme}.png`));
    }
    if (!args.includes('--no-mobile')) {
      await browser.size(390, 844, true);
      await browser.settled();
      await browser.shot(join(folder, `${name}-mobile.png`));
      const wide = await browser.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      if (wide > 0) console.log(`  ! ${path} is ${wide} px too wide on a phone`);
      await browser.size(1360, 900);
    }
    console.log(`  ${name}`);
  }
  for (const error of browser.errors) console.log(`  ! ${error.split('\n')[0]}`);
  if (browser.errors.length > 0) process.exitCode = 1;
} finally {
  await browser.close();
  await stage.close();
}
