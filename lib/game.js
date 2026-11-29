// Auction Draft game engine for serverless (Vercel) & local HTTP execution.
'use strict';

const { THEMES } = require('./data');
const { smartLocalJudge } = require('./ai-judge');
const {
  FOOTBALL_SQUAD_SIZE,
  isFootball,
  FORMATION_NAMES,
  footballAuctionRounds,
  arrangeForFormation,
  defaultPitch,
  formationOf,
  normalizePitch,
  placePickOnPitch,
  removePickFromPitch,
  swapPitchSlots,
} = require('./football');

const DEFAULT_SLOTS = 4;
const LOT_SOLD_DELAY_MS = 4000;
// Football: each auction round opens with a short look at its pool.
const ROUND_INTRO_MS = 10000;
const ONLINE_MS = 9000;
const HEARTBEAT_WRITE_MS = 4000;
const LOBBY_GRACE_MS = 25000;
const GAME_GRACE_MS = 10000;

const uid = () => Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);
const shuffle = a => a.map(x => [Math.random(), x]).sort((x, y) => x[0] - y[0]).map(x => x[1]);
const defaultSlotsFor = theme => (isFootball(theme) ? FOOTBALL_SQUAD_SIZE : DEFAULT_SLOTS);
const slotsOf = r => (isFootball(r.theme) ? FOOTBALL_SQUAD_SIZE : DEFAULT_SLOTS);
const budgetOf = r => (slotsOf(r) === FOOTBALL_SQUAD_SIZE ? 120 : 20);
const left = (r, p) => slotsOf(r) - p.slots.length;
const cap = (r, p) => p.money - (left(r, p) - 1); // keep $1 for every other empty slot
const newCode = () => Array.from({ length: 4 }, () => 'ABCDEFGHJKMNPQRSTUVWXYZ'[Math.floor(Math.random() * 23)]).join('');

const graceMs = r => (r.phase === 'lobby' ? LOBBY_GRACE_MS : GAME_GRACE_MS);
const isOn = (p, now) => !p.dropped && now - (p.lastSeen || 0) < ONLINE_MS;
const isSettledOffline = (r, p, now) => p.dropped || (!isOn(p, now) && now - (p.lastSeen || 0) > graceMs(r));
const bump = r => { r.ver = (r.ver || 0) + 1; };

function newPlayer(name, now, money = 20) {
  return { id: uid(), name, money, slots: [], pitch: [], formation: '4-3-3', pts: 0, vote: -1, lastSeen: now, dropped: false };
}

function newRoom(code, now) {
  const theme = Object.keys(THEMES)[0];
  return {
    code,
    ver: 1,
    ps: [],
    host: '',
    theme,
    round: 1,
    rounds: 3,
    slots: defaultSlotsFor(theme),
    aliases: [],
    phase: 'lobby',
    items: [],
    pool: [],
    stages: [],
    log: [],
    intro: null,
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
    aiVote: -1,
    aiReason: '',
    aiModel: '',
    kicked: {},
    updatedAt: now,
  };
}

