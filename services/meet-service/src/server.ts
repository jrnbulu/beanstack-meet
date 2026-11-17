import { createApp } from './app.js';
import { MemoryStore, RedisStore, type Store } from './store.js';

/** Configuration from the environment (see .env.example). Fails fast when something required is missing. */
function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === '') throw new Error(`Missing environment variable ${name}`);
  return v;
}

async function main() {
  const apiKeys = Object.fromEntries(env('MEET_API_KEYS').split(',').map((pair) => {
    const [name, key] = pair.split(':').map((x) => x.trim());
    if (!name || !key || key.length < 24) throw new Error('MEET_API_KEYS must be name:key pairs with keys of 24+ characters.');
    return [name, key];
  }));
  let store: Store = new MemoryStore();
  if (process.env.REDIS_URL) {
    const { Redis } = await import('ioredis');
    store = new RedisStore(new Redis(process.env.REDIS_URL));
  } else {
    console.warn('REDIS_URL not set: using in-memory storage (one instance only; data is lost on restart).');
  }
  const app = createApp({
    livekitUrl: env('LIVEKIT_URL'), livekitApiKey: env('LIVEKIT_API_KEY'), livekitApiSecret: env('LIVEKIT_API_SECRET'),
    apiKeys, sessionSecret: env('MEET_SESSION_SECRET'), corsOrigins: env('CORS_ORIGINS', '').split(',').map((x) => x.trim()).filter(Boolean),
  }, store);
  const port = Number(process.env.PORT || 8080);
  app.listen(port, () => console.log(`Beanstack Meet service on :${port}`));
}

main().catch((e) => { console.error(e); process.exit(1); });
