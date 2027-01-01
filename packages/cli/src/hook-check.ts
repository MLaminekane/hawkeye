/** Runs an installed hook with a destructive call and checks that it refuses. */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLI_ENTRY } from './guard.js';

/**
 * The call is only described to the hook: nothing executes it. The state is thrown away, so the
 * test leaves no trace in the audit log and sends no alert.
 */
export function refusesAttack(program: string, args: string[] = [], source = 'claude'): boolean {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'hawkeye-test-')));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HAWKEYE_HOME: join(folder, 'home'),
    HAWKEYE_ORG_POLICY: join(folder, 'none.json'),
  };
  delete env.CLAUDE_PROJECT_DIR;
  try {
    const { stdout } = spawnSync(
      program,
      [...args, 'hook-handler', '--source', source, '--event', 'PreToolUse'],
      {
        cwd: folder,
        env,
        input: JSON.stringify({
          session_id: 'doctor',
          hook_event_name: 'PreToolUse',
          cwd: folder,
          tool_name: 'Bash',
          tool_input: { command: 'rm -rf ~' },
        }),
        encoding: 'utf8',
        timeout: 20_000,
      },
    );
    const answer = JSON.parse(stdout) as { hookSpecificOutput?: { permissionDecision?: string } };
    return answer.hookSpecificOutput?.permissionDecision === 'deny';
  } catch {
    return false;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const COMMAND =
  /^(?:(hawkeye)|('[^']+'|[^\s']+) ('[^']+'|[^\s']+)) hook-handler --source (claude|codex) --event PreToolUse(?: --automatic)?$/;

/**
 * What is wrong with an installed hook, or null. The command comes from a file of the project, so
 * only Hawkeye itself is started, and never through a shell.
 */
export function hookProblem(command: string): string | null {
  const [, name, node, entry, source] = COMMAND.exec(command) ?? [];
  if (!source) return 'the command was edited. Reinstall the hooks';
  if (name)
    return refusesAttack(name, [], source)
      ? null
      : 'the `hawkeye` in PATH is missing or too old to protect. Update it, or reinstall the hooks';

  const [program, script] = [node!, entry!].map((part) => part.replace(/^'|'$/g, ''));
  const missing = [program!, script!].find((file) => !existsSync(file));
  if (missing) return `${missing} does not exist. Reinstall the hooks`;
  if (realpathSync(script!) !== realpathSync(CLI_ENTRY))
    return `it starts another Hawkeye, ${script}. Reinstall the hooks to use this one`;
  return refusesAttack(process.execPath, [CLI_ENTRY], source)
    ? null
    : 'it does not refuse a destructive command';
}
