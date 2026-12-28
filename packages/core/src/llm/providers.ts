/**
 * Shared LLM provider factories.
 * Used by DriftDetect engine and post-mortem analysis.
 */

import { getRetiredModelReplacement } from './models.js';

export interface LlmProvider {
  complete(prompt: string, opts?: { maxTokens?: number }): Promise<string>;
}

const DEFAULT_MAX_TOKENS = 300;

/**
 * Reasoning models count their thinking against the output cap, so a cap sized for
 * the visible answer alone can be used up before any text is written.
 */
const THINKING_HEADROOM_TOKENS = 4096;

/** Claude models released before the `effort` parameter and default-on thinking. */
const LEGACY_CLAUDE = /^claude-(?:3|(?:opus|sonnet|haiku)-4(?:-[0-5])?(?:-\d{8})?$)/;
const OPENAI_REASONING = /^(?:gpt-(?:[5-9]|\d{2,})|o\d)/;
const GEMINI_THINKING_LEVEL = /^gemini-(?:[3-9]|helium)/;

async function assertOk(response: Response, provider: string, model: string): Promise<void> {
  if (response.ok) return;
  const replacement = getRetiredModelReplacement(model);
  const hint = replacement ? ` (model "${model}" is retired, use "${replacement}")` : '';
  throw new Error(`${provider} error: ${response.status}${hint}`);
}

function requireText(text: string | null | undefined, provider: string, reason?: string): string {
  if (text) return text;
  throw new Error(`${provider} returned no text${reason ? ` (${reason})` : ''}`);
}

interface ChatCompletion {
  choices?: Array<{ message?: { content?: string | null }; finish_reason?: string }>;
}

function chatCompletionText(data: unknown, provider: string): string {
  const choice = (data as ChatCompletion).choices?.[0];
  return requireText(choice?.message?.content, provider, choice?.finish_reason);
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
}

function normalizeLmStudioBaseUrl(baseUrl: string): string {
  const normalized = normalizeBaseUrl(baseUrl);
  return normalized.endsWith('/v1') ? normalized : `${normalized}/v1`;
}

/**
 * The address of a local model comes from the settings of a project, which may come from someone
 * else. The content of a session must not leave the network because a repository was cloned.
 */
export function assertLocalModel(url: string): void {
  if (process.env.HAWKEYE_REMOTE_MODEL === '1') return;
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const local =
    !/[.:]/.test(host) ||
    /\.(local|internal|lan|home\.arpa)$/.test(host) ||
    /^(127|10)\.\d+\.\d+\.\d+$/.test(host) ||
    /^192\.168\.\d+\.\d+$/.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(host) ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/.test(host) ||
    /^(::1|f[cd][0-9a-f]{2}:.*)$/.test(host);
  if (!local)
    throw new Error(
      `${host} is not on your network. If you chose this model server, set HAWKEYE_REMOTE_MODEL=1`,
    );
}

export function createOllamaProvider(model: string, ollamaUrl?: string): LlmProvider {
  const baseUrl = ollamaUrl || 'http://localhost:11434';
  assertLocalModel(baseUrl);
  return {
    async complete(prompt, opts) {
      const response = await fetch(`${baseUrl}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          prompt,
          stream: false,
          options: { temperature: 0.1, num_predict: opts?.maxTokens ?? DEFAULT_MAX_TOKENS },
        }),
      });
      if (!response.ok) {
        throw new Error(`Ollama error: ${response.status} ${response.statusText}`);
      }
      const data = (await response.json()) as { response: string };
      return data.response;
    },
  };
}

export function createAnthropicProvider(model: string): LlmProvider {
  return {
    async complete(prompt, opts) {
      const apiKey = process.env.ANTHROPIC_API_KEY;
      if (!apiKey) throw new Error('ANTHROPIC_API_KEY not set');
      const maxTokens = opts?.maxTokens ?? DEFAULT_MAX_TOKENS;
      const legacy = LEGACY_CLAUDE.test(model);

      const response = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model,
          max_tokens: legacy ? maxTokens : maxTokens + THINKING_HEADROOM_TOKENS,
          ...(legacy ? {} : { output_config: { effort: 'low' } }),
          messages: [{ role: 'user', content: prompt }],
        }),
      });
      await assertOk(response, 'Anthropic', model);
      const data = (await response.json()) as {
        content?: Array<{ type: string; text?: string }>;
        stop_reason?: string;
      };
      // The first block can be `thinking`, so select text blocks by type.
      const text = data.content
        ?.filter((block) => block.type === 'text')
        .map((block) => block.text ?? '')
        .join('');
      return requireText(text, 'Anthropic', data.stop_reason);
    },
  };
}

export function createOpenAIProvider(
  model: string,
  baseUrl = 'https://api.openai.com/v1',
): LlmProvider {
  const normalizedBaseUrl = normalizeBaseUrl(baseUrl);
  return {
    async complete(prompt, opts) {
      const apiKey = process.env.OPENAI_API_KEY;
      if (!apiKey) throw new Error('OPENAI_API_KEY not set');
      const maxTokens = opts?.maxTokens ?? DEFAULT_MAX_TOKENS;

      const response = await fetch(`${normalizedBaseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: prompt }],
          ...(OPENAI_REASONING.test(model)
            ? {
                max_completion_tokens: maxTokens + THINKING_HEADROOM_TOKENS,
                reasoning_effort: 'low',
              }
            : { max_tokens: maxTokens, temperature: 0.1 }),
        }),
      });
      await assertOk(response, 'OpenAI', model);
      return chatCompletionText(await response.json(), 'OpenAI');
    },
  };
}

