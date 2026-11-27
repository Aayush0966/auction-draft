// Auction Draft game engine, ported faithfully from server/index.ts for
// serverless (Vercel) execution.
//
// Differences from the original single-server version:
// - Rooms are plain JSON and live in external storage (lib/store.js),
//   never in process memory, so any Vercel instance can serve any request.
// - No WebSockets, no setTimeout. Every timed behaviour is a lazy deadline
//   checked by step(room, now), which the handler calls on every request:
//     (a) a sold lot stores soldDeadline = soldAt + 4000ms; once passed AND
//         at least one player is online, step advances to the next lot.
//     (b) presence: each player carries lastSeen (updated by their polls /
//         actions, i.e. the heartbeat). on = now - lastSeen < 5000. A player
//         offline past grace (lobby 25000ms, in-game 10000ms, measured from
//         lastSeen) gets the original finalizeDrop logic: lobby -> seat
//         removed + host transfer; auction -> auto-pass if it is their turn;
//         vote -> tally if all remaining players have voted.
//     (c) view.reconnecting = offline but still within grace.
// - Game rules, scoring and messages are unchanged from the original.
'use strict';

const { THEMES } = require('./data');

const LOT_SOLD_DELAY_MS = 4000;
const ONLINE_MS = 5000;
const LOBBY_GRACE_MS = 25000;
const GAME_GRACE_MS = 10000;

const uid = () => Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);
const shuffle = a => a.map(x => [Math.random(), x]).sort((x, y) => x[0] - y[0]).map(x => x[1]);
const left = p => 4 - p.slots.length;
const cap = p => p.money - (left(p) - 1); // keep $1 for every other empty slot
const newCode = () => Array.from({ length: 4 }, () => 'ABCDEFGHJKMNPQRSTUVWXYZ'[Math.floor(Math.random() * 23)]).join('');

const graceMs = r => (r.phase === 'lobby' ? LOBBY_GRACE_MS : GAME_GRACE_MS);
const isOn = (p, now) => !p.dropped && now - (p.lastSeen || 0) < ONLINE_MS;
const isSettledOffline = (r, p, now) => p.dropped || (!isOn(p, now) && now - (p.lastSeen || 0) > graceMs(r));

function newPlayer(name, now) {
  return { id: uid(), name, money: 20, slots: [], pts: 0, vote: -1, lastSeen: now, dropped: false };
}

function newRoom(code, now) {
  return {
    code,
    ps: [],
    host: '',
    theme: Object.keys(THEMES)[0],
    round: 1,
    rounds: 3,
    phase: 'lobby',
    items: [],
    pool: [],
    idx: 0,
    bid: 0,
    lead: -1,
    turn: -1,
    pass: [],
    sold: null,
    soldAt: 0,
    soldDeadline: 0,
    rv: 0,
    votes: null,
    gain: null,
    kicked: {}, // pid -> true, so a kicked player learns it on their next poll
    updatedAt: now,
  };
}

function view(r, p, now) {
  const i = r.ps.indexOf(p);
  const showVotes = r.phase === 'results' || r.phase === 'final';
  const grace = graceMs(r);
  return {
    pid: p.id,
    code: r.code,
    phase: r.phase,
    you: i,
    host: r.ps.findIndex(x => x.id === r.host),
    theme: r.theme,
    themes: Object.keys(THEMES),
    round: r.round,
    rounds: r.rounds,
    lot: r.phase === 'auction' ? { n: r.idx + 1, of: r.items.length, name: r.items[r.idx] } : null,
    bid: r.bid,
    lead: r.lead,
    turn: r.turn,
    cap: cap(p),
    sold: r.sold,
    rv: r.rv,
    players: r.ps.map((x, k) => ({
      name: x.name,
      money: x.money,
      slots: x.slots,
      pts: x.pts,
      on: isOn(x, now),
      reconnecting: !isOn(x, now) && !x.dropped && now - (x.lastSeen || 0) <= grace,
      voted: x.vote >= 0,
      passed: r.pass.includes(k),
    })),
    myVote: p.vote,
    votes: showVotes ? r.votes : null,
    gain: showVotes ? r.gain : null,
  };
}

function canBid(r, i) {
  const p = r.ps[i];
  return left(p) > 0 && !r.pass.includes(i) && cap(p) > r.bid && i !== r.lead;
}

// The original step(): walk forward from the current turn to the next player
// who can bid. A settled-offline player on turn is auto-passed; a player who
// is merely offline within grace keeps the turn (the table waits for them).
function advanceTurn(r, now) {
  const n = r.ps.length;
  for (let k = 1; k <= n; k++) {
    const t = (r.turn + k) % n;
    if (!canBid(r, t)) continue;
    r.turn = t;
    if (isSettledOffline(r, r.ps[t], now)) {
      if (!r.pass.includes(t)) r.pass.push(t);
      return advanceTurn(r, now);
    }
    return;
  }
  closeLot(r, now);
}

