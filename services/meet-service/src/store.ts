import type { Redis } from 'ioredis';

export interface Meeting {
  id: string;
  tenant: string; // which product (API key name) owns it
  title: string;
  roomName: string;
  waitingRoom: boolean;
  startsAt: number | null; // ms; guests may join from (startsAt - earlyJoinMinutes)
  endsAt: number; // ms; passes expire here
  earlyJoinMinutes: number;
  metadata: Record<string, string>;
  createdAt: number;
  endedAt?: number;
}

export interface LobbyEntry { id: string; name: string; at: number }
export interface Lobby { waiting: Record<string, LobbyEntry>; decisions: Record<string, boolean> }

/** Storage for meetings and waiting rooms. MemoryStore for development and tests; RedisStore to run several instances. */
export interface Store {
  saveMeeting(m: Meeting): Promise<void>;
  getMeeting(id: string): Promise<Meeting | null>;
  getLobby(id: string): Promise<Lobby>;
  addWaiting(id: string, e: LobbyEntry): Promise<void>;
  decide(id: string, participantId: string, allow: boolean): Promise<void>;
}

export class MemoryStore implements Store {
  private meetings = new Map<string, Meeting>();
  private lobbies = new Map<string, Lobby>();
  async saveMeeting(m: Meeting) { this.meetings.set(m.id, { ...m }); }
  async getMeeting(id: string) { const m = this.meetings.get(id); return m ? { ...m } : null; }
  private lobby(id: string) {
    if (!this.lobbies.has(id)) this.lobbies.set(id, { waiting: {}, decisions: {} });
    return this.lobbies.get(id)!;
  }
  async getLobby(id: string) { const l = this.lobby(id); return { waiting: { ...l.waiting }, decisions: { ...l.decisions } }; }
  async addWaiting(id: string, e: LobbyEntry) {
    const l = this.lobby(id);
    if (l.decisions[e.id] === undefined) l.waiting[e.id] = e;
  }
  async decide(id: string, participantId: string, allow: boolean) {
    const l = this.lobby(id);
    delete l.waiting[participantId];
    l.decisions[participantId] = allow;
  }
}

/** Redis layout: meet:m:{id} (JSON), meet:w:{id} (hash id -> JSON entry), meet:d:{id} (hash id -> '1'|'0'). */
export class RedisStore implements Store {
  constructor(private redis: Redis, private ttlSeconds = 60 * 60 * 24 * 7) {}
  async saveMeeting(m: Meeting) { await this.redis.set(`meet:m:${m.id}`, JSON.stringify(m), 'EX', this.ttlSeconds); }
  async getMeeting(id: string) { const v = await this.redis.get(`meet:m:${id}`); return v ? (JSON.parse(v) as Meeting) : null; }
  async getLobby(id: string) {
    const [w, d] = await Promise.all([this.redis.hgetall(`meet:w:${id}`), this.redis.hgetall(`meet:d:${id}`)]);
    return {
      waiting: Object.fromEntries(Object.entries(w).map(([k, v]) => [k, JSON.parse(v) as LobbyEntry])),
      decisions: Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v === '1'])),
    };
  }
  async addWaiting(id: string, e: LobbyEntry) {
    if (await this.redis.hexists(`meet:d:${id}`, e.id)) return;
    await this.redis.multi().hset(`meet:w:${id}`, e.id, JSON.stringify(e)).expire(`meet:w:${id}`, this.ttlSeconds).exec();
  }
  async decide(id: string, participantId: string, allow: boolean) {
    await this.redis.multi().hdel(`meet:w:${id}`, participantId).hset(`meet:d:${id}`, participantId, allow ? '1' : '0')
      .expire(`meet:d:${id}`, this.ttlSeconds).exec();
  }
}
