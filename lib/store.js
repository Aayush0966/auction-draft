// Room storage for Auction Draft.
//
// On Vercel the game uses Upstash Redis over its REST API (no dependencies,
// just fetch). Connect an Upstash Redis database to the Vercel project
// (Storage tab) and these env vars are provided automatically:
//   UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN
//   (or KV_REST_API_URL / KV_REST_API_TOKEN from a Vercel KV store)
//
// With no Redis env (local dev), rooms fall back to a single-process
// in-memory map, which is all a local server needs.
'use strict';

const REDIS_URL = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '';
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';
const ROOM_TTL_SECONDS = 60 * 60 * 6; // rooms live for 6 hours, refreshed on save

async function redis(...command) {
  const res = await fetch(REDIS_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${REDIS_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(command),
  });
  if (!res.ok) throw new Error(`Redis ${command[0]} failed: HTTP ${res.status}`);
  const data = await res.json();
  if (data.error) throw new Error(`Redis ${command[0]} failed: ${data.error}`);
  return data.result;
}

const memory = new Map(); // key -> { value, expiresAt }
const memoryLocks = new Map(); // key -> token

function memoryGet(key) {
  const hit = memory.get(key);
  if (!hit) return null;
  if (hit.expiresAt && hit.expiresAt < Date.now()) { memory.delete(key); return null; }
  return hit.value;
}

const store = REDIS_URL ? {
  async getRoom(code) {
    const raw = await redis('GET', `ad:room:${code}`);
    return raw ? JSON.parse(raw) : null;
  },
  async createRoom(room) {
    const result = await redis('SET', `ad:room:${room.code}`, JSON.stringify(room), 'NX', 'EX', String(ROOM_TTL_SECONDS));
    return result === 'OK';
  },
  async saveRoom(room) {
    await redis('SET', `ad:room:${room.code}`, JSON.stringify(room), 'EX', String(ROOM_TTL_SECONDS));
  },
  async deleteRoom(code) {
    await redis('DEL', `ad:room:${code}`);
  },
  // Serialize actions per room across serverless instances.
  async withLock(code, fn) {
    const key = `ad:lock:${code}`, token = Math.random().toString(36).slice(2) + Date.now().toString(36);
    let acquired = false;
    for (let i = 0; i < 30 && !acquired; i++) {
      acquired = (await redis('SET', key, token, 'NX', 'PX', '4000')) === 'OK';
      if (!acquired) await new Promise(r => setTimeout(r, 100));
    }
    if (!acquired) throw new Error('Room is busy, try again.');
    try { return await fn(); }
    finally {
      try { await redis('EVAL', `if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end`, '1', key, token); }
      catch { await redis('DEL', key).catch(() => {}); }
    }
  },
} : {
  async getRoom(code) {
    const raw = memoryGet(`ad:room:${code}`);
    return raw ? JSON.parse(raw) : null;
  },
  async createRoom(room) {
    const key = `ad:room:${room.code}`;
    if (memoryGet(key)) return false;
    memory.set(key, { value: JSON.stringify(room), expiresAt: Date.now() + ROOM_TTL_SECONDS * 1000 });
    return true;
  },
  async saveRoom(room) {
    memory.set(`ad:room:${room.code}`, { value: JSON.stringify(room), expiresAt: Date.now() + ROOM_TTL_SECONDS * 1000 });
  },
  async deleteRoom(code) {
    memory.delete(`ad:room:${code}`);
  },
  async withLock(code, fn) {
    const key = `ad:lock:${code}`, token = Math.random().toString(36).slice(2);
    for (let i = 0; i < 50 && memoryLocks.has(key); i++) await new Promise(r => setTimeout(r, 50));
    memoryLocks.set(key, token);
    try { return await fn(); }
    finally { if (memoryLocks.get(key) === token) memoryLocks.delete(key); }
  },
};

module.exports = { store, usingRedis: Boolean(REDIS_URL) };
