import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export interface LlmPricingEntry {
  /** USD per 1M regular input tokens. */
  input: number;
  /** USD per 1M regular output tokens. */
  output: number;
  /** USD per 1M cache-write input tokens, when the provider exposes them. */
  cacheCreationInput?: number;
  /** USD per 1M cache-read input tokens, when the provider exposes them. */
  cacheReadInput?: number;
  /** USD per 1M reasoning output tokens, when priced differently. */
  reasoningOutput?: number;
  /** USD per 1M streamed output tokens, when priced differently. */
  streamingOutput?: number;
  /** Rates for the whole request once its input exceeds `aboveInputTokens`. */
  longContext?: {
    aboveInputTokens: number;
    input: number;
    output: number;
    cacheCreationInput?: number;
    cacheReadInput?: number;
  };
  aliases?: string[];
}

export interface LlmCostRegistry {
  version?: string;
  updatedAt?: string;
  source?: string;
  models: Record<string, LlmPricingEntry>;
  aliases?: Record<string, string>;
}

export interface LlmCostInput {
  model: string;
  promptTokens?: number;
  inputTokens?: number;
  completionTokens?: number;
  outputTokens?: number;
  cacheCreationInputTokens?: number;
  cacheReadInputTokens?: number;
  reasoningOutputTokens?: number;
  streamingOutputTokens?: number;
  isStreaming?: boolean;
  registry?: LlmCostRegistry;
}

export interface LlmCostBreakdown {
  model: string;
  resolvedModel?: string;
  source: string;
  currency: 'USD';
  inputTokens: number;
  outputTokens: number;
  cacheCreationInputTokens: number;
  cacheReadInputTokens: number;
  reasoningOutputTokens: number;
  streamingOutputTokens: number;
  inputUsd: number;
  outputUsd: number;
  cacheCreationInputUsd: number;
  cacheReadInputUsd: number;
  reasoningOutputUsd: number;
  streamingOutputUsd: number;
  totalUsd: number;
  pricePerMillion?: LlmPricingEntry;
}

const DEFAULT_CACHE_READ_MULTIPLIER = 0.1;
const CACHE_CREATION_MULTIPLIER = 1.25;

