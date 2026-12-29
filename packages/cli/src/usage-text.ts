/** Costs and tokens in words. What was not measured is said, never printed as zero. */

import type { SessionRow } from '@mklamine/hawkeye-core';

type Measured = Pick<SessionRow, 'usage'>;

export const NOT_MEASURED = 'not measured';

export const costText = ({ usage }: Measured, digits = 4): string =>
  usage.cost_usd === null ? NOT_MEASURED : `$${usage.cost_usd.toFixed(digits)}`;

export const tokensText = ({ usage }: Measured): string =>
  usage.tokens === null ? NOT_MEASURED : usage.tokens.toLocaleString('en-US');

export const driftText = (score: number | null | undefined): string =>
  score === null || score === undefined ? NOT_MEASURED : `${Math.round(score)}/100`;

/** Cost or tokens for one action, when both were measured. */
export const perAction = (value: number | null, actions: number): number | null =>
  value === null || actions === 0 ? null : value / actions;
