import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.fn();

class MockWebSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readyState = MockWebSocket.OPEN;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor(public readonly url: string) {
    MockWebSocket.instances.push(this);
  }

  close(): void {
    this.readyState = MockWebSocket.CLOSED;
  }
}

function createJsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response;
}

async function loadApiModule() {
  vi.resetModules();
  MockWebSocket.instances = [];

  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('window', {
    location: {
      protocol: 'http:',
      host: 'localhost:4242',
    },
  });
  vi.stubGlobal('WebSocket', MockWebSocket);

  return import('./api.ts');
}

beforeEach(() => {
  fetchMock.mockReset();
  MockWebSocket.instances = [];
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('dashboard api', () => {
  it('requests sessions with the requested limit', async () => {
    const sessions = [{ id: 'session-1', objective: 'Test dashboard' }];
    fetchMock.mockResolvedValue(createJsonResponse(sessions));

    const { api } = await loadApiModule();

    await expect(api.listSessions(10)).resolves.toEqual(sessions);
    expect(fetchMock).toHaveBeenCalledWith('/api/sessions?limit=10', {
      cache: 'no-store',
      headers: {},
    });
  });

  it('posts to delete a session', async () => {
    fetchMock.mockResolvedValue(createJsonResponse({ ok: true }));

    const { api } = await loadApiModule();

    await expect(api.deleteSession('session-42')).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith('/api/sessions/session-42/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
  });

  it('requests session comparison data with the selected ids', async () => {
    const comparison = [{ session: { id: 'a' } }];
    fetchMock.mockResolvedValue(createJsonResponse(comparison));

    const { api } = await loadApiModule();

    await expect(api.compareSessions(['a', 'b'])).resolves.toEqual(comparison);
    expect(fetchMock).toHaveBeenCalledWith('/api/compare?ids=a,b', {
      cache: 'no-store',
      headers: {},
    });
  });

  it('names the chosen project in each request, whatever its letters', async () => {
    const api = await loadApiModule();
    const kept = new Map([['hawkeye-project', '/work/été']]);
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => kept.get(key) ?? null,
      removeItem: (key: string) => kept.delete(key),
    });
    fetchMock.mockResolvedValue(createJsonResponse([]));
    await api.api.listSessions(10);
    expect(fetchMock.mock.calls[0]![1].headers).toEqual({
      'X-Hawkeye-Project': encodeURIComponent('/work/été'),
    });
  });

  it('throws a readable error when a request fails', async () => {
    fetchMock.mockResolvedValue(createJsonResponse({ error: 'unavailable' }, 503));

    const { api } = await loadApiModule();

    await expect(api.getStats()).rejects.toMatchObject({ status: 503, message: 'unavailable' });
  });

  it('uses the native channel without a network fallback when authentication is cancelled', async () => {
    const { postJson, fetchJson } = await loadApiModule();
    const postMessage = vi
      .fn()
      .mockResolvedValueOnce({ status: 200, type: 'application/json', data: btoa('{"ok":true}') })
      .mockRejectedValueOnce(new Error('Cancelled'));
    vi.stubGlobal('window', {
      location: { protocol: 'hawkeye:' },
      webkit: { messageHandlers: { hawkeye: { postMessage } } },
    });
    await expect(fetchJson('/api/me')).resolves.toEqual({ ok: true });
    await expect(postJson('/api/resume', {})).rejects.toThrow('Cancelled');
    expect(postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ method: 'POST', path: '/api/resume', body: '{}' }),
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('builds the websocket URL from the current browser location', async () => {
    const listener = vi.fn();

    const { hawkeyeWs } = await loadApiModule();
    const unsubscribe = hawkeyeWs.subscribe(listener);

    expect(MockWebSocket.instances).toHaveLength(1);
    expect(MockWebSocket.instances[0]?.url).toBe('ws://localhost:4242/ws');

    MockWebSocket.instances[0]?.onmessage?.({
      data: JSON.stringify({ type: 'guard' }),
    } as MessageEvent);

    expect(listener).toHaveBeenCalledWith({ type: 'guard' });

    unsubscribe();
    hawkeyeWs.disconnect();
  });

  it('leaves out empty filters and escapes the others', async () => {
    fetchMock.mockResolvedValue(createJsonResponse([]));

    const { api } = await loadApiModule();
    await api.activity({ decision: 'ask,deny', session: 'a&b', kind: undefined });

    expect(fetchMock).toHaveBeenCalledWith('/api/activity?decision=ask%2Cdeny&session=a%26b', {
      cache: 'no-store',
      headers: {},
    });
  });
});