export const DEFAULT_LLM_COST_REGISTRY: LlmCostRegistry = {
  version: '2026-12-defaults',
  updatedAt: '2026-12-24',
  source: 'hawkeye-default',
  aliases: {
    'claude-4-opus': 'claude-opus-4-20250514',
    'claude-4-sonnet': 'claude-sonnet-4-20250514',
    'gpt-4.1-latest': 'gpt-4.1',
    'gpt-5-latest': 'gpt-5',
    'gemini-pro': 'gemini-2.5-pro',
    'gemini-flash': 'gemini-3.8-flash',
  },
  // Retired models stay listed so that old sessions keep their cost.
  models: {
    // Anthropic Claude
    'claude-fable-5-2': anthropicPricing(8, 40, { cacheReadInput: 0.2 }),
    'claude-mythos-5-2': anthropicPricing(8, 40, { cacheReadInput: 0.2 }),
    'claude-fable-5-1': anthropicPricing(10, 50, { cacheReadInput: 0.25 }),
    'claude-mythos-5-1': anthropicPricing(10, 50, { cacheReadInput: 0.25 }),
    'claude-fable-5': anthropicPricing(10, 50),
    'claude-mythos-5': anthropicPricing(10, 50),
    'claude-opus-5-6': anthropicPricing(4, 20, { cacheReadInput: 0.2 }),
    'claude-opus-5-5': anthropicPricing(4, 20, { cacheReadInput: 0.2 }),
    'claude-opus-5': anthropicPricing(5, 25),
    'claude-opus-4-8': anthropicPricing(5, 25),
    'claude-opus-4-7': anthropicPricing(5, 25),
    'claude-sonnet-5-6': anthropicPricing(2, 10, { cacheReadInput: 0.1 }),
    'claude-sonnet-5-5': anthropicPricing(2, 10, { cacheReadInput: 0.1 }),
    'claude-sonnet-5': anthropicPricing(2, 10),
    'claude-haiku-5-5': anthropicPricing(0.1, 0.5, {
      longContext: {
        aboveInputTokens: 100_000,
        input: 0.5,
        output: 2.5,
        cacheCreationInput: 0.625,
        cacheReadInput: 0.05,
      },
    }),
    'claude-opus-4-6': anthropicPricing(5, 25, { aliases: ['claude-opus-4-6-latest'] }),
    'claude-sonnet-4-6': anthropicPricing(3, 15, { aliases: ['claude-sonnet-4-6-latest'] }),
    'claude-opus-4-5': anthropicPricing(5, 25, { aliases: ['claude-opus-4-5-latest'] }),
    'claude-sonnet-4-5': anthropicPricing(3, 15, { aliases: ['claude-sonnet-4-5-latest'] }),
    'claude-haiku-4-5': anthropicPricing(1, 5, { aliases: ['claude-haiku-4-5-latest'] }),
    'claude-opus-4-20250514': anthropicPricing(15, 75),
    'claude-sonnet-4-20250514': anthropicPricing(3, 15),
    'claude-haiku-4-5-20251001': anthropicPricing(1, 5),

    // OpenAI
    'gpt-6.3-astra': openAiPricing(8, 40, 0.4),
    'gpt-6.2-astra': openAiPricing(8, 40, 0.4),
    'gpt-6-astra': openAiPricing(10, 50, 1),
    'gpt-6.2-sol': openAiPricing(2, 10, 0.1),
    'gpt-6.1-sol': openAiPricing(2, 10, 0.1),
    'gpt-6-sol': openAiPricing(2, 10, 0.2),
    'gpt-6.1-terra': openAiPricing(1, 5, 0.05),
    'gpt-6-luna': openAiPricing(0.1, 0.5, 0.01),
    'gpt-5.6-sol': openAiPricing(5, 30, 0.5),
    'gpt-5.6-terra': openAiPricing(2, 12, 0.2),
    'gpt-5.6-luna': openAiPricing(0.2, 1.2, 0.02),
    'gpt-5.5': openAiPricing(5, 30, 0.5, { cacheWrites: false }),
    'gpt-5.4': openAiPricing(2.5, 15, 0.25, { cacheWrites: false }),
    'gpt-5.4-mini': cachedInputPricing(0.75, 4.5, 0.075),
    'gpt-5.4-nano': cachedInputPricing(0.2, 1.25, 0.02),
    'gpt-5.3-codex': cachedInputPricing(1.75, 14, 0.175),
    'gpt-5.2': cachedInputPricing(1.75, 14, 0.175),
    'gpt-5.1': cachedInputPricing(1.25, 10, 0.125),
    'gpt-4o': cachedInputPricing(2.5, 10, 1.25),
    'gpt-4o-mini': cachedInputPricing(0.15, 0.6, 0.075),
    'gpt-4.1': cachedInputPricing(2, 8, 0.5),
    'gpt-4.1-mini': cachedInputPricing(0.4, 1.6, 0.1),
    'gpt-4.1-nano': cachedInputPricing(0.1, 0.4, 0.025),
    'gpt-5': cachedInputPricing(1.25, 10, 0.125, ['gpt-5-chat-latest']),
    'gpt-5-mini': cachedInputPricing(0.25, 2, 0.025),
    o3: cachedInputPricing(2, 8, 0.5),
    'o3-mini': cachedInputPricing(1.1, 4.4, 0.55),
    'o4-mini': cachedInputPricing(1.1, 4.4, 0.275),
    o1: cachedInputPricing(15, 60, 7.5),

    // DeepSeek (peak rates; off-peak hours cost half)
    'deepseek-flash': cachedInputPricing(0.3, 1.2, 0.006),
    'deepseek-v4-flash': cachedInputPricing(0.3, 1.2, 0.006),
    'deepseek-v4-pro': cachedInputPricing(1.32, 3.96, 0.044),
    'deepseek-chat': cachedInputPricing(0.28, 0.42, 0.028),
    'deepseek-reasoner': cachedInputPricing(0.28, 0.42, 0.028),

    // Mistral
    'mistral-large-4': cachedInputPricing(0.7, 2.1, 0.07),
    'mistral-5-flash': cachedInputPricing(0.21, 0.6, 0.025),
    'mistral-5-nano': cachedInputPricing(0.105, 0.3, 0.0125),
    'mistral-medium-3-5': cachedInputPricing(1.5, 7.5, 0.15),
    'mistral-large-latest': { input: 0.5, output: 1.5 },
    'mistral-medium-latest': cachedInputPricing(1.5, 7.5, 0.15),
    'mistral-small-latest': cachedInputPricing(0.15, 0.6, 0.015),
    'codestral-latest': { input: 0.3, output: 0.9 },
    'devstral-latest': { input: 0.4, output: 2 },

    // Google Gemini
    'gemini-4-carbon': cachedInputPricing(4, 20, 0.2),
    'gemini-4-neon': cachedInputPricing(3, 15, 0.15),
    'gemini-4-hydrogen': cachedInputPricing(1.5, 7.5, 0.075),
    'gemini-helium': cachedInputPricing(1.5, 7.5, 0.075),
    // Introductory $0.75 / $3.75 rate ends 2026-12-31; standard rate from then on.
    'gemini-3.8-flash': cachedInputPricing(1.5, 7.5, 0.15),
    'gemini-3.6-flash': cachedInputPricing(1.5, 7.5, 0.15),
    'gemini-3.5-flash-lite': cachedInputPricing(0.3, 2.5, 0.03),
    'gemini-3.1-pro-preview': {
      ...cachedInputPricing(2, 12, 0.2),
      longContext: { aboveInputTokens: 200_000, input: 4, output: 18, cacheReadInput: 0.4 },
    },
    'gemini-3.1-flash-lite': cachedInputPricing(0.25, 1.5, 0.025),
    'gemini-2.5-pro': cachedInputPricing(1.25, 10, 0.31),
    'gemini-2.5-flash': cachedInputPricing(0.3, 2.5, 0.075),
    'gemini-2.5-flash-lite': cachedInputPricing(0.1, 0.4, 0.01),
    'gemini-2.0-flash': cachedInputPricing(0.1, 0.4, 0.025),

    // Local runtimes
    llama4: { input: 0, output: 0 },
    'llama3.2': { input: 0, output: 0 },
    mistral: { input: 0, output: 0 },
    codellama: { input: 0, output: 0 },
    'deepseek-coder': { input: 0, output: 0 },
  },
};

