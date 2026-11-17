import type { JoinResult, LobbyState, MeetingConnector } from '../types';

export interface HttpConnectorOptions {
  /** Base URL of the Beanstack Meet service, e.g. https://meet-api.example.com */
  baseUrl: string;
  /** A join ticket from your backend (POST /v1/meetings/:id/tickets), or a function that fetches one. */
  ticket: string | (() => Promise<string>);
  /** How often to check the waiting room, in ms (default 2000). */
  pollMs?: number;
  /** For tests or custom fetch implementations. */
  fetch?: typeof fetch;
}

/** Connector for the Beanstack Meet service. Your backend issues the ticket; this does everything else. */
export function createHttpConnector(opts: HttpConnectorOptions): MeetingConnector {
  const base = opts.baseUrl.replace(/\/$/, '');
  const f = opts.fetch ?? fetch;
  let session = '';
  let meetingId = '';

  const req = async (path: string, init: RequestInit = {}) => {
    const res = await f(`${base}${path}`, { ...init, headers: { 'Content-Type': 'application/json', ...(session ? { Authorization: `Bearer ${session}` } : {}), ...(init.headers || {}) } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `Meeting service error ${res.status}`);
    return body;
  };

  return {
    async join(): Promise<JoinResult> {
      const ticket = typeof opts.ticket === 'function' ? await opts.ticket() : opts.ticket;
      const r = await req('/v1/join', { method: 'POST', body: JSON.stringify({ ticket }) });
      session = r.session;
      meetingId = r.meeting.id;
      const common = { role: r.participant.role, name: r.participant.name, title: r.meeting.title, startsAt: r.meeting.startsAt };
      return r.status === 'ready' ? { status: 'ready', serverUrl: r.serverUrl, token: r.token, ...common } : { status: 'waiting', ...common };
    },
    subscribeLobby(onChange) {
      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const tick = async () => {
        if (stopped || !meetingId) return;
        try {
          const r = await req(`/v1/meetings/${encodeURIComponent(meetingId)}/lobby`);
          const state: LobbyState = r.waiting ? { waiting: r.waiting.map((w: { id: string; name: string }) => ({ id: w.id, name: w.name })) } : { admitted: r.me?.admitted ?? null };
          if (!stopped) onChange(state);
        } catch { /* temporary network errors: try again on the next tick */ }
        if (!stopped) timer = setTimeout(tick, opts.pollMs ?? 2000);
      };
      tick();
      return () => { stopped = true; if (timer) clearTimeout(timer); };
    },
    async admit(participantId, allow) {
      await req(`/v1/meetings/${encodeURIComponent(meetingId)}/admit`, { method: 'POST', body: JSON.stringify({ participantId, allow }) });
    },
  };
}
