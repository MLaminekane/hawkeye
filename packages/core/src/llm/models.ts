/**
 * Single source of truth for the model names Hawkeye offers and defaults to.
 *
 * Keep this file free of Node.js imports: the dashboard bundles it for the browser
 * through the `@mklamine/hawkeye-core/models` entry point.
 * Prices live next door in cost-registry.ts.
 */

/** Models offered in menus. The first entry is the default pick for the provider. */
export const PROVIDER_MODELS: Record<string, string[]> = {
  ollama: [], // Populated dynamically from the local Ollama server
  lmstudio: [], // Populated dynamically from the local LM Studio server
  anthropic: ['claude-sonnet-5-6', 'claude-opus-5-6', 'claude-haiku-5-5', 'claude-fable-5-2'],
  openai: ['gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna', 'gpt-6.3-astra'],
  deepseek: ['deepseek-flash', 'deepseek-v4-pro'],
  mistral: ['mistral-small-latest', 'mistral-large-4-0', 'mistral-5-flash'],
  google: ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-4-neon', 'gemini-4-carbon'],
};

/** Assumed when Claude Code does not report which model it runs. */
export const DEFAULT_CLAUDE_MODEL = 'claude-sonnet-5-6';

/** Low-cost models for drift scoring, which runs every few events. */
export const DEFAULT_DRIFT_MODELS: Record<string, string> = {
  ollama: 'llama3.2',
  anthropic: 'claude-haiku-5-5',
  openai: 'gpt-6-luna',
  deepseek: 'deepseek-flash',
  mistral: 'mistral-small-latest',
  google: 'gemini-3.5-flash-lite',
};

/** Model names providers have shut down, mapped to the closest current one. */
export const RETIRED_MODELS: Record<string, string> = {
  'claude-sonnet-4-5': 'claude-sonnet-5-6',
  'claude-opus-4-20250514': 'claude-opus-5-6',
  'claude-sonnet-4-20250514': 'claude-sonnet-5-6',
  'gpt-4.1-nano': 'gpt-6-luna',
  'gpt-5': 'gpt-6.2-sol',
  'gpt-5-mini': 'gpt-6.1-terra',
  o1: 'gpt-6.2-sol',
  o3: 'gpt-6.2-sol',
  'o3-mini': 'gpt-6.2-sol',
  'o4-mini': 'gpt-6.1-terra',
  'deepseek-chat': 'deepseek-flash',
  'deepseek-reasoner': 'deepseek-flash',
  'devstral-latest': 'mistral-small-latest',
  'gemini-2.0-flash': 'gemini-3.8-flash',
  'gemini-2.5-pro': 'gemini-3.8-flash',
  'gemini-2.5-flash': 'gemini-3.5-flash-lite',
};

/** Suggest a replacement when a model name is known to be retired. */
export function getRetiredModelReplacement(model: string): string | undefined {
  return Object.hasOwn(RETIRED_MODELS, model) ? RETIRED_MODELS[model] : undefined;
}