function view(r, p, now) {
  const i = r.ps.indexOf(p);
  const showVotes = r.phase === 'results' || r.phase === 'final';
  const hideNames = r.phase === 'auction';
  const football = isFootball(r.theme);
  const maskFootballSlots = hideNames && football;
  const nSlots = slotsOf(r);
  const grace = graceMs(r);
  const stages = football && Array.isArray(r.stages) ? r.stages : [];
  const stageIdx = stages.findIndex(st => r.idx >= st.from && r.idx < st.to);
  // Every round's pool with what happened to each lot. Buyers stay
  // anonymous during the auction; you only see which ones are yours.
  const auctionRounds = r.phase === 'auction' && stages.length
    ? stages.map(st => ({
        key: st.key,
        name: st.name,
        blurb: st.blurb,
        pool: r.items.slice(st.from, st.to).map((name, k) => {
          const at = st.from + k;
          const out = (r.log || [])[at];
          let status = 'upcoming';
          if (at < r.idx || (at === r.idx && r.sold)) status = out && out.w >= 0 ? 'sold' : 'unsold';
          else if (at === r.idx) status = 'live';
          return { name, status, price: out && out.w >= 0 ? out.price : 0, mine: !!(out && out.w === i) };
        }),
      }))
    : null;
  return {
    pid: p.id,
    code: r.code,
    ver: r.ver || 1,
    phase: r.phase,
    you: i,
    host: r.ps.findIndex(x => x.id === r.host),
    theme: r.theme,
    themes: Object.keys(THEMES),
    round: r.round,
    rounds: r.rounds,
    slots: nSlots,
    budget: budgetOf(r),
    lot: r.phase === 'auction' ? { n: r.idx + 1, of: r.items.length, name: r.items[r.idx] } : null,
    bid: r.bid,
    lead: r.lead,
    turn: r.intro ? -1 : r.turn,
    cap: cap(r, p),
    auctionRounds,
    auctionRound: stageIdx,
    roundIntro: r.phase === 'auction' && r.intro
      ? { round: r.intro.stage, remainingMs: Math.max(0, r.intro.until - now), durationMs: ROUND_INTRO_MS }
      : null,
    sold: r.sold,
    soldElapsedMs: r.sold && r.soldAt ? Math.max(0, now - r.soldAt) : 0,
    soldDurationMs: LOT_SOLD_DELAY_MS,
    rv: r.rv,
    players: r.ps.map((x, k) => ({
      name: hideNames && k !== i ? ((r.aliases && r.aliases[k]) || `Bidder ${k + 1}`) : x.name,
      money: x.money,
      slots: maskFootballSlots && k !== i ? x.slots.map(() => ({ t: '', p: 0 })) : x.slots,
      pitch: football && !(hideNames && k !== i) ? normalizePitch(x.pitch, x.slots.length, nSlots) : undefined,
      formation: football && !(hideNames && k !== i) ? formationOf(x.formation) : undefined,
      pts: x.pts,
      on: isOn(x, now),
      reconnecting: !isOn(x, now) && !x.dropped && now - (x.lastSeen || 0) <= grace,
      voted: x.vote >= 0,
      passed: r.pass.includes(k),
    })),
    myVote: p.vote,
    votes: showVotes ? r.votes : null,
    gain: showVotes ? r.gain : null,
    aiVote: showVotes && typeof r.aiVote === 'number' ? r.aiVote : -1,
    aiReason: showVotes ? r.aiReason || '' : '',
    aiModel: showVotes ? r.aiModel || '' : '',
  };
}

function canBid(r, i) {
  const p = r.ps[i];
  return left(r, p) > 0 && !r.pass.includes(i) && cap(r, p) > r.bid && i !== r.lead;
}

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
  r.log = r.log || [];
  r.log[r.idx] = { w: r.lead, price: r.lead >= 0 ? r.bid : 0 };
  if (r.lead >= 0) {
    const p = r.ps[r.lead];
    p.money -= r.bid;
    p.slots.push({ t: r.items[r.idx], p: r.bid });
    if (isFootball(r.theme)) p.pitch = placePickOnPitch(p.pitch, p.slots, p.slots.length - 1, p.formation);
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
  if (r.ps.every(p => !left(r, p)) || r.idx >= r.items.length) return finish(r);
  Object.assign(r, {
    bid: 0,
    lead: -1,
    pass: [],
    turn: (r.idx + r.ps.length - 1) % r.ps.length,
  });
  const stageStart = (r.stages || []).findIndex(st => st.from === r.idx);
  if (stageStart >= 0) {
    // A new auction round: pause so everyone can see its pool first.
    r.intro = { stage: stageStart, until: now + ROUND_INTRO_MS };
    return;
  }
  advanceTurn(r, now);
}

function endIntro(r, now) {
  r.intro = null;
  advanceTurn(r, now);
}

function finish(r) {
  const pool = shuffle([...r.pool, ...r.items.slice(r.idx)]);
  const football = isFootball(r.theme);
  for (const p of r.ps) {
    while (left(r, p) > 0 && pool.length) {
      p.slots.push({ t: pool.pop(), p: 0 });
      if (football) p.pitch = placePickOnPitch(p.pitch, p.slots, p.slots.length - 1, p.formation);
    }
  }
  // Skip one-by-one reveal and proceed straight to voting
  Object.assign(r, { phase: 'vote', rv: 0, sold: null, soldAt: 0, soldDeadline: 0, turn: -1, intro: null });
}

