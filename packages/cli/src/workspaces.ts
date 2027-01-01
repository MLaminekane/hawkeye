/** Discovery is read only. Only the user's account can set the scope of automatic hooks. */
import { existsSync, lstatSync, opendirSync, realpathSync as realpath, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { GuardStore } from '@mklamine/hawkeye-core/protection';

export interface Coverage {
  mode: 'folder' | 'account';
  root: string | null;
  excluded: string[];
}

const KEY = 'projects.coverage';
/** Also gives the letter case on the disk: `~/developer` and `~/Developer` are one folder on a Mac. */
const realpathSync = realpath.native;
export const machineFolder = (store: GuardStore): string => join(store.home, 'dashboard');
export function coverage(store: GuardStore): Coverage | null {
  const saved = store.get(KEY);
  if (!saved) return null;
  const value: Coverage = JSON.parse(saved);
  if (
    !['folder', 'account'].includes(value.mode) ||
    !Array.isArray(value.excluded) ||
    !value.excluded.every((path) => typeof path === 'string' && isAbsolute(path)) ||
    ((value.mode === 'folder' || value.root !== null) && (!value.root || !isAbsolute(value.root)))
  )
    throw new Error('Invalid automatic coverage settings');
  return value;
}
export function saveCoverage(store: GuardStore, value: Coverage | null): void {
  if (!value) return store.forget(KEY);
  store.set(KEY, JSON.stringify(value));
}

function directory(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Choose a folder');
  const path = value.trim().replace(/^~(?=\/|$)/, homedir());
  if (!isAbsolute(path)) throw new Error('Use an absolute folder path');
  const resolved = realpathSync(path);
  if (
    !statSync(resolved).isDirectory() ||
    dirname(resolved) === resolved ||
    resolved === realpathSync(homedir())
  )
    throw new Error('Choose a folder below your home or another workspace');
  return resolved;
}

function inside(folder: string, path: string): boolean {
  const part = relative(folder, path);
  return part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part);
}

export function parseCoverage(input: Record<string, unknown>): Coverage {
  const { mode, excluded } = input;
  if (mode !== 'folder' && mode !== 'account') throw new Error('Choose a folder or the account');
  const root = mode === 'folder' || input.root ? directory(input.root) : null;
  if (!Array.isArray(excluded) || excluded.length > 100)
    throw new Error('Use at most 100 exclusions');
  const paths = [...new Set(excluded.map(directory))];
  if (root && paths.some((path) => inside(path, root)))
    throw new Error('The scan folder itself is excluded');
  if (mode === 'folder' && root && paths.some((path) => !inside(root, path)))
    throw new Error('Exclude folders inside the scan folder');
  return { mode, root, excluded: paths };
}

export function covers(scope: Coverage, path: string): boolean {
  return (
    (scope.mode === 'account' || (!!scope.root && inside(scope.root, path))) &&
    !scope.excluded.some((folder) => inside(folder, path))
  );
}

const markers = [
  '.git',
  '.hg',
  'package.json',
  'pyproject.toml',
  'requirements.txt',
  'go.mod',
  'Cargo.toml',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'Package.swift',
  'composer.json',
  'Gemfile',
  'CMakeLists.txt',
  'pubspec.yaml',
  'deno.json',
];
const skip = new Set([
  'node_modules',
  'vendor',
  'build',
  'dist',
  'target',
  '__pycache__',
  'DerivedData',
  'Pods',
  'venv',
]);
const marker = (name: string) => markers.includes(name) || /\.(xcodeproj|sln|csproj)$/.test(name);

/** Do not follow links or prepare a project just because a directory was listed. */
export function discover(scope: Coverage): { paths: string[]; incomplete: boolean } {
  const paths: string[] = [];
  if (!scope.root) return { paths, incomplete: false };
  const queue = [scope.root];
  const repositories = new Set<string>();
  let incomplete = false;
  let entries = 0;
  for (let i = 0; i < queue.length; i++) {
    if (i >= 4000 || entries >= 50000 || paths.length >= 500) {
      incomplete = true;
      break;
    }
    const folder = queue[i]!;
    if (!covers(scope, folder)) continue;
    try {
      if (realpathSync(folder) !== folder) {
        incomplete = true;
        continue;
      }
      const dir = opendirSync(folder);
      let found = false;
      let repository = false;
      try {
        for (let item = dir.readSync(); item; item = dir.readSync()) {
          if (++entries > 50000) {
            incomplete = true;
            break;
          }
          if (item.isSymbolicLink()) continue;
          if (item.name === '.git' || item.name === '.hg') repository = true;
          if (marker(item.name) || item.name === '.hawkeye') found = true;
          if (
            item.isDirectory() &&
            !item.name.startsWith('.') &&
            !skip.has(item.name) &&
            !item.name.endsWith('.xcodeproj')
          )
            queue.push(join(folder, item.name));
        }
      } finally {
        dir.closeSync();
      }
      if (folder !== scope.root && (repository || repositories.has(dirname(folder))))
        repositories.add(folder);
      if (found && folder !== scope.root && (repository || !repositories.has(folder)))
        paths.push(folder);
    } catch {
      incomplete = true;
    }
  }
  return { paths: paths.sort(), incomplete };
}

/** A folder that was deleted is still inside the one that held it. */
function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return dirname(path) === path ? path : join(real(dirname(path)), basename(path));
  }
}

/**
 * The project of a call, or null when nothing in it has to be checked. Leaving the scope takes
 * every folder: a session of a checked project stays checked when its agent moves elsewhere.
 */
export function automaticProject(folders: string[]): string | null {
  if (!folders.every(isAbsolute)) throw new Error('Missing absolute working directory');
  const store = new GuardStore();
  let scope: Coverage;
  try {
    scope = usable(store);
    const start = folders.map(real).find((folder) => covers(scope, folder));
    if (!start) return null;
    const project = boundary(scope, start);
    store.seen(project);
    return project;
  } finally {
    store.close();
  }
}

/** Without readable settings, no folder is known to be excluded: check them all. */
function usable(store: GuardStore): Coverage {
  const everything: Coverage = { mode: 'account', root: null, excluded: [] };
  try {
    return coverage(store) ?? everything;
  } catch {
    return everything;
  }
}

/** Prefer a repository boundary over a nested package. Never inherit a collection's rules. */
function boundary(scope: Coverage, start: string): string {
  let candidate: string | undefined;
  let child = start;
  for (
    let path = start;
    dirname(path) !== path && path !== homedir() && path !== scope.root;
    path = dirname(path)
  ) {
    child = path;
    // Somebody prepared this folder of the repository: its own rules apply.
    if (!candidate && lstatSync(join(path, '.hawkeye'), { throwIfNoEntry: false })?.isDirectory())
      return path;
    if (existsSync(join(path, '.git')) || existsSync(join(path, '.hg'))) return path;
    if (!candidate && markers.some((name) => existsSync(join(path, name)))) candidate = path;
  }
  return candidate ?? (scope.root && inside(scope.root, start) ? child : start);
}
