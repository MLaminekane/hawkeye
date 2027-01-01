/**
 * The application for the Mac: the dashboard in its own window. Its source is `app/Hawkeye.swift`.
 *
 * It is compiled on the machine that uses it. A ready binary would need an Apple account to be signed,
 * and nobody could compare it with its source.
 */

import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { delimiter, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { xml } from './commands/monitor.js';
import { CLI_ENTRY } from './guard.js';
import { getStableNodePath } from './hook-config.js';
import { NOTICE_KEY } from './mac-notice.js';

const run = promisify(execFile);
const ID = 'ai.hawkeye.app';
const SOURCE = join(import.meta.dirname, '..', 'app');

export interface AppState {
  supported: boolean;
  /** Without the tools of Apple for developers, nothing can be compiled. */
  compiler: boolean;
  installed: boolean;
  /** Hawkeye or Node changed since: the application may not start, or misses something. */
  outdated: boolean;
  file: string;
}

// Snapshot the actual runtime, not just its paths. The signed bundle holds the reference hashes.
function manifest(): Record<string, string> {
  const core = dirname(fileURLToPath(import.meta.resolve('@mklamine/hawkeye-core')));
  const dashboard = [join(SOURCE, '../../dashboard/dist'), join(SOURCE, '../dashboard')].find(
    (folder) => existsSync(join(folder, 'index.html')),
  );
  if (!dashboard) throw new Error('Build the dashboard before installing the application');
  const paths = [
    getStableNodePath(),
    join(core, '../package.json'),
    join(SOURCE, '../package.json'),
  ];
  for (const folder of [dirname(CLI_ENTRY), core, dashboard]) {
    for (const file of readdirSync(folder, { recursive: true, withFileTypes: true })) {
      if (file.isFile() && (folder === dashboard || /\.(js|json|cjs|mjs)$/.test(file.name)))
        paths.push(join(file.parentPath, file.name));
    }
  }
  return Object.fromEntries(
    paths
      .sort()
      .map((path) => [path, createHash('sha256').update(readFileSync(path)).digest('hex')]),
  );
}

/** What the application depends on. Written in it, to know later if it is still right. */
function fingerprint(files = manifest()): string {
  const hash = createHash('sha256');
  for (const name of ['Hawkeye.swift', 'Native.swift', 'Notice.swift', 'Hawkeye.icns'])
    hash.update(readFileSync(join(SOURCE, name)));
  return hash
    .update(JSON.stringify(files))
    .update(`${getStableNodePath()}\n${CLI_ENTRY}`)
    .digest('hex');
}

/** Asked first: `swiftc` alone opens a window of the system when the tools are missing. */
function hasCompiler(): boolean {
  try {
    execFileSync('/usr/bin/xcode-select', ['-p'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const appPath = (folder: string): string => join(folder, 'Hawkeye.app');
const userApps = (): string => join(homedir(), 'Applications');

/** The Info.plist of our application, or null: another program can have the same name. */
function ours(folder: string): string | null {
  try {
    const text = readFileSync(join(appPath(folder), 'Contents', 'Info.plist'), 'utf8');
    return text.includes(`<string>${ID}</string>`) ? text : null;
  } catch {
    return null;
  }
}

export function appState(folder = userApps()): AppState {
  const supported = process.platform === 'darwin';
  const plist = supported ? ours(folder) : null;
  return {
    supported,
    compiler: supported && hasCompiler(),
    installed: plist !== null,
    outdated: plist !== null && !plist.includes(fingerprint()),
    file: appPath(folder),
  };
}

export function infoPlist(
  version: string,
  env: NodeJS.ProcessEnv = process.env,
  files = manifest(),
): string {
  const values: Record<string, string> = {
    CFBundleIdentifier: ID,
    CFBundleName: 'Hawkeye',
    CFBundleExecutable: 'Hawkeye',
    CFBundleIconFile: 'Hawkeye',
    CFBundlePackageType: 'APPL',
    CFBundleShortVersionString: version,
    CFBundleVersion: version,
    LSMinimumSystemVersion: '13.0',
    LSApplicationCategoryType: 'public.app-category.developer-tools',
    HawkeyeNode: getStableNodePath(),
    HawkeyeEntry: CLI_ENTRY,
    [NOTICE_KEY]: '1',
    HawkeyeSource: fingerprint(files),
    // An empty or relative entry means the current folder: a project could then replace git.
    HawkeyePath: (env.PATH ?? '')
      .split(delimiter)
      .filter((part) => part.startsWith('/') && !/\/node_modules\/|\/\.hawkeye\//.test(`${part}/`))
      .join(delimiter),
    ...(env.HAWKEYE_HOME ? { HawkeyeHome: env.HAWKEYE_HOME } : {}),
  };
  const lines = Object.entries(values).map(
    ([key, value]) => `  <key>${key}</key><string>${xml(value)}</string>`,
  );
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${lines.join('\n')}
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict>
</plist>
`;
}

/** Compiles the application and puts it in the Applications folder of the account. No administrator right. */
export async function installApp(folder = userApps(), flags: string[] = []): Promise<string> {
  if (process.platform !== 'darwin') throw new Error('The application only exists for macOS');
  if (!hasCompiler())
    throw new Error('The tools of Apple are missing. Install them with: xcode-select --install');
  const target = appPath(folder);
  if (existsSync(target) && ours(folder) === null)
    throw new Error(`${target} is another application. Move it first`);
  mkdirSync(folder, { recursive: true });
  // Next to its place, so that the last step is one rename: never half an application.
  const work = mkdtempSync(join(folder, '.hawkeye-'));
  try {
    const contents = join(appPath(work), 'Contents');
    mkdirSync(join(contents, 'MacOS'), { recursive: true });
    mkdirSync(join(contents, 'Resources'));
    const { version } = JSON.parse(readFileSync(join(SOURCE, '..', 'package.json'), 'utf8'));
    const files = manifest();
    writeFileSync(join(contents, 'Resources', 'Integrity.json'), JSON.stringify(files));
    writeFileSync(join(contents, 'Info.plist'), infoPlist(version, process.env, files));
    copyFileSync(join(SOURCE, 'Hawkeye.icns'), join(contents, 'Resources', 'Hawkeye.icns'));
    const arch = process.arch === 'x64' ? 'x86_64' : 'arm64';
    copyFileSync(join(SOURCE, 'Hawkeye.swift'), join(work, 'main.swift'));
    await run('/usr/bin/swiftc', [
      '-O',
      '-swift-version',
      '5',
      '-target',
      `${arch}-apple-macosx13.0`,
      ...flags,
      '-o',
      join(contents, 'MacOS', 'Hawkeye'),
      join(work, 'main.swift'),
      join(SOURCE, 'Native.swift'),
      join(SOURCE, 'Notice.swift'),
    ]).catch((error: { stderr?: string }) => {
      throw new Error(`The application was not compiled: ${(error.stderr ?? '').slice(0, 1000)}`);
    });
    // Signed for this machine only. Without it, the system does not see that a file changed.
    await run('/usr/bin/codesign', ['--force', '--sign', '-', appPath(work)]);
    rmSync(target, { recursive: true, force: true });
    renameSync(appPath(work), target);
    return target;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export function removeApp(folder = userApps()): boolean {
  if (ours(folder) === null) return false;
  rmSync(appPath(folder), { recursive: true });
  return true;
}
