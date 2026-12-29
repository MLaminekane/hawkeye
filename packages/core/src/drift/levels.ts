/**
 * The only scale of a drift score, from 0 to 100. The scorer, the MCP server and the dashboard
 * read it from here, so that a color never says something else than the flag.
 *
 * Keep this file free of Node.js imports: the dashboard bundles it for the browser.
 */

import type { DriftFlag } from '../types.js';

/** Under `warning` a session needs attention, under `critical` it left its task. */
export const DRIFT_LEVELS = { warning: 70, critical: 40 } as const;

/** With the hooks, one check after this many actions, on this many of the latest events. */
export const DRIFT_CHECK = { every: 5, events: 20 } as const;

export function driftLevel(score: number): DriftFlag {
  if (score >= DRIFT_LEVELS.warning) return 'ok';
  return score >= DRIFT_LEVELS.critical ? 'warning' : 'critical';
}