function begin(r, now) {
  const startMoney = budgetOf(r);
  const nSlots = slotsOf(r);
  const football = isFootball(r.theme);
  const aliases = shuffle(r.ps.map((_, idx) => `Bidder ${idx + 1}`));
  r.ps.forEach(p => {
    p.money = startMoney;
    p.slots = [];
    p.pitch = football ? defaultPitch(nSlots) : [];
    p.formation = formationOf(p.formation);
    p.vote = -1;
  });
  const list = THEMES[r.theme] || THEMES[Object.keys(THEMES)[0]];
  const rounds = football ? footballAuctionRounds(list, shuffle) : { items: shuffle(list), stages: [] };
  Object.assign(r, {
    aliases,
    items: rounds.items,
    stages: rounds.stages,
    log: [],
    intro: null,
    pool: [],
    idx: -1,
    phase: 'auction',
    votes: null,
    gain: null,
    aiVote: -1,
    aiReason: '',
    aiModel: '',
  });
  nextLot(r, now);
}

function tally(r, aiVerdict) {
  const v = r.ps.map(() => 0);
  r.ps.forEach(p => {
    if (p.vote >= 0) v[p.vote]++;
  });
  const ai = aiVerdict || smartLocalJudge(r);
  const aiPick = ai && Number.isInteger(ai.pick) && ai.pick >= 0 && ai.pick < v.length ? ai.pick : -1;
  if (aiPick >= 0) v[aiPick]++;
  const top = Math.max(...v);
  const second = Math.max(0, ...v.filter(x => x < top));
  r.gain = v.map(x => (top === 0 ? 0 : x === top ? 3 : x === second && second > 0 ? 1 : 0));
  r.ps.forEach((p, i) => (p.pts += r.gain[i]));
  r.votes = v;
  r.aiVote = aiPick;
  r.aiReason = ai?.reason || '';
  r.aiModel = ai?.model || '';
  r.phase = 'results';
}

const allVoted = r => r.ps.every(p => p.dropped || p.vote >= 0);

function finalizeDrop(r, p, now, opts) {
  if (!r.ps.includes(p) || isOn(p, now)) return false;
  const online = r.ps.filter(x => isOn(x, now));
  if (!online.length) return false;
  p.dropped = true;
  const idx = r.ps.indexOf(p);
  if (r.host === p.id) r.host = online[0].id;
  if (r.phase === 'lobby') {
    // Keep disconnected seats in the lobby so players who closed the tab can still reconnect.
    return true;
  }
  if (r.phase === 'auction' && !r.sold && !r.intro && r.turn === idx) {
    if (!r.pass.includes(idx)) r.pass.push(idx);
    advanceTurn(r, now);
    return true;
  }
  if (r.phase === 'vote' && allVoted(r)) {
    if (!opts?.deferTally) tally(r);
    return true;
  }
  return true;
}

function pollNeedsWrite(r, p, now) {
  if (p.dropped) return true;
  if (now - (p.lastSeen || 0) >= HEARTBEAT_WRITE_MS) return true;
  if (r.phase === 'auction' && r.sold && r.soldDeadline && now >= r.soldDeadline && r.ps.some(x => isOn(x, now))) {
    return true;
  }
  if (r.phase === 'auction' && r.intro && now >= r.intro.until && r.ps.some(x => isOn(x, now))) return true;
  if (r.phase === 'auction' && !r.sold && !r.intro && r.turn >= 0) {
    const cur = r.ps[r.turn];
    if (cur && isSettledOffline(r, cur, now)) return true;
  }
  const g = graceMs(r);
  for (const x of r.ps) {
    if (!x.dropped && !isOn(x, now) && now - (x.lastSeen || 0) > g) return true;
  }
  return false;
}

