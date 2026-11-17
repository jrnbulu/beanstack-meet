import express, { type NextFunction, type Request, type Response } from 'express';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AccessToken } from 'livekit-server-sdk';
import { InvalidToken, sign, verify } from './signing.js';
import type { Meeting, Store } from './store.js';

export interface Config {
  livekitUrl: string; // wss://<project>.livekit.cloud
  livekitApiKey: string;
  livekitApiSecret: string;
  /** Product API keys, name -> key. A key's name becomes the meeting's tenant. */
  apiKeys: Record<string, string>;
  sessionSecret: string; // signs join tickets and sessions
  corsOrigins: string[]; // browser origins allowed to call /v1/join and lobby endpoints ('*' allowed)
}

type Role = 'host' | 'guest';
interface Ticket { kind: 'ticket'; meetingId: string; pid: string; name: string; role: Role; [k: string]: unknown }
interface Session { kind: 'session'; meetingId: string; pid: string; name: string; role: Role; [k: string]: unknown }

const id = () => randomBytes(9).toString('base64url');

class HttpError extends Error { constructor(public status: number, message: string) { super(message); } }

/**
 * REST API (JSON):
 *  Product backend (header `Authorization: Bearer <api key>`):
 *   POST /v1/meetings                    create a meeting
 *   GET  /v1/meetings/:id                read it
 *   POST /v1/meetings/:id/tickets        a join ticket for one participant (host or guest)
 *   POST /v1/meetings/:id/end            end it (passes stop working at expiry)
 *  Browser (the call kit):
 *   POST /v1/join                        { ticket } -> ready (LiveKit pass) or waiting, plus a session
 *   GET  /v1/meetings/:id/lobby          (Bearer session) hosts: who is waiting; guests: their own decision
 *   POST /v1/meetings/:id/admit          (Bearer session, host) { participantId, allow }
 */