function closeLot(r, now) {
  r.turn = -1;
  if (r.lead >= 0) {
    const p = r.ps[r.lead];
    p.money -= r.bid;
    p.slots.push({ t: r.items[r.idx], p: r.bid });
    r.sold = { w: r.lead, price: r.bid };
  } else {
    r.pool.push(r.items[r.idx]);
    r.sold = { w: -1, price: 0 };
  }
  r.soldAt = now;
  r.soldDeadline = now + LOT_SOLD_DELAY_MS;
}

function nextLot(r, now) {
  r.sold = null;
  r.soldAt = 0;
  r.soldDeadline = 0;
  r.idx++;
  if (r.ps.every(p => !left(p)) || r.idx >= r.items.length) return finish(r);
  Object.assign(r, {
    bid: 0,
    lead: -1,
    pass: [],
    turn: (r.idx + r.ps.length - 1) % r.ps.length,
  });
  advanceTurn(r, now);
}

function finish(r) {
  const pool = shuffle([...r.pool, ...r.items.slice(r.idx)]);
  for (const p of r.ps) {
    while (left(p) > 0 && pool.length) p.slots.push({ t: pool.pop(), p: 0 });
  }
  Object.assign(r, { phase: 'reveal', rv: 0, sold: null, soldAt: 0, soldDeadline: 0, turn: -1 });
}

function begin(r, now) {
  r.ps.forEach(p => {
    p.money = 20;
    p.slots = [];
    p.vote = -1;
  });
  Object.assign(r, {
    items: shuffle(THEMES[r.theme].slice()).slice(0, r.ps.length * 4 + 2),
    pool: [],
    idx: -1,
    phase: 'auction',
    votes: null,
    gain: null,
  });
  nextLot(r, now);
}

function tally(r) {
  const v = r.ps.map(() => 0);
  r.ps.forEach(p => {
    if (p.vote >= 0) v[p.vote]++;
  });
  const top = Math.max(...v);
  const second = Math.max(0, ...v.filter(x => x < top));
  r.gain = v.map(x => (top === 0 ? 0 : x === top ? 3 : x === second && second > 0 ? 1 : 0));
  r.ps.forEach((p, i) => (p.pts += r.gain[i]));
  r.votes = v;
  r.phase = 'results';
}

// Original allVoted(): a settled-offline player counts as having voted.
const allVoted = r => r.ps.every(p => p.dropped || p.vote >= 0);

// The original finalizeDrop(), driven lazily: p is offline past grace.
// Returns false when the whole room is offline (seats stay intact; the
// store TTL eventually reaps the room).
function finalizeDrop(r, p, now) {
  if (!r.ps.includes(p) || isOn(p, now)) return;
  const online = r.ps.filter(x => isOn(x, now));
  if (!online.length) return;
  p.dropped = true;
  const idx = r.ps.indexOf(p);
  if (r.phase === 'lobby') {
    r.ps.splice(idx, 1);
    if (r.host === p.id) r.host = online[0].id;
    return;
  }
  if (r.host === p.id) r.host = online[0].id;
  if (r.phase === 'auction' && !r.sold && r.turn === idx) {
    if (!r.pass.includes(idx)) r.pass.push(idx);
    return advanceTurn(r, now);
  }
  if (r.phase === 'vote' && allVoted(r)) {
    return tally(r);
  }
}

// Lazy replacement for every timer in the original server. Called on every
// request before the view is built / the action is applied.
function step(r, now) {
  // (b) presence: finalize anyone offline past grace.
  for (const p of [...r.ps]) {
    if (p.dropped || isOn(p, now)) continue;
    if (now - (p.lastSeen || 0) > graceMs(r)) finalizeDrop(r, p, now);
  }
  // (a) sold lot: advance once the deadline passed and someone is online.
  if (
    r.phase === 'auction' && r.sold && r.soldDeadline &&
    now >= r.soldDeadline && r.ps.some(p => isOn(p, now))
  ) {
    nextLot(r, now);
  }
  // Auction turn held by a player who has since settled offline: auto-pass.
  if (r.phase === 'auction' && !r.sold && r.turn >= 0) {
    const p = r.ps[r.turn];
    if (p && isSettledOffline(r, p, now)) {
      if (!r.pass.includes(r.turn)) r.pass.push(r.turn);
      advanceTurn(r, now);
    }
  }
  r.updatedAt = now;
}

function uniqueName(r, raw) {
  const base = String(raw || '').trim().slice(0, 14) || 'Player';
  if (!r.ps.some(x => x.name.toLowerCase() === base.toLowerCase())) return base;
  for (let n = 2; n <= 99; n++) {
    const suffix = ` ${n}`;
    const candidate = base.slice(0, 14 - suffix.length).trimEnd() + suffix;
    if (!r.ps.some(x => x.name.toLowerCase() === candidate.toLowerCase())) return candidate;
  }
  return base;
}