export const COST_TABLE: Record<string, { input: number; output: number }> = Object.fromEntries(
  Object.entries(DEFAULT_LLM_COST_REGISTRY.models).map(([model, pricing]) => [
    model,
    { input: pricing.input, output: pricing.output },
  ]),
);

export function loadLlmCostRegistry(options?: {
  path?: string;
  json?: string;
  base?: LlmCostRegistry;
}): LlmCostRegistry {
  const base = options?.base ?? DEFAULT_LLM_COST_REGISTRY;
  const rawJson = options?.json ?? process.env.HAWKEYE_LLM_COST_REGISTRY_JSON;
  if (rawJson) {
    return mergeCostRegistries(base, parseRegistryJson(rawJson, 'HAWKEYE_LLM_COST_REGISTRY_JSON'));
  }

  const registryPath =
    options?.path ?? process.env.HAWKEYE_LLM_COST_REGISTRY ?? defaultRegistryPath();
  if (registryPath && existsSync(registryPath)) {
    const raw = readFileSync(registryPath, 'utf8');
    return mergeCostRegistries(base, parseRegistryJson(raw, registryPath));
  }

  return base;
}

export function mergeCostRegistries(
  base: LlmCostRegistry,
  override: LlmCostRegistry,
): LlmCostRegistry {
  return {
    version: override.version ?? base.version,
    updatedAt: override.updatedAt ?? base.updatedAt,
    source: override.source ?? base.source,
    models: {
      ...base.models,
      ...(override.models ?? {}),
    },
    aliases: {
      ...(base.aliases ?? {}),
      ...(override.aliases ?? {}),
    },
  };
}