export function createApp(cfg: Config, store: Store, now: () => number = () => Date.now()) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '32kb' }));

  // CORS for browser endpoints.
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && (cfg.corsOrigins.includes('*') || cfg.corsOrigins.includes(origin))) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    }
    if (req.method === 'OPTIONS') { res.status(204).end(); return; }
    next();
  });

  const bearer = (req: Request) => (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  const tenantOf = (req: Request): string => {
    const key = bearer(req);
    for (const [name, k] of Object.entries(cfg.apiKeys)) {
      const a = Buffer.from(k); const b = Buffer.from(key);
      if (a.length === b.length && timingSafeEqual(a, b)) return name;
    }
    throw new HttpError(401, 'Invalid API key.');
  };
  const session = (req: Request, meetingId: string): Session => {
    let s: Session;
    try { s = verify<Session>(bearer(req), cfg.sessionSecret, 'session', Math.floor(now() / 1000)); } catch (e) {
      throw new HttpError(401, e instanceof InvalidToken ? e.message : 'Invalid session.');
    }
    if (s.meetingId !== meetingId) throw new HttpError(403, 'This session is for another meeting.');
    return s;
  };
  const meetingOr404 = async (mid: string, tenant?: string): Promise<Meeting> => {
    const m = await store.getMeeting(mid);
    if (!m || (tenant && m.tenant !== tenant)) throw new HttpError(404, 'Meeting not found.');
    return m;
  };
  const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => {
    fn(req, res).then((body) => { if (!res.headersSent) res.json(body); }).catch(next);
  };
  const pub = (m: Meeting) => ({ id: m.id, title: m.title, waitingRoom: m.waitingRoom, startsAt: m.startsAt, endsAt: m.endsAt, earlyJoinMinutes: m.earlyJoinMinutes, metadata: m.metadata, endedAt: m.endedAt ?? null });

  app.get('/healthz', (_req, res) => { res.json({ ok: true }); });

  const createSchema = z.object({
    title: z.string().trim().min(1).max(200),
    waitingRoom: z.boolean().default(true),
    startsAt: z.number().int().positive().nullish(),
    durationMinutes: z.number().int().min(5).max(24 * 60).default(120),
    earlyJoinMinutes: z.number().int().min(0).max(24 * 60).default(30),
    metadata: z.record(z.string().max(64), z.string().max(500)).default({}),
  });
  app.post('/v1/meetings', wrap(async (req) => {
    const tenant = tenantOf(req);
    const p = createSchema.safeParse(req.body);
    if (!p.success) throw new HttpError(400, p.error.issues[0]?.message || 'Invalid meeting.');
    const t = now();
    const start = p.data.startsAt ?? null;
    const m: Meeting = {
      id: id(), tenant, title: p.data.title, roomName: `${tenant}-${id()}`, waitingRoom: p.data.waitingRoom,
      startsAt: start, endsAt: (start ?? t) + p.data.durationMinutes * 60_000 + 60 * 60_000,
      earlyJoinMinutes: p.data.earlyJoinMinutes, metadata: p.data.metadata, createdAt: t,
    };
    await store.saveMeeting(m);
    return pub(m);
  }));

  app.get('/v1/meetings/:id', wrap(async (req) => pub(await meetingOr404(String(req.params.id), tenantOf(req)))));

  const ticketSchema = z.object({
    participant: z.object({ id: z.string().min(1).max(128), name: z.string().trim().min(1).max(80), role: z.enum(['host', 'guest']) }),
    ttlSeconds: z.number().int().min(30).max(24 * 3600).default(15 * 60),
  });
  app.post('/v1/meetings/:id/tickets', wrap(async (req) => {
    const m = await meetingOr404(String(req.params.id), tenantOf(req));
    const p = ticketSchema.safeParse(req.body);
    if (!p.success) throw new HttpError(400, p.error.issues[0]?.message || 'Invalid participant.');
    const { participant, ttlSeconds } = p.data;
    const ticket = sign({ kind: 'ticket', meetingId: m.id, pid: participant.id, name: participant.name, role: participant.role }, cfg.sessionSecret, ttlSeconds, Math.floor(now() / 1000));
    return { ticket, expiresIn: ttlSeconds };
  }));

  app.post('/v1/meetings/:id/end', wrap(async (req) => {
    const m = await meetingOr404(String(req.params.id), tenantOf(req));
    m.endedAt = now();
    m.endsAt = Math.min(m.endsAt, now());
    await store.saveMeeting(m);
    return pub(m);
  }));

  app.post('/v1/join', wrap(async (req) => {
    let t: Ticket;
    try { t = verify<Ticket>(String(req.body?.ticket || ''), cfg.sessionSecret, 'ticket', Math.floor(now() / 1000)); } catch (e) {
      throw new HttpError(401, e instanceof InvalidToken ? `Join link: ${e.message}` : 'Invalid join link.');
    }
    const m = await meetingOr404(t.meetingId);
    const t0 = now();
    if (m.endedAt || t0 > m.endsAt) throw new HttpError(410, 'This meeting has ended.');
    if (t.role === 'guest' && m.startsAt && t0 < m.startsAt - m.earlyJoinMinutes * 60_000) {
      throw new HttpError(425, `The meeting opens ${m.earlyJoinMinutes} minutes before it starts.`);
    }
    const sess = sign({ kind: 'session', meetingId: m.id, pid: t.pid, name: t.name, role: t.role }, cfg.sessionSecret,
      Math.max(60, Math.floor((m.endsAt - t0) / 1000)), Math.floor(t0 / 1000));
    const base = { meeting: pub(m), participant: { id: t.pid, name: t.name, role: t.role }, session: sess };
    if (t.role === 'guest' && m.waitingRoom) {
      const lobby = await store.getLobby(m.id);
      const decision = lobby.decisions[t.pid];
      if (decision === false) throw new HttpError(403, 'The host did not admit you to this meeting.');
      if (decision !== true) {
        await store.addWaiting(m.id, { id: t.pid, name: t.name, at: t0 });
        return { ...base, status: 'waiting' as const };
      }
    }
    const at = new AccessToken(cfg.livekitApiKey, cfg.livekitApiSecret, { identity: t.pid, name: t.name, ttl: Math.max(60, Math.floor((m.endsAt - t0) / 1000)) });
    at.addGrant({ room: m.roomName, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: true, roomAdmin: t.role === 'host' });
    return { ...base, status: 'ready' as const, serverUrl: cfg.livekitUrl, token: await at.toJwt() };
  }));

  app.get('/v1/meetings/:id/lobby', wrap(async (req) => {
    const mid = String(req.params.id);
    const s = session(req, mid);
    const lobby = await store.getLobby(mid);
    if (s.role === 'host') return { waiting: Object.values(lobby.waiting).sort((a, b) => a.at - b.at) };
    const d = lobby.decisions[s.pid];
    return { me: { admitted: d === undefined ? null : d } };
  }));

  app.post('/v1/meetings/:id/admit', wrap(async (req) => {
    const mid = String(req.params.id);
    const s = session(req, mid);
    if (s.role !== 'host') throw new HttpError(403, 'Only hosts can admit people.');
    const p = z.object({ participantId: z.string().min(1).max(128), allow: z.boolean() }).safeParse(req.body);
    if (!p.success) throw new HttpError(400, 'Choose who to admit.');
    await store.decide(mid, p.data.participantId, p.data.allow);
    return { ok: true };
  }));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => { // eslint-disable-line @typescript-eslint/no-unused-vars
    if (err instanceof HttpError) { res.status(err.status).json({ error: err.message }); return; }
    if ((err as { type?: string })?.type === 'entity.parse.failed') { res.status(400).json({ error: 'Invalid JSON.' }); return; }
    console.error(err);
    res.status(500).json({ error: 'Something went wrong.' });
  });
  return app;
}
