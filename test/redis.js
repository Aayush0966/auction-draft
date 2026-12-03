// Exercise the same REST and Lua path against disposable Redis, never Upstash.
'use strict';

const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const { once } = require('node:events');
const { mkdtemp, rm } = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { promisify } = require('node:util');
const run = promisify(execFile);

async function main() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'auction-redis-'));
  const socket = path.join(dir, 'redis.sock');
  const redis = spawn('redis-server', [
    '--port', '0', '--unixsocket', socket, '--dir', dir, '--save', '', '--appendonly', 'no',
  ], { stdio: 'ignore' });
  const redisDone = once(redis, 'close');
  redisDone.catch(() => {});
  const cli = async (...args) => {
    const { stdout } = await run('redis-cli', ['-s', socket, '--json', ...args.map(String)], { maxBuffer: 2 ** 21 });
    return JSON.parse(stdout);
  };
  const token = 'disposable-local-test-token';
  const relay = http.createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.method !== 'POST' || req.headers.authorization !== 'Bearer ' + token) {
      res.writeHead(401);
      res.end(JSON.stringify({error: 'Unexpected test request.'}));
      return;
    }
    try {
      let body = '';
      for await (const chunk of req) body += chunk;
      const cmd = JSON.parse(body);
      res.end(JSON.stringify({result: await cli(...cmd)}));
    } catch (error) {
      res.end(JSON.stringify({error: error.message}));
    }
  });

  try {
    for (let i = 0; ; i++) {
      const ready = await cli('PING').catch(() => null);
      if (ready === 'PONG') break;
      if (i >= 50) throw new Error('Redis did not start. Install redis-server and redis-cli to run this test.');
      await sleep(25);
    }
    relay.listen(0, '127.0.0.1');
    await once(relay, 'listening');
    const url = 'http://127.0.0.1:' + relay.address().port;
    // Incomplete primary credentials must not get mixed with the fallback pair.
    Object.assign(process.env, {
      UPSTASH_REDIS_REST_URL: 'http://127.0.0.1:1',
      UPSTASH_REDIS_REST_TOKEN: '',
      KV_REST_API_URL: url,
      KV_REST_API_TOKEN: token,
      AI_JUDGE_DISABLE: '1',
    });
    const { store, usingRedis } = require('../lib/store');
    assert.ok(usingRedis);
    assert.equal(await store.createRoom({ code: 'TEST', marker: 'original' }), true);
    assert.equal(await store.createRoom({ code: 'TEST', marker: 'duplicate' }), false);
    assert.ok((await cli('TTL', 'ad:room:TEST')) >= 21_595);
    assert.ok((await cli('TTL', 'ad:room:TEST')) <= 21_600);

    // A stale writer must not overwrite a valid newer room write or release its lease.
    let resumeOld, notifyLocked;
    const oldPaused = new Promise(resolve => { resumeOld = resolve; });
    const oldLocked = new Promise(resolve => { notifyLocked = resolve; });
    const stale = store.mutateRoom('TEST', async r => {
      notifyLocked();
      await oldPaused;
      r.marker = 'stale';
      return { save: true };
    });
    stale.catch(() => {});
    await oldLocked;
    assert.equal(await cli('PEXPIRE', 'ad:lock:TEST', 0), 1);

    let resumeNew, notifyNew;
    const newPaused = new Promise(resolve => { resumeNew = resolve; });
    const newLocked = new Promise(resolve => { notifyNew = resolve; });
    const valid = store.mutateRoom('TEST', async r => {
      notifyNew();
      await newPaused;
      r.marker = 'new';
      return { save: true };
    });
    valid.catch(() => {});
    await newLocked;
    const newerToken = await cli('GET', 'ad:lock:TEST');
    try {
      resumeOld();
      await assert.rejects(stale, /lock expired/);
      assert.ok(newerToken);
      assert.equal(await cli('GET', 'ad:lock:TEST'), newerToken);
      assert.equal((await store.getRoom('TEST')).marker, 'original');
    } finally {
      resumeNew();
      await valid;
    }
    assert.equal((await store.getRoom('TEST')).marker, 'new');
    assert.equal(await cli('GET', 'ad:lock:TEST'), null);
    assert.ok((await cli('TTL', 'ad:room:TEST')) >= 21_595);

    // Several concurrent requests reading the same room still apply each update once.
    await Promise.all(Array.from({ length: 4 }, () => store.mutateRoom('TEST', r => {
      r.count = (r.count || 0) + 1;
      return { save: true };
    })));
    assert.equal((await store.getRoom('TEST')).count, 4);
    await store.deleteRoom('TEST');
    assert.equal(await store.getRoom('TEST'), null);
    console.log('Redis TTL, expiry-safe commits, concurrent writes, and fallback credentials passed.');

    // Run the existing create/join/auction/scoring/replay HTTP suite with the primary pair.
    const listener = http.createServer().listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const port = listener.address().port;
    await new Promise(resolve => listener.close(resolve));
    const suite = spawn(process.execPath, [path.join(__dirname, 'http.js')], {
      env: {
        ...process.env, PORT: String(port),
        UPSTASH_REDIS_REST_URL: url, UPSTASH_REDIS_REST_TOKEN: token,
        KV_REST_API_URL: '', KV_REST_API_TOKEN: '',
      },
      stdio: 'inherit',
    });
    const [code] = await once(suite, 'close');
    assert.equal(code, 0, 'HTTP suite failed over Redis REST');
  } finally {
    relay.closeAllConnections();
    await new Promise(resolve => relay.close(resolve));
    redis.kill();
    await redisDone.catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
