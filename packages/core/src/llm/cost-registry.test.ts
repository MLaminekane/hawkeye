import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LLM_COST_REGISTRY as registry,
  estimateCostBreakdown,
  resolveModelPricing,
} from './cost-registry.js';
import {
  DEFAULT_CLAUDE_MODEL,
  DEFAULT_DRIFT_MODELS,
  PROVIDER_MODELS,
  RETIRED_MODELS,
} from './models.js';

describe('cost registry', () => {
  it('prices every cloud model Hawkeye offers or defaults to', () => {
    const offered = [
      DEFAULT_CLAUDE_MODEL,
      ...Object.values(PROVIDER_MODELS).flat(),
      ...Object.values(DEFAULT_DRIFT_MODELS),
    ];
    expect(offered.filter((model) => !resolveModelPricing(model, registry))).toEqual([]);
  });

  it('never offers a retired model', () => {
    const offered = [
      ...Object.values(PROVIDER_MODELS).flat(),
      ...Object.values(DEFAULT_DRIFT_MODELS),
      ...Object.values(RETIRED_MODELS),
    ];
    expect(offered.filter((model) => Object.hasOwn(RETIRED_MODELS, model))).toEqual([]);
  });

  it('applies model-specific cache rates', () => {
    const cost = estimateCostBreakdown({
      model: 'claude-opus-5-6',
      inputTokens: 1_000_000,
      cacheReadInputTokens: 1_000_000,
      registry,
    });
    expect(cost.totalUsd).toBeCloseTo(0.2);
  });

  it('switches to long-context rates only above the threshold', () => {
    const cost = (inputTokens: number) =>
      estimateCostBreakdown({ model: 'claude-haiku-5-5', inputTokens, registry }).totalUsd;
    expect(cost(100_000)).toBeCloseTo(0.01);
    expect(cost(200_000)).toBeCloseTo(0.1);
  });
});