function step(r, now, opts) {
  let changed = false;
  for (const p of [...r.ps]) {
    if (p.dropped || isOn(p, now)) continue;
    if (now - (p.lastSeen || 0) > graceMs(r)) {
      if (finalizeDrop(r, p, now, opts)) changed = true;
    }
  }
  if (
    r.phase === 'auction' && r.sold && r.soldDeadline &&
    now >= r.soldDeadline && r.ps.some(p => isOn(p, now))
  ) {
    nextLot(r, now);
    changed = true;
  }
  if (r.phase === 'auction' && r.intro && now >= r.intro.until && r.ps.some(p => isOn(p, now))) {
    endIntro(r, now);
    changed = true;
  }
  if (r.phase === 'auction' && !r.sold && !r.intro && r.turn >= 0) {
    const p = r.ps[r.turn];
    if (p && isSettledOffline(r, p, now)) {
      if (!r.pass.includes(r.turn)) r.pass.push(r.turn);
      advanceTurn(r, now);
      changed = true;
    }
  }
  if (changed) bump(r);
  r.updatedAt = now;
  return changed;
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

function explicitLeave(r, p, now) {
  const idx = r.ps.indexOf(p);
  if (idx < 0) return;
  p.dropped = true;
  bump(r);
  if (r.phase === 'lobby') {
    r.ps.splice(idx, 1);
    if (!r.ps.length) return 'delete';
    const online = r.ps.filter(x => isOn(x, now));
    if (r.host === p.id) r.host = (online[0] || r.ps[0]).id;
    return;
  }
  const online = r.ps.filter(x => isOn(x, now));
  if (!online.length) return;
  if (r.host === p.id) r.host = online[0].id;
  if (r.phase === 'auction' && !r.sold && !r.intro && r.turn === idx) {
    if (!r.pass.includes(idx)) r.pass.push(idx);
    return advanceTurn(r, now);
  }
  if (r.phase === 'vote' && allVoted(r)) {
    return tally(r);
  }
}

function act(r, p, m, now, opts) {
  const i = r.ps.indexOf(p);
  if (i < 0) return null;
  const host = r.host === p.id;
  const auction = r.phase === 'auction' && !r.sold && !r.intro;
  switch (m.t) {
    case 'theme':
      if (host && r.phase === 'lobby' && THEMES[m.v]) {
        r.theme = m.v;
        r.slots = defaultSlotsFor(m.v);
        const startMoney = budgetOf(r);
        r.ps.forEach(x => {
          x.money = startMoney;
          x.pitch = [];
          x.formation = '4-3-3';
        });
        bump(r);
      }
      break;
    case 'rounds':
      if (host && r.phase === 'lobby' && [1, 3, 5].includes(m.v)) { r.rounds = m.v; bump(r); }
      break;
    case 'formation':
      // Managers can change shape any time until the votes are counted.
      if (isFootball(r.theme) && ['lobby', 'auction', 'vote'].includes(r.phase)) {
        const f = String(m.v || '');
        if (FORMATION_NAMES.includes(f)) {
          p.formation = f;
          if (p.slots.length) p.pitch = arrangeForFormation(p.pitch, p.slots, f, slotsOf(r));
          bump(r);
        }
      }
      break;
    case 'swap': {
      if (!['auction', 'vote'].includes(r.phase) || !isFootball(r.theme)) return null;
      const a = Number(m.v && m.v.a);
      const b = Number(m.v && m.v.b);
      const next = swapPitchSlots(p.pitch, p.slots.length, a, b, slotsOf(r));
      if (next) {
        p.pitch = next;
        bump(r);
      }
      return null;
    }
    case 'sell': {
      if (r.phase !== 'auction') return null;
      if (!r.sold && r.lead === i) return 'Cannot sell while holding the highest bid on the current lot.';
      const slotIdx = Number(m.v);
      if (!Number.isInteger(slotIdx) || slotIdx < 0 || slotIdx >= p.slots.length) return null;
      const [removed] = p.slots.splice(slotIdx, 1);
      p.money += Math.floor((removed.p || 0) / 2);
      if (removed.t) r.pool.push(removed.t);
      if (isFootball(r.theme)) {
        p.pitch = removePickFromPitch(p.pitch, slotIdx, slotsOf(r));
      }
      if (!r.sold && !r.intro && r.turn === i && !canBid(r, i)) {
        advanceTurn(r, now);
      }
      bump(r);
      return null;
    }
    case 'kick': {
      if (!host || r.phase !== 'lobby') return null;
      const targetIdx = Number(m.v);
      const target = r.ps[targetIdx];
      if (!target || target.id === p.id) return null;
      r.kicked = r.kicked || {};
      r.kicked[target.id] = true;
      r.ps.splice(targetIdx, 1);
      bump(r);
      break;
    }
    case 'start': {
      if (!host || r.phase !== 'lobby') return null;
      if (r.ps.some(x => !isOn(x, now))) return 'Wait for disconnected players to reconnect, or remove them.';
      if (r.ps.length < 3) return 'You need at least 3 players to start.';
      const list = THEMES[r.theme] || THEMES[Object.keys(THEMES)[0]];
      const slots = slotsOf(r);
      if (list.length < r.ps.length * slots) {
        return isFootball(r.theme)
          ? `${r.theme} has ${list.length} popular stars (supports up to ${Math.floor(list.length / slots)} managers with XI + Bench).`
          : `${r.theme} has ${list.length} items — pick Football players or Mixed collection, or switch to 4 picks for ${r.ps.length} players.`;
      }
      r.round = 1;
      r.ps.forEach(x => (x.pts = 0));
      begin(r, now);
      bump(r);
      return null;
    }
    case 'bid': {
      if (!auction || r.turn !== i) return null;
      const a = Math.floor(Number(m.v));
      if (!Number.isFinite(a) || !(a > r.bid && a <= cap(r, p))) return 'That bid is not allowed.';
      r.bid = a;
      r.lead = i;
      advanceTurn(r, now);
      bump(r);
      return null;
    }
    case 'pass':
      if (auction && left(r, p) > 0 && !r.pass.includes(i) && i !== r.lead) {
        r.pass.push(i);
        if (r.turn === i) advanceTurn(r, now);
        bump(r);
        return null;
      }
      break;
    case 'skip':
      if (host && auction && r.turn >= 0) {
        if (!r.pass.includes(r.turn)) r.pass.push(r.turn);
        advanceTurn(r, now);
        bump(r);
        return null;
      }
      break;
    case 'next':
      if (!host) return null;
      if (r.phase === 'auction' && r.sold) {
        nextLot(r, now);
        bump(r);
        return null;
      }
      if (r.phase === 'auction' && r.intro) {
        endIntro(r, now);
        bump(r);
        return null;
      }
      if (r.phase === 'reveal') {
        r.phase = 'vote';
        bump(r);
      } else if (r.phase === 'results') {
        if (r.round < r.rounds) {
          r.round++;
          begin(r, now);
          bump(r);
          return null;
        }
        r.phase = 'final';
        bump(r);
      }
      break;
    case 'vote':
      if (r.phase !== 'vote' || !Number.isInteger(m.v) || m.v === i || !r.ps[m.v]) return null;
      p.vote = m.v;
      if (allVoted(r) && !opts?.deferTally) tally(r);
      bump(r);
      return null;
    case 'again':
      if (host && r.phase === 'final') {
        r.ps = r.ps.filter(x => !x.dropped);
        r.phase = 'lobby';
        r.round = 1;
        r.sold = null;
        r.soldAt = 0;
        r.soldDeadline = 0;
        r.aiVote = -1;
        r.aiReason = '';
        r.aiModel = '';
        r.ps.forEach(x => {
          x.pts = 0;
          x.money = budgetOf(r);
          x.slots = [];
          x.pitch = [];
          x.vote = -1;
        });
        bump(r);
      }
      break;
  }
  return null;
}

module.exports = {
  THEMES,
  LOT_SOLD_DELAY_MS,
  ROUND_INTRO_MS,
  ONLINE_MS,
  HEARTBEAT_WRITE_MS,
  LOBBY_GRACE_MS,
  GAME_GRACE_MS,
  uid,
  newCode,
  slotsOf,
  budgetOf,
  newPlayer,
  newRoom,
  uniqueName,
  view,
  step,
  pollNeedsWrite,
  act,
  tally,
  allVoted,
  explicitLeave,
  isOn,
  isSettledOffline,
  graceMs,
  bump,
};
