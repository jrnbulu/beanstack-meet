import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Small HS256 JWTs for the service's own credentials:
 *  - join tickets: issued to a product's backend for one participant (short-lived);
 *  - sessions: returned on join so the participant's browser can follow the waiting room and (hosts) admit people.
 * LiveKit passes are made by livekit-server-sdk, not here.
 */
const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');

export function sign(claims: Record<string, unknown>, secret: string, ttlSeconds: number, now = Math.floor(Date.now() / 1000)): string {
  const head = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({ ...claims, iat: now, exp: now + ttlSeconds }));
  const sig = createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}

export class InvalidToken extends Error {}

export function verify<T extends Record<string, unknown>>(token: string, secret: string, kind: string, now = Math.floor(Date.now() / 1000)): T {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new InvalidToken('Malformed token.');
  const [head, body, sig] = parts;
  const expected = createHmac('sha256', secret).update(`${head}.${body}`).digest();
  const given = Buffer.from(sig, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new InvalidToken('Bad signature.');
  let claims: T & { exp?: number; kind?: string };
  try { claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { throw new InvalidToken('Malformed token.'); }
  if (typeof claims.exp !== 'number' || claims.exp < now) throw new InvalidToken('Token expired.');
  if (claims.kind !== kind) throw new InvalidToken('Wrong token type.');
  return claims;
}
