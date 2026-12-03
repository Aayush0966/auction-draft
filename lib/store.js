// Room storage for Auction Draft (shared Upstash Redis REST + local memory).
'use strict';

const { randomUUID } = require('node:crypto');

const redisUrl = process.env.UPSTASH_REDIS_REST_URL?.trim();
const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
const kvUrl = process.env.KV_REST_API_URL?.trim();
const kvToken = process.env.KV_REST_API_TOKEN?.trim();
// Choose a complete pair; never send one database's token to another URL.
const redisConfig = redisUrl && redisToken ? [redisUrl, redisToken]
  : kvUrl && kvToken ? [kvUrl, kvToken] : null;
const usingRedis = Boolean(redisConfig);

const ROOM_TTL_SECONDS = 60 * 60 * 6;
const LOCK_TTL_MS = 20_000; // external judge can try several providers in sequence
const LOCK_WAIT_MS = 1500;
const roomKey = code => 'ad:room:' + code;
const lockKey = code => 'ad:lock:' + code;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// The room read only happens if we acquire the lease; contention costs one command.
const ACQUIRE_LUA = [
  "if not redis.call('SET', KEYS[1], ARGV[1], 'NX', 'PX', ARGV[2]) then return {0} end",
  "return {1, redis.call('GET', KEYS[2])}",
].join('\n');
const UNLOCK_LUA = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0";
const FINISH_LUA = [
  "if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end",
  "if ARGV[2] == 'delete' then redis.call('DEL', KEYS[2])",
  "elseif ARGV[2] == 'save' then redis.call('SET', KEYS[2], ARGV[3], 'EX', ARGV[4]) end",
  "redis.call('DEL', KEYS[1])",
  "return 1",
].join('\n');

async function redis(...command) {
  const [url, token] = redisConfig;
  const res = await fetch(url.replace(/\/+$/, ''), {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(command),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error('Redis ' + command[0] + ' failed: HTTP ' + res.status);
  const data = await res.json();
  if (data.error) throw new Error('Redis ' + command[0] + ' failed: ' + data.error);
  return data.result;
}

async function retryLock(attempt) {
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (let i = 0; i < 12; i++) {
    const acquired = await attempt();
    if (acquired !== null) return acquired;
    const wait = deadline - Date.now();
    if (wait <= 0) break;
    await sleep(Math.min(wait, Math.min(55 * 2 ** i, 250) + Math.random() * 40));
  }
  throw new Error('Room is busy, try again.');
}

const memory = new Map();
const memoryLocks = new Map();

function memoryGet(key) {
  const hit = memory.get(key);
  if (!hit) return null;
  if (hit.expiresAt <= Date.now()) {
    memory.delete(key);
    return null;
  }
  return hit.value;
}

function memorySet(key, value) {
  memory.set(key, { value, expiresAt: Date.now() + ROOM_TTL_SECONDS * 1000 });
}

const store = usingRedis
  ? {
      async getRoom(code) {
        const raw = await redis('GET', roomKey(code));
        return raw ? JSON.parse(raw) : null;
      },
      async createRoom(room) {
        const result = await redis('SET', roomKey(room.code), JSON.stringify(room), 'NX', 'EX', ROOM_TTL_SECONDS);
        return result === 'OK';
      },
      async mutateRoom(code, fn) {
        const lock = lockKey(code);
        const key = roomKey(code);
        const token = randomUUID();
        const reply = await retryLock(async () => {
          const res = await redis('EVAL', ACQUIRE_LUA, 2, lock, key, token, LOCK_TTL_MS);
          return res[0] === 1 ? res : null;
        });

        let settled = false;
        try {
          const r = reply[1] ? JSON.parse(reply[1]) : null;
          const res = await fn(r);
          const mode = res?.del ? 'delete' : res?.save && r ? 'save' : 'none';
          const next = mode === 'save' ? JSON.stringify(res.replacement ?? r) : '';
          const result = await redis('EVAL', FINISH_LUA, 2, lock, key, token, mode, next, ROOM_TTL_SECONDS);
          if (result !== 1) throw new Error('Room lock expired, try again.');
          settled = true;
          return res?.out;
        } finally {
          // If the lease expired, its next owner is never unlocked by this request.
          if (!settled) await redis('EVAL', UNLOCK_LUA, 1, lock, token).catch(() => {});
        }
      },
    }
  : {
      async getRoom(code) {
        const raw = memoryGet(roomKey(code));
        return raw ? JSON.parse(raw) : null;
      },
      async createRoom(room) {
        const key = roomKey(room.code);
        if (memoryGet(key)) return false;
        memorySet(key, JSON.stringify(room));
        return true;
      },
      async mutateRoom(code, fn) {
        const key = roomKey(code);
        const token = randomUUID();
        await retryLock(() => {
          if (memoryLocks.has(key)) return null;
          memoryLocks.set(key, token);
          return token;
        });
        try {
          const r = await this.getRoom(code);
          const res = await fn(r);
          if (res?.del) memory.delete(key);
          else if (res?.save && r) memorySet(key, JSON.stringify(res.replacement ?? r));
          return res?.out;
        } finally {
          if (memoryLocks.get(key) === token) memoryLocks.delete(key);
        }
      },
    };

// Helpers used by the HTTP fixtures, with the same write serialization.
store.saveRoom = room => store.mutateRoom(room.code, prev => ({ save: Boolean(prev), replacement: room }));
store.deleteRoom = code => store.mutateRoom(code, () => ({ del: true }));

module.exports = { store, usingRedis };
