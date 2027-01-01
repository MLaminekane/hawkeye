/** hawkeye monitor, and hawkeye service to keep it running after a crash or a restart. */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { dirname, join } from 'node:path';
import chalk from 'chalk';
import { Command } from 'commander';
import { GuardStore, hawkeyeHome } from '@mklamine/hawkeye-core/protection';
import { sendAlert } from '../alerts.js';
import { CLI_ENTRY, findProject, loadGuardConfig } from '../guard.js';
import { getStableNodePath } from '../hook-config.js';
import { deliver, monitorAlive, runMonitor } from '../monitor.js';
import { refuseInsideAgent } from './control.js';

export const monitorCommand = new Command('monitor')
  .description('send alerts, copy the audit log and check the protection, until stopped')
  .option('--deliver', 'send the alerts that wait, then exit')
  .option('--status', 'say if the monitor is running')
  .option('--test-alert', 'send a test to every alert target of this project')
  .action(async (options: { deliver?: boolean; status?: boolean; testAlert?: boolean }) => {
    const store = new GuardStore();
    try {
      if (options.status) {
        const alive = monitorAlive(store);
        console.log(alive ? `  Running (pid ${store.get('monitor.pid')})` : '  Not running');
        process.exitCode = alive ? 0 : 1;
        return;
      }
      if (options.testAlert) {
        const { alerts } = await loadGuardConfig(findProject(process.cwd()), store, store.home);
        if (alerts.length === 0) console.log('  No alert target is configured or trusted.');
        for (const target of alerts.filter((t) => t.type !== 'siem')) {
          const payload = { event: 'test', time: new Date().toISOString(), reason: 'It works' };
          await sendAlert(target, payload).then(
            () => console.log(`  ${chalk.green('✓')} ${target.type}`),
            (error: Error) => {
              console.log(`  ${chalk.red('✗')} ${target.type}: ${error.message}`);
              process.exitCode = 1;
            },
          );
        }
        return;
      }
      if (options.deliver) {
        // A short wait groups the alerts of one burst in one process.
        await new Promise((done) => setTimeout(done, 300));
        await deliver(store);
        return;
      }
      if (monitorAlive(store) && Number(store.get('monitor.pid')) !== process.pid) {
        console.error('  The monitor already runs.');
        process.exitCode = 1;
        return;
      }
    } finally {
      store.close();
    }
    const stop = new AbortController();
    for (const name of ['SIGINT', 'SIGTERM'] as const) process.on(name, () => stop.abort());
    console.log('  Monitor started.');
    await runMonitor({
      signal: stop.signal,
      log: (line) => console.error(`${new Date().toISOString()} ${line}`),
    });
    const last = new GuardStore();
    last.set('monitor.beat', '0');
    last.close();
  });

// ── Service ──

const LABEL = 'ai.hawkeye.monitor';

interface Service {
  file: string;
  content: string;
  start: string[][];
  stop: string[][];
}

export const xml = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** What to write and run on this system. Nothing needs administrator rights. */
export function serviceFor(
  system: NodeJS.Platform = platform(),
  home = homedir(),
  uid = process.getuid?.() ?? 0,
): Service {
  const program = [getStableNodePath(), CLI_ENTRY, 'monitor'];
  const log = join(hawkeyeHome(), 'monitor.log');
  if (system === 'darwin') {
    const file = join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`);
    return {
      file,
      content: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>${program.map((p) => `<string>${xml(p)}</string>`).join('')}</array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>/dev/null</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict>
</plist>
`,
      start: [['launchctl', 'bootstrap', `gui/${uid}`, file]],
      stop: [['launchctl', 'bootout', `gui/${uid}/${LABEL}`]],
    };
  }
  if (system === 'linux') {
    const quote = (part: string): string =>
      `"${part.replace(/(["\\])/g, '\\$1').replace(/%/g, '%%')}"`;
    return {
      file: join(home, '.config', 'systemd', 'user', 'hawkeye-monitor.service'),
      content: `[Unit]
Description=Hawkeye monitor
StartLimitIntervalSec=0

[Service]
ExecStart=${program.map(quote).join(' ')}
# Keep the secrets of alerts here, for example HAWKEYE_SMTP_URL=...
EnvironmentFile=-${join(hawkeyeHome(), 'monitor.env')}
Restart=always
RestartSec=10
NoNewPrivileges=true

[Install]
WantedBy=default.target
`,
      start: [
        ['systemctl', '--user', 'daemon-reload'],
        ['systemctl', '--user', 'enable', '--now', 'hawkeye-monitor.service'],
      ],
      stop: [['systemctl', '--user', 'disable', '--now', 'hawkeye-monitor.service']],
    };
  }
  throw new Error(
    'Only macOS and Linux are supported. Elsewhere, start `hawkeye monitor` with your own service manager.',
  );
}

const quietly = (steps: string[][]): void => {
  for (const [command, ...args] of steps)
    try {
      execFileSync(command!, args, { stdio: 'ignore' });
    } catch {
      // It was not running.
    }
};

/** Starts the monitor now and at each login. Returns the file it wrote. */
export function installService(service = serviceFor()): string {
  mkdirSync(dirname(service.file), { recursive: true });
  const replaced = existsSync(service.file);
  if (replaced) quietly(service.stop);
  writeFileSync(service.file, service.content);
  // launchd answers before the old monitor has ended, gives it 20 seconds, and refuses the new one
  // in the meantime.
  const deadline = Date.now() + (replaced ? 25_000 : 0);
  for (const step of service.start) startStep(step, deadline);
  return service.file;
}

function startStep([command, ...args]: string[], deadline: number): void {
  for (;;)
    try {
      execFileSync(command!, args, { stdio: ['ignore', 'ignore', 'pipe'] });
      return;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    }
}

export function uninstallService(service = serviceFor()): boolean {
  if (!existsSync(service.file)) return false;
  quietly(service.stop);
  rmSync(service.file);
  return true;
}

function attempt(action: () => void): void {
  try {
    action();
  } catch (error) {
    console.error(chalk.red(`  ${(error as Error).message}`));
    process.exitCode = 1;
  }
}

export const serviceCommand = new Command('service')
  .description('keep the monitor running in the background')
  .addCommand(
    new Command('install')
      .description('start the monitor now and at each login, and restart it if it stops')
      .option('--print', 'show the service file without installing it')
      .action(({ print }: { print?: boolean }) =>
        attempt(() => {
          const service = serviceFor();
          if (print) return console.log(service.content);
          console.log(`  ${chalk.green('●')} Installed: ${installService(service)}`);
          console.log(chalk.dim('  Check it with: hawkeye monitor --status'));
        }),
      ),
  )
  .addCommand(
    new Command('uninstall').description('stop the monitor and remove the service').action(() => {
      refuseInsideAgent();
      attempt(() =>
        console.log(uninstallService() ? '  Removed.' : '  The service is not installed.'),
      );
    }),
  )
  .addCommand(
    new Command('status').description('say if the service is installed and running').action(() =>
      attempt(() => {
        const installed = existsSync(serviceFor().file);
        const store = new GuardStore();
        const alive = monitorAlive(store);
        store.close();
        console.log(
          `  ${installed ? 'Installed' : 'Not installed'}, ${alive ? 'running' : 'not running'}`,
        );
        process.exitCode = alive ? 0 : 1;
      }),
    ),
  );