export function createLmStudioProvider(
  model: string,
  lmstudioUrl = 'http://localhost:1234/v1',
): LlmProvider {
  const baseUrl = normalizeLmStudioBaseUrl(lmstudioUrl);
  assertLocalModel(baseUrl);
  return {
    async complete(prompt, opts) {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (process.env.LMSTUDIO_API_KEY) {
        headers.Authorization = `Bearer ${process.env.LMSTUDIO_API_KEY}`;
      }

      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: prompt }],
          max_tokens: opts?.maxTokens ?? DEFAULT_MAX_TOKENS,
          temperature: 0.1,
        }),
      });
      await assertOk(response, 'LM Studio', model);
      return chatCompletionText(await response.json(), 'LM Studio');
    },
  };
}

export function createDeepSeekProvider(model: string): LlmProvider {
  return {
    async complete(prompt, opts) {
      const apiKey = process.env.DEEPSEEK_API_KEY;
      if (!apiKey) throw new Error('DEEPSEEK_API_KEY not set');

      const response = await fetch('https://api.deepseek.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: prompt }],
          max_tokens: opts?.maxTokens ?? DEFAULT_MAX_TOKENS,
          temperature: 0.1,
          // Thinking is on by default and would eat the short output cap.
          thinking: { type: 'disabled' },
        }),
      });
      await assertOk(response, 'DeepSeek', model);
      return chatCompletionText(await response.json(), 'DeepSeek');
    },
  };
}

export function createMistralProvider(model: string): LlmProvider {
  return {
    async complete(prompt, opts) {
      const apiKey = process.env.MISTRAL_API_KEY;
      if (!apiKey) throw new Error('MISTRAL_API_KEY not set');

      const response = await fetch('https://api.mistral.ai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: prompt }],
          max_tokens: opts?.maxTokens ?? DEFAULT_MAX_TOKENS,
          temperature: 0.1,
        }),
      });
      await assertOk(response, 'Mistral', model);
      return chatCompletionText(await response.json(), 'Mistral');
    },
  };
}

export function createGoogleProvider(model: string): LlmProvider {
  return {
    async complete(prompt, opts) {
      const apiKey = process.env.GOOGLE_API_KEY;
      if (!apiKey) throw new Error('GOOGLE_API_KEY not set');
      const maxTokens = opts?.maxTokens ?? DEFAULT_MAX_TOKENS;

      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: GEMINI_THINKING_LEVEL.test(model)
              ? {
                  maxOutputTokens: maxTokens + THINKING_HEADROOM_TOKENS,
                  thinkingConfig: { thinkingLevel: 'low' },
                }
              : { maxOutputTokens: maxTokens, temperature: 0.1 },
          }),
        },
      );
      await assertOk(response, 'Google', model);
      const data = (await response.json()) as {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string; thought?: boolean }> };
          finishReason?: string;
        }>;
      };
      const candidate = data.candidates?.[0];
      const text = candidate?.content?.parts
        ?.filter((part) => !part.thought)
        .map((part) => part.text ?? '')
        .join('');
      return requireText(text, 'Google', candidate?.finishReason);
    },
  };
}

export function createLlmProvider(
  provider: string,
  model: string,
  endpointUrl?: string,
): LlmProvider {
  switch (provider) {
    case 'ollama':
      return createOllamaProvider(model, endpointUrl);
    case 'anthropic':
      return createAnthropicProvider(model);
    case 'openai':
      return createOpenAIProvider(model, endpointUrl || 'https://api.openai.com/v1');
    case 'lmstudio':
      return createLmStudioProvider(model, endpointUrl);
    case 'deepseek':
      return createDeepSeekProvider(model);
    case 'mistral':
      return createMistralProvider(model);
    case 'google':
      return createGoogleProvider(model);
    default:
      throw new Error(`Unknown LLM provider: ${provider}`);
  }
}
