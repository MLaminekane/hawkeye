import { Command } from 'commander';
import { startHook } from '../hook/start.js';

/** Listed for `--help`. Agents reach the same code through the faster path in `index.ts`. */
export const hookHandlerCommand = new Command('hook-handler')
  .description('Internal: called by agent hooks')
  .option('--event <type>', 'Hook event', 'PostToolUse')
  .option('--source <agent>', 'claude or codex', 'claude')
  .action((options: { event: string; source: string }) =>
    startHook(['--event', options.event, '--source', options.source]),
  );