export function resolveModelPricing(
  model: string,
  registry: LlmCostRegistry = loadLlmCostRegistry(),
): { resolvedModel: string; pricing: LlmPricingEntry } | null {
  if (!model) return null;
  const normalized = model.trim();
  const exact = registry.models[normalized];
  if (exact) return { resolvedModel: normalized, pricing: exact };

  const alias = registry.aliases?.[normalized] ?? findEntryAlias(normalized, registry);
  if (alias && registry.models[alias]) {
    return { resolvedModel: alias, pricing: registry.models[alias] };
  }

  const lower = normalized.toLowerCase();
  const lowerAlias = Object.entries(registry.aliases ?? {}).find(
    ([from]) => from.toLowerCase() === lower,
  )?.[1];
  if (lowerAlias && registry.models[lowerAlias]) {
    return { resolvedModel: lowerAlias, pricing: registry.models[lowerAlias] };
  }

  const prefixMatch = Object.keys(registry.models)
    .sort((a, b) => b.length - a.length)
    .find((candidate) => lower.startsWith(candidate.toLowerCase()));
  if (prefixMatch) return { resolvedModel: prefixMatch, pricing: registry.models[prefixMatch] };

  return null;
}

export function estimateCostBreakdown(input: LlmCostInput): LlmCostBreakdown {
  const registry = input.registry ?? loadLlmCostRegistry();
  const resolved = resolveModelPricing(input.model, registry);
  const inputTokens = nonNegative(input.promptTokens ?? input.inputTokens);
  const outputTokens = nonNegative(input.completionTokens ?? input.outputTokens);
  const cacheCreationInputTokens = Math.min(
    nonNegative(input.cacheCreationInputTokens),
    inputTokens,
  );
  const cacheReadInputTokens = Math.min(
    nonNegative(input.cacheReadInputTokens),
    Math.max(0, inputTokens - cacheCreationInputTokens),
  );
  const regularInputTokens = Math.max(
    0,
    inputTokens - cacheCreationInputTokens - cacheReadInputTokens,
  );
  const reasoningOutputTokens = Math.min(nonNegative(input.reasoningOutputTokens), outputTokens);
  const regularOutputTokens = Math.max(0, outputTokens - reasoningOutputTokens);
  const streamingOutputTokens = Math.min(
    input.streamingOutputTokens == null
      ? input.isStreaming
        ? regularOutputTokens
        : 0
      : nonNegative(input.streamingOutputTokens),
    regularOutputTokens,
  );
  const nonStreamingOutputTokens = Math.max(0, regularOutputTokens - streamingOutputTokens);

  if (!resolved) {
    return {
      model: input.model,
      source: registry.source ?? 'unknown',
      currency: 'USD',
      inputTokens,
      outputTokens,
      cacheCreationInputTokens,
      cacheReadInputTokens,
      reasoningOutputTokens,
      streamingOutputTokens,
      inputUsd: 0,
      outputUsd: 0,
      cacheCreationInputUsd: 0,
      cacheReadInputUsd: 0,
      reasoningOutputUsd: 0,
      streamingOutputUsd: 0,
      totalUsd: 0,
    };
  }

  const pricing = applyLongContextRates(resolved.pricing, inputTokens);
  const inputUsd = price(regularInputTokens, pricing.input);
  const outputUsd = price(nonStreamingOutputTokens, pricing.output);
  const cacheCreationInputUsd = price(
    cacheCreationInputTokens,
    pricing.cacheCreationInput ?? pricing.input,
  );
  const cacheReadInputUsd = price(cacheReadInputTokens, pricing.cacheReadInput ?? pricing.input);
  const reasoningOutputUsd = price(
    reasoningOutputTokens,
    pricing.reasoningOutput ?? pricing.output,
  );
  const streamingOutputUsd = price(
    streamingOutputTokens,
    pricing.streamingOutput ?? pricing.output,
  );

  return {
    model: input.model,
    resolvedModel: resolved.resolvedModel,
    source: registry.source ?? 'custom',
    currency: 'USD',
    inputTokens,
    outputTokens,
    cacheCreationInputTokens,
    cacheReadInputTokens,
    reasoningOutputTokens,
    streamingOutputTokens,
    inputUsd,
    outputUsd,
    cacheCreationInputUsd,
    cacheReadInputUsd,
    reasoningOutputUsd,
    streamingOutputUsd,
    totalUsd:
      inputUsd +
      outputUsd +
      cacheCreationInputUsd +
      cacheReadInputUsd +
      reasoningOutputUsd +
      streamingOutputUsd,
    pricePerMillion: pricing,
  };
}

