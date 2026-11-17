import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { MemoryStore } from '../src/store.js';
import { sign, verify, InvalidToken } from '../src/signing.js';

const API = 'test-api-key-0123456789abcdef';
const cfg = {
  livekitUrl: 'wss://example.livekit.cloud', livekitApiKey: 'APItest', livekitApiSecret: 'livekit-secret-0123456789abcdefghij',
  apiKeys: { careerfolio: API }, sessionSecret: 'session-secret-0123456789abcdef', corsOrigins: ['https://careerfolio.in'],
};
const setup = (t0 = 1_800_000_000_000) => {
  let clock = t0;
  const app = createApp(cfg, new MemoryStore(), () => clock);
  return { app, tick: (ms: number) => { clock += ms; }, now: () => clock };
};
const auth = (k = API) => ({ Authorization: `Bearer ${k}` });
const decode = (jwt: string) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString());

async function meetingWithTickets(app: ReturnType<typeof setup>['app'], body: Record<string, unknown> = {}) {
  const m = await request(app).post('/v1/meetings').set(auth()).send({ title: 'Technical round', ...body });
  const t = async (id: string, name: string, role: 'host' | 'guest') =>
    (await request(app).post(`/v1/meetings/${m.body.id}/tickets`).set(auth()).send({ participant: { id, name, role } })).body.ticket as string;
  return { m: m.body, host: await t('rec1', 'Recruiter', 'host'), guest: await t('cand1', 'Asha', 'guest') };
}

describe('signing', () => {
  it('round-trips and rejects tampering, expiry and the wrong kind', () => {
    const tok = sign({ kind: 'ticket', a: 1 }, 's', 60, 100);
    expect(verify(tok, 's', 'ticket', 120).a).toBe(1);
    expect(() => verify(tok, 'other', 'ticket', 120)).toThrow(InvalidToken);
    expect(() => verify(tok, 's', 'ticket', 200)).toThrow('expired');
    expect(() => verify(tok, 's', 'session', 120)).toThrow('Wrong token type');
    expect(() => verify(`${tok.slice(0, -2)}xx`, 's', 'ticket', 120)).toThrow(InvalidToken);
  });
});

describe('meetings API', () => {
  it('needs a valid API key to create meetings and tickets', async () => {
    const { app } = setup();
    expect((await request(app).post('/v1/meetings').send({ title: 'x' })).status).toBe(401);
    expect((await request(app).post('/v1/meetings').set(auth('wrong-key-0123456789abcdef00')).send({ title: 'x' })).status).toBe(401);
    const ok = await request(app).post('/v1/meetings').set(auth()).send({ title: 'x' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ title: 'x', waitingRoom: true });
  });

  it('hosts get a LiveKit pass with admin rights straight away', async () => {
    const { app } = setup();
    const { m, host } = await meetingWithTickets(app);
    const r = await request(app).post('/v1/join').send({ ticket: host });
    expect(r.body.status).toBe('ready');
    expect(r.body.serverUrl).toBe(cfg.livekitUrl);
    const claims = decode(r.body.token);
    expect(claims.sub).toBe('rec1');
    expect(claims.video).toMatchObject({ roomJoin: true, roomAdmin: true });
    expect(claims.video.room).toMatch(/^careerfolio-/);
    expect(r.body.meeting.id).toBe(m.id);
  });

  it('guests wait until a host admits them, then get a pass without admin rights', async () => {
    const { app } = setup();
    const { m, host, guest } = await meetingWithTickets(app);
    const g1 = await request(app).post('/v1/join').send({ ticket: guest });
    expect(g1.body.status).toBe('waiting');
    expect(g1.body.token).toBeUndefined();
    const hostSession = (await request(app).post('/v1/join').send({ ticket: host })).body.session;
    const lobby = await request(app).get(`/v1/meetings/${m.id}/lobby`).set('Authorization', `Bearer ${hostSession}`);
    expect(lobby.body.waiting.map((w: { name: string }) => w.name)).toEqual(['Asha']);
    expect((await request(app).get(`/v1/meetings/${m.id}/lobby`).set('Authorization', `Bearer ${g1.body.session}`)).body).toEqual({ me: { admitted: null } });
    // A guest cannot admit anyone.
    expect((await request(app).post(`/v1/meetings/${m.id}/admit`).set('Authorization', `Bearer ${g1.body.session}`).send({ participantId: 'cand1', allow: true })).status).toBe(403);
    await request(app).post(`/v1/meetings/${m.id}/admit`).set('Authorization', `Bearer ${hostSession}`).send({ participantId: 'cand1', allow: true }).expect(200);
    expect((await request(app).get(`/v1/meetings/${m.id}/lobby`).set('Authorization', `Bearer ${g1.body.session}`)).body).toEqual({ me: { admitted: true } });
    const g2 = await request(app).post('/v1/join').send({ ticket: guest });
    expect(g2.body.status).toBe('ready');
    expect(decode(g2.body.token).video.roomAdmin).toBe(false);
  });

  it('a declined guest cannot get in', async () => {
    const { app } = setup();
    const { m, host, guest } = await meetingWithTickets(app);
    await request(app).post('/v1/join').send({ ticket: guest });
    const hostSession = (await request(app).post('/v1/join').send({ ticket: host })).body.session;
    await request(app).post(`/v1/meetings/${m.id}/admit`).set('Authorization', `Bearer ${hostSession}`).send({ participantId: 'cand1', allow: false });
    expect((await request(app).post('/v1/join').send({ ticket: guest })).status).toBe(403);
  });

  it('without a waiting room guests join directly', async () => {
    const { app } = setup();
    const { guest } = await meetingWithTickets(app, { waitingRoom: false });
    expect((await request(app).post('/v1/join').send({ ticket: guest })).body.status).toBe('ready');
  });

  it('guests cannot join too early; nobody can join after the end', async () => {
    const { app, tick, now } = setup();
    const { guest, host, m } = await meetingWithTickets(app, { startsAt: now() + 2 * 3600_000, durationMinutes: 60 });
    expect((await request(app).post('/v1/join').send({ ticket: guest })).status).toBe(425);
    expect((await request(app).post('/v1/join').send({ ticket: host })).body.status).toBe('ready');
    await request(app).post(`/v1/meetings/${m.id}/end`).set(auth()).expect(200);
    expect((await request(app).post('/v1/join').send({ ticket: host })).status).toBe(410);
    tick(1);
  });

  it('a session only works for its own meeting, and meetings are scoped to the tenant', async () => {
    const { app } = setup();
    const a = await meetingWithTickets(app);
    const b = await meetingWithTickets(app);
    const s = (await request(app).post('/v1/join').send({ ticket: a.host })).body.session;
    expect((await request(app).get(`/v1/meetings/${b.m.id}/lobby`).set('Authorization', `Bearer ${s}`)).status).toBe(403);
    expect((await request(app).post('/v1/join').send({ ticket: 'nonsense' })).status).toBe(401);
  });

  it('answers CORS preflight only for allowed origins', async () => {
    const { app } = setup();
    const ok = await request(app).options('/v1/join').set('Origin', 'https://careerfolio.in');
    expect(ok.status).toBe(204);
    expect(ok.headers['access-control-allow-origin']).toBe('https://careerfolio.in');
    const no = await request(app).options('/v1/join').set('Origin', 'https://evil.example');
    expect(no.headers['access-control-allow-origin']).toBeUndefined();
  });
});
