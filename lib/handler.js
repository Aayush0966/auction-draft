// Shared handler behind /api/game and /api/room (see api/*.js).
'use strict';

const { store } = require('./store');
const G = require('./game');
const { hasExternalLlm, judgeLineups } = require('./ai-judge');

async function finalizeVoteWithAi(r) {
  if (r.phase === 'vote' && G.allVoted(r)) {
    const ai = await judgeLineups(r);
    G.tally(r, ai);
    G.bump(r);
  }
}

const clean = c => String(c || '').trim().toUpperCase();
const noRoom = () => [200, { err: 'Party not found. Check the code.', fatal: true, reason: 'no-room' }];
const noSeat = () => [200, { err: 'Your seat is no longer in this party.', fatal: true, reason: 'no-seat' }];
const kicked = () => [200, { err: 'You were removed from the lobby.', fatal: true, reason: 'kicked' }];

function roomInfo(r) {
  if (!r) return [200, { ok: false, reason: 'not-found' }];
  const hostPlayer = r.ps.find(x => x.id === r.host) || r.ps[0];
  return [200, {
    ok: true,
    code: r.code,
    phase: r.phase,
    players: r.ps.length,
    max: 8,
    host: hostPlayer ? hostPlayer.name : 'Host',
    theme: r.theme,
  }];
}

async function handle(method, query, body) {
  const now = Date.now();
  try {
    if (typeof body === 'string') {
      try { body = JSON.parse(body || '{}'); } catch { body = {}; }
    }
    query = query || {};

    if (method === 'GET') {
      const code = clean(query.code);
      const pid = query.pid ? String(query.pid) : '';
      if (!pid) {
        if (!code) return [200, { ok: false, reason: 'not-found' }];
        return roomInfo(await store.getRoom(code));
      }
      if (!code) return noRoom();

      // Fast lock-free read path when no heartbeat write or timer transition is due
      const snap = await store.getRoom(code);
      if (!snap) return noRoom();
      if (snap.kicked && snap.kicked[pid]) return kicked();
      const sp = snap.ps.find(x => x.id === pid);
      if (!sp) return noSeat();
      if (!G.pollNeedsWrite(snap, sp, now)) {
        return [200, G.view(snap, sp, now)];
      }

      return await store.mutateRoom(code, async r => {
        if (!r) return { out: noRoom() };
        if (r.kicked && r.kicked[pid]) return { out: kicked() };
        const p = r.ps.find(x => x.id === pid);
        if (!p) return { out: noSeat() };
        const wasDropped = p.dropped;
        p.lastSeen = now;
        p.dropped = false;
        G.step(r, now, { deferTally: hasExternalLlm() });
        if (wasDropped) G.bump(r);
        await finalizeVoteWithAi(r);
        const me = r.ps.find(x => x.id === pid);
        if (!me) return { save: true, out: noSeat() };
        return { save: true, out: [200, G.view(r, me, now)] };
      });
    }

    const b = body || {};

    if (b.a === 'create') {
      const name = String(b.name || '').trim().slice(0, 14) || 'Player';
      for (let attempt = 0; attempt < 10; attempt++) {
        const r = G.newRoom(G.newCode(), now);
        const p = G.newPlayer(name, now, G.budgetOf(r));
        r.ps.push(p);
        r.host = p.id;
        if (await store.createRoom(r)) return [200, G.view(r, p, now)];
      }
      return [200, { err: 'Could not create a room. Try again.' }];
    }

    const code = clean(b.code);
    if (!code) return noRoom();

    return await store.mutateRoom(code, async r => {
      if (!r) return { out: noRoom() };
      r.kicked = r.kicked || {};

      if (b.a === 'join') {
        G.step(r, now);
        if (r.phase !== 'lobby') return { save: true, out: [200, { err: 'That game has already started.', reason: 'started' }] };
        if (r.ps.length >= 8) return { save: true, out: [200, { err: 'That party is full (8/8 players).', reason: 'full' }] };
        const p = G.newPlayer(G.uniqueName(r, b.name), now, G.budgetOf(r));
        r.ps.push(p);
        G.bump(r);
        return { save: true, out: [200, G.view(r, p, now)] };
      }

      const pid = b.pid ? String(b.pid) : '';
      if (r.kicked[pid]) return { out: kicked() };
      const p = r.ps.find(x => x.id === pid);
      if (!p) return { out: noSeat() };

      if (b.a === 'rejoin') {
        const wasOffline = p.dropped || !G.isOn(p, now);
        p.lastSeen = now;
        p.dropped = false;
        G.step(r, now, { deferTally: hasExternalLlm() });
        if (wasOffline) G.bump(r);
        await finalizeVoteWithAi(r);
        const me = r.ps.find(x => x.id === pid);
        if (!me) return { save: true, out: noSeat() };
        return { save: true, out: [200, G.view(r, me, now)] };
      }

      if (b.a === 'leave') {
        p.lastSeen = now;
        const signal = G.explicitLeave(r, p, now);
        if (signal === 'delete') return { del: true, out: [200, { ok: true }] };
        return { save: true, out: [200, { ok: true }] };
      }

      if (b.a === 'act') {
        p.lastSeen = now;
        p.dropped = false;
        const opts = { deferTally: hasExternalLlm() };
        G.step(r, now, opts);
        const me = r.ps.find(x => x.id === pid);
        if (!me) return { save: true, out: noSeat() };
        const err = G.act(r, me, { t: b.t, v: b.v }, now, opts);
        if (err) return { save: true, out: [200, { err }] };
        G.step(r, now, opts);
        await finalizeVoteWithAi(r);
        const after = r.ps.find(x => x.id === pid);
        if (!after) return { save: true, out: [200, { ok: true }] };
        return { save: true, out: [200, G.view(r, after, now)] };
      }

      return { out: [200, { err: 'Unknown action.' }] };
    });
  } catch (e) {
    console.error('[game]', e);
    return [500, { err: 'Server error. Try again.' }];
  }
}

module.exports = { handle };