export function estimateCost(
  model: string,
  promptTokens: number,
  completionTokens: number,
): number {
  return estimateCostBreakdown({ model, promptTokens, completionTokens }).totalUsd;
}

function applyLongContextRates(pricing: LlmPricingEntry, inputTokens: number): LlmPricingEntry {
  if (!pricing.longContext || inputTokens <= pricing.longContext.aboveInputTokens) return pricing;
  const { aboveInputTokens: _threshold, ...rates } = pricing.longContext;
  return { ...pricing, ...rates };
}

function anthropicPricing(
  input: number,
  output: number,
  overrides: Pick<LlmPricingEntry, 'cacheReadInput' | 'longContext' | 'aliases'> = {},
): LlmPricingEntry {
  return {
    input,
    output,
    cacheCreationInput: input * CACHE_CREATION_MULTIPLIER,
    cacheReadInput: input * DEFAULT_CACHE_READ_MULTIPLIER,
    ...overrides,
  };
}

/** GPT-5.4 and later: above 272K input tokens, input costs 2x and output 1.5x. */
function openAiPricing(
  input: number,
  output: number,
  cacheReadInput: number,
  { cacheWrites = true }: { cacheWrites?: boolean } = {},
): LlmPricingEntry {
  const cacheCreationInput = cacheWrites ? input * CACHE_CREATION_MULTIPLIER : undefined;
  return {
    input,
    output,
    cacheReadInput,
    ...(cacheCreationInput ? { cacheCreationInput } : {}),
    longContext: {
      aboveInputTokens: 272_000,
      input: input * 2,
      output: output * 1.5,
      cacheReadInput: cacheReadInput * 2,
      ...(cacheCreationInput ? { cacheCreationInput: cacheCreationInput * 2 } : {}),
    },
  };
}

function cachedInputPricing(
  input: number,
  output: number,
  cacheReadInput: number,
  aliases?: string[],
): LlmPricingEntry {
  return {
    input,
    output,
    cacheReadInput,
    aliases,
  };
}

function defaultRegistryPath(): string | undefined {
  try {
    return resolve(process.cwd(), '.hawkeye', 'llm-costs.json');
  } catch {
    return undefined;
  }
}

function parseRegistryJson(raw: string, source: string): LlmCostRegistry {
  const parsed = JSON.parse(raw) as Partial<LlmCostRegistry>;
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !parsed.models ||
    typeof parsed.models !== 'object'
  ) {
    throw new Error(`Invalid LLM cost registry at ${source}: expected an object with a models map`);
  }
  return {
    ...parsed,
    source: parsed.source ?? source,
    models: parsed.models,
    aliases: parsed.aliases ?? {},
  };
}

function findEntryAlias(model: string, registry: LlmCostRegistry): string | undefined {
  const lower = model.toLowerCase();
  return Object.entries(registry.models).find(([, pricing]) =>
    pricing.aliases?.some((alias) => alias.toLowerCase() === lower),
  )?.[0];
}

function nonNegative(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function price(tokens: number, pricePerMillion: number): number {
  if (!Number.isFinite(tokens) || !Number.isFinite(pricePerMillion)) return 0;
  return (tokens * pricePerMillion) / 1_000_000;
}
