import { describe, expect, it, vi } from 'vitest';
import { createHttpConnector } from '../src/connectors/http';

const json = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
const joinBody = (status: 'ready' | 'waiting', role = 'guest') => ({
  status, session: 'sess-1', meeting: { id: 'm1', title: 'Technical round', startsAt: null },
  participant: { id: 'cand1', name: 'Asha', role }, ...(status === 'ready' ? { serverUrl: 'wss://x', token: 'lk-token' } : {}),
});

describe('createHttpConnector', () => {
  it('joins with the ticket and returns a LiveKit pass', async () => {
    const f = vi.fn(() => json(200, joinBody('ready', 'host')));
    const c = createHttpConnector({ baseUrl: 'https://meet.test/', ticket: 'T1', fetch: f as unknown as typeof fetch });
    const r = await c.join();
    expect(r).toEqual({ status: 'ready', serverUrl: 'wss://x', token: 'lk-token', role: 'host', name: 'Asha', title: 'Technical round', startsAt: null });
    expect(f).toHaveBeenCalledWith('https://meet.test/v1/join', expect.objectContaining({ method: 'POST', body: JSON.stringify({ ticket: 'T1' }) }));
  });

  it('fetches a fresh ticket from a function', async () => {
    const f = vi.fn(() => json(200, joinBody('waiting')));
    const getTicket = vi.fn(async () => 'T2');
    const c = createHttpConnector({ baseUrl: 'https://meet.test', ticket: getTicket, fetch: f as unknown as typeof fetch });
    expect((await c.join()).status).toBe('waiting');
    expect(getTicket).toHaveBeenCalledOnce();
  });

  it('follows the waiting room with the session and stops when unsubscribed', async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    const f = vi.fn((url: string, init: RequestInit) => {
      calls.push(`${init.method || 'GET'} ${url} ${(init.headers as Record<string, string>).Authorization || ''}`);
      return url.endsWith('/join') ? json(200, joinBody('waiting')) : json(200, { me: { admitted: true } });
    });
    const c = createHttpConnector({ baseUrl: 'https://meet.test', ticket: 'T', pollMs: 1000, fetch: f as unknown as typeof fetch });
    await c.join();
    const seen: unknown[] = [];
    const stop = c.subscribeLobby!((s) => seen.push(s));
    await vi.advanceTimersByTimeAsync(10);
    expect(seen).toEqual([{ admitted: true }]);
    expect(calls[1]).toBe('GET https://meet.test/v1/meetings/m1/lobby Bearer sess-1');
    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(seen).toHaveLength(1);
    vi.useRealTimers();
  });

  it('admits with the host session and surfaces service errors', async () => {
    const f = vi.fn((url: string) => (url.endsWith('/join') ? json(200, joinBody('ready', 'host')) : json(403, { error: 'Only hosts can admit people.' })));
    const c = createHttpConnector({ baseUrl: 'https://meet.test', ticket: 'T', fetch: f as unknown as typeof fetch });
    await c.join();
    await expect(c.admit!('cand1', true)).rejects.toThrow('Only hosts can admit people.');
    expect(f).toHaveBeenLastCalledWith('https://meet.test/v1/meetings/m1/admit', expect.objectContaining({ body: JSON.stringify({ participantId: 'cand1', allow: true }) }));
  });
});