// Explicit leave (the original explicitLeave()). Returns 'delete' when the
// room should be deleted (last player left the lobby).
function explicitLeave(r, p, now) {
  const idx = r.ps.indexOf(p);
  if (idx < 0) return;
  p.dropped = true;
  if (r.phase === 'lobby') {
    r.ps.splice(idx, 1);
    if (!r.ps.length) return 'delete';
    const online = r.ps.filter(x => isOn(x, now));
    if (r.host === p.id) r.host = (online[0] || r.ps[0]).id;
    return;
  }
  const online = r.ps.filter(x => isOn(x, now));
  if (!online.length) return; // seat stays, marked dropped; TTL reaps the room
  if (r.host === p.id) r.host = online[0].id;
  if (r.phase === 'auction' && !r.sold && r.turn === idx) {
    if (!r.pass.includes(idx)) r.pass.push(idx);
    return advanceTurn(r, now);
  }
  if (r.phase === 'vote' && allVoted(r)) {
    return tally(r);
  }
}

// The original act(). Returns an error string, or null on success.
function act(r, p, m, now) {
  const i = r.ps.indexOf(p);
  if (i < 0) return null;
  const host = r.host === p.id;
  const auction = r.phase === 'auction' && !r.sold;
  switch (m.t) {
    case 'theme':
      if (host && r.phase === 'lobby' && THEMES[m.v]) r.theme = m.v;
      break;
    case 'rounds':
      if (host && r.phase === 'lobby' && [1, 3, 5].includes(m.v)) r.rounds = m.v;
      break;
    case 'kick': {
      if (!host || r.phase !== 'lobby') return null;
      const targetIdx = Number(m.v);
      const target = r.ps[targetIdx];
      if (!target || target.id === p.id) return null;
      r.kicked = r.kicked || {};
      r.kicked[target.id] = true; // their next poll returns the fatal error
      r.ps.splice(targetIdx, 1);
      break;
    }
    case 'start':
      if (!host || r.phase !== 'lobby') return null;
      if (r.ps.some(x => !isOn(x, now))) return 'Wait for disconnected players to reconnect, or remove them.';
      if (r.ps.length < 3) return 'You need at least 3 players to start.';
      r.round = 1;
      r.ps.forEach(x => (x.pts = 0));
      begin(r, now);
      return null;
    case 'bid': {
      if (!auction || r.turn !== i) return null;
      const a = Math.floor(Number(m.v));
      if (!Number.isFinite(a) || !(a > r.bid && a <= cap(p))) return 'That bid is not allowed.';
      r.bid = a;
      r.lead = i;
      advanceTurn(r, now);
      return null;
    }
    case 'pass':
      if (auction && r.turn === i) {
        if (!r.pass.includes(i)) r.pass.push(i);
        advanceTurn(r, now);
        return null;
      }
      break;
    case 'skip':
      if (host && auction && r.turn >= 0) {
        if (!r.pass.includes(r.turn)) r.pass.push(r.turn);
        advanceTurn(r, now);
        return null;
      }
      break;
    case 'next':
      if (!host) return null;
      if (r.phase === 'auction' && r.sold) {
        nextLot(r, now);
        return null;
      }
      if (r.phase === 'reveal') {
        if (++r.rv >= r.ps.length) r.phase = 'vote';
      } else if (r.phase === 'results') {
        if (r.round < r.rounds) {
          r.round++;
          begin(r, now);
          return null;
        }
        r.phase = 'final';
      }
      break;
    case 'vote':
      if (r.phase !== 'vote' || !Number.isInteger(m.v) || m.v === i || !r.ps[m.v]) return null;
      p.vote = m.v;
      if (allVoted(r)) { tally(r); return null; }
      break;
    case 'again':
      if (host && r.phase === 'final') {
        // Original kept players who were online or within reconnect grace;
        // in this port that is exactly the not-dropped players.
        r.ps = r.ps.filter(x => !x.dropped);
        r.phase = 'lobby';
        r.round = 1;
        r.sold = null;
        r.soldAt = 0;
        r.soldDeadline = 0;
        r.ps.forEach(x => {
          x.pts = 0;
          x.money = 20;
          x.slots = [];
          x.vote = -1;
        });
      }
      break;
  }
  return null;
}

module.exports = {
  THEMES,
  LOT_SOLD_DELAY_MS,
  ONLINE_MS,
  LOBBY_GRACE_MS,
  GAME_GRACE_MS,
  uid,
  newCode,
  newPlayer,
  newRoom,
  uniqueName,
  view,
  step,
  act,
  explicitLeave,
  isOn,
};
