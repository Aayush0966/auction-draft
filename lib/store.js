// Room storage for Auction Draft (Upstash Redis REST + local in-memory fallback).
'use strict';

const REDIS_URL = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '';
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';
const ROOM_TTL_SECONDS = 60 * 60 * 6;
const UNLOCK_LUA = `if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end`;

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

async function pipeline(commands) {
  const res = await fetch(`${REDIS_URL.replace(/\/$/, '')}/pipeline`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${REDIS_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(commands),
  });
  if (!res.ok) throw new Error(`Redis pipeline failed: HTTP ${res.status}`);
  const items = await res.json();
  if (!Array.isArray(items)) throw new Error('Redis pipeline unexpected response');
  for (const item of items) {
    if (item && item.error) throw new Error(`Redis pipeline error: ${item.error}`);
  }
  return items.map(item => item?.result);
}

const memory = new Map();
const memoryLocks = new Map();

function memoryGet(key) {
  const hit = memory.get(key);
  if (!hit) return null;
  if (hit.expiresAt && hit.expiresAt < Date.now()) {
    memory.delete(key);
    return null;
  }
  return hit.value;
}

const store = REDIS_URL
  ? {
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
      async withLock(code, fn) {
        const key = `ad:lock:${code}`;
        const token = Math.random().toString(36).slice(2) + Date.now().toString(36);
        let acquired = false;
        for (let i = 0; i < 60 && !acquired; i++) {
          acquired = (await redis('SET', key, token, 'NX', 'PX', '4000')) === 'OK';
          if (!acquired) await new Promise(r => setTimeout(r, 25));
        }
        if (!acquired) throw new Error('Room is busy, try again.');
        try {
          return await fn();
        } finally {
          try {
            await redis('EVAL', UNLOCK_LUA, '1', key, token);
          } catch {
            await redis('DEL', key).catch(() => {});
          }
        }
      },
      // Acquire lock + read room in 1 pipeline call, then save/delete + unlock in 1 pipeline call (2 total round-trips).
      async mutateRoom(code, fn) {
        const lockKey = `ad:lock:${code}`;
        const roomKey = `ad:room:${code}`;
        const token = Math.random().toString(36).slice(2) + Date.now().toString(36);
        let acquired = false;
        let raw = null;
        for (let i = 0; i < 60 && !acquired; i++) {
          const res = await pipeline([
            ['SET', lockKey, token, 'NX', 'PX', '4000'],
            ['GET', roomKey],
          ]);
          if (res[0] === 'OK') {
            acquired = true;
            raw = res[1];
          } else {
            await new Promise(r => setTimeout(r, 25));
          }
        }
        if (!acquired) throw new Error('Room is busy, try again.');
        let settled = false;
        try {
          const r = raw ? JSON.parse(raw) : null;
          const res = await fn(r);
          if (res?.del) {
            await pipeline([
              ['DEL', roomKey],
              ['EVAL', UNLOCK_LUA, '1', lockKey, token],
            ]);
          } else if (res?.save && r) {
            await pipeline([
              ['SET', roomKey, JSON.stringify(r), 'EX', String(ROOM_TTL_SECONDS)],
              ['EVAL', UNLOCK_LUA, '1', lockKey, token],
            ]);
          } else {
            await redis('EVAL', UNLOCK_LUA, '1', lockKey, token);
          }
          settled = true;
          return res?.out;
        } finally {
          if (!settled) {
            try {
              await redis('EVAL', UNLOCK_LUA, '1', lockKey, token);
            } catch {
              await redis('DEL', lockKey).catch(() => {});
            }
          }
        }
      },
    }
  : {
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
        const key = `ad:lock:${code}`;
        const token = Math.random().toString(36).slice(2);
        for (let i = 0; i < 80 && memoryLocks.has(key); i++) await new Promise(r => setTimeout(r, 15));
        memoryLocks.set(key, token);
        try {
          return await fn();
        } finally {
          if (memoryLocks.get(key) === token) memoryLocks.delete(key);
        }
      },
      async mutateRoom(code, fn) {
        return this.withLock(code, async () => {
          const r = await this.getRoom(code);
          const res = await fn(r);
          if (res?.del) await this.deleteRoom(code);
          else if (res?.save && r) await this.saveRoom(r);
          return res?.out;
        });
      },
    };

module.exports = { store, usingRedis: Boolean(REDIS_URL) };
