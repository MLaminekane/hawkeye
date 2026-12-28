import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLlmProvider } from './providers.js';

function mockFetch(body: unknown, status = 200) {
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json(body, { status }),
  );
  vi.stubGlobal('fetch', fetchMock);
  return {
    body: () => JSON.parse(String(fetchMock.mock.calls[0][1].body)),
    headers: () => fetchMock.mock.calls[0][1].headers as Record<string, string>,
    url: () => fetchMock.mock.calls[0][0],
  };
}

const chat = (content: string | null, finish_reason = 'stop') => ({
  choices: [{ message: { content }, finish_reason }],
});

describe('LLM providers', () => {
  beforeEach(() => {
    for (const name of ['ANTHROPIC', 'OPENAI', 'DEEPSEEK', 'MISTRAL', 'GOOGLE']) {
      vi.stubEnv(`${name}_API_KEY`, 'test-key');
    }
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('skips Claude thinking blocks and leaves room for thinking', async () => {
    const request = mockFetch({
      content: [
        { type: 'thinking', thinking: '' },
        { type: 'text', text: 'ok' },
      ],
    });
    const llm = createLlmProvider('anthropic', 'claude-haiku-5-5');
    expect(await llm.complete('hi', { maxTokens: 300 })).toBe('ok');
    expect(request.body().max_tokens).toBeGreaterThan(300);
    expect(request.body().output_config).toEqual({ effort: 'low' });
  });

  it('does not send effort to Claude models that reject it', async () => {
    const request = mockFetch({ content: [{ type: 'text', text: 'ok' }] });
    await createLlmProvider('anthropic', 'claude-haiku-4-5').complete('hi');
    expect(request.body().output_config).toBeUndefined();
    expect(request.body().max_tokens).toBe(300);
  });

  it('reports why a response has no text', async () => {
    mockFetch({ content: [], stop_reason: 'refusal' });
    await expect(createLlmProvider('anthropic', 'claude-haiku-5-5').complete('hi')).rejects.toThrow(
      'refusal',
    );
  });

  it('uses reasoning parameters for current OpenAI models only', async () => {
    let request = mockFetch(chat('ok'));
    await createLlmProvider('openai', 'gpt-6-luna').complete('hi');
    expect(request.body()).toMatchObject({ reasoning_effort: 'low' });
    expect(request.body().max_completion_tokens).toBeGreaterThan(300);
    expect(request.body()).not.toHaveProperty('max_tokens');
    expect(request.body()).not.toHaveProperty('temperature');

    request = mockFetch(chat('ok'));
    await createLlmProvider('openai', 'gpt-4o').complete('hi');
    expect(request.body()).toMatchObject({ max_tokens: 300, temperature: 0.1 });
  });

  it('turns off DeepSeek thinking', async () => {
    const request = mockFetch(chat('ok'));
    await createLlmProvider('deepseek', 'deepseek-flash').complete('hi');
    expect(request.body().thinking).toEqual({ type: 'disabled' });
  });

  it('keeps the Google key out of the URL and ignores thoughts', async () => {
    const request = mockFetch({
      candidates: [{ content: { parts: [{ text: 'hmm', thought: true }, { text: 'ok' }] } }],
    });
    const llm = createLlmProvider('google', 'gemini-3.5-flash-lite');
    expect(await llm.complete('hi')).toBe('ok');
    expect(request.url()).not.toContain('test-key');
    expect(request.headers()['x-goog-api-key']).toBe('test-key');
  });

  it('names the replacement when a retired model fails', async () => {
    mockFetch({}, 404);
    await expect(createLlmProvider('deepseek', 'deepseek-chat').complete('hi')).rejects.toThrow(
      'use "deepseek-flash"',
    );
  });
});
