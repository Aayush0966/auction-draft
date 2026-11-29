// Shared Football Squad helpers (11-a-side formations, popularity ordering, pitch slotting).
'use strict';

const catalog = require('../shared/catalog.json');

const FOOTBALL_THEME = 'Football players';
const DEFAULT_FORMATION = '4-3-3';
const XI_SIZE = 11;
const BENCH_SIZE = 3;
const FOOTBALL_SQUAD_SIZE = XI_SIZE + BENCH_SIZE;
const FORMATIONS = catalog.footballFormations || {};
const RATINGS = catalog.footballRatings || {};
const FORMATION_NAMES = Object.keys(FORMATIONS);
// Auction rounds, in the order they are played: legends, today's
// superstars, then everyone else ("squad" has an empty list on purpose).
const STAGES = catalog.footballStages || [];

const isFootball = theme => theme === FOOTBALL_THEME;

function roleGroup(pos) {
  if (pos === 'GK') return 'GK';
  if (pos === 'LB' || pos === 'CB' || pos === 'RB' || pos === 'LCB' || pos === 'RCB' || pos === 'CCB') return 'DEF';
  if (pos === 'LW' || pos === 'ST' || pos === 'RW' || pos === 'LST' || pos === 'RST' || pos === 'LAM' || pos === 'RAM') return 'FWD';
  return 'MID';
}

function playerMeta(name) {
  const m = RATINGS[name];
  if (m) return { pos: m.pos, ovr: m.ovr, tier: m.tier || 2, group: roleGroup(m.pos) };
  return { pos: 'CM', ovr: 86, tier: 3, group: 'MID' };
}

function orderedFootballList(list, shuffleFn) {
  const t1 = [];
  const t2 = [];
  const t3 = [];
  for (const name of list) {
    const tier = playerMeta(name).tier;
    if (tier === 1) t1.push(name);
    else if (tier === 2) t2.push(name);
    else t3.push(name);
  }
  return [...shuffleFn(t1), ...shuffleFn(t2), ...shuffleFn(t3)];
}

const stageKeyOf = name => {
  const hit = STAGES.find(st => (st.players || []).includes(name));
  return hit ? hit.key : (STAGES[STAGES.length - 1] || {}).key;
};

/**
 * Split the football list into auction rounds (legends, superstars, squad
 * players), shuffled inside each round. Returns the flat lot order plus
 * each round's [from, to) range in that order. Rounds with no players drop out.
 */
function footballAuctionRounds(list, shuffleFn) {
  const items = [];
  const stages = [];
  for (const st of STAGES) {
    const inStage = list.filter(name => stageKeyOf(name) === st.key);
    if (!inStage.length) continue;
    stages.push({ key: st.key, name: st.name, blurb: st.blurb || '', from: items.length, to: items.length + inStage.length });
    items.push(...shuffleFn(inStage));
  }
  return { items, stages };
}

/** How well a player's natural position fits a formation spot. */
function slotChemistry(playerPos, node) {
  const pl = String(playerPos || '').toUpperCase();
  const label = String(node.label || '').toUpperCase();
  if (pl === label || pl === label.replace(/^[LRC]/, '')) return 'exact';
  if (roleGroup(pl) === node.group) return 'line';
  return 'out';
}

/**
 * Re-seat the current Starting XI for a new formation so everyone lands in
 * their best spot (natural position, then same line, keepers in goal).
 * The bench and who starts stay as they were.
 */
function arrangeForFormation(pitch, slots, formationName, size = FOOTBALL_SQUAD_SIZE) {
  const tpl = FORMATIONS[formationOf(formationName)] || [];
  const xi = Math.min(size, tpl.length || XI_SIZE);
  const arr = normalizePitch(pitch, slots.length, size);
  const starters = arr.slice(0, xi).filter(v => v >= 0);
  const out = arr.slice();
  for (let i = 0; i < xi; i++) out[i] = -1;
  const score = (slotIdx, node) => {
    const meta = playerMeta(slots[slotIdx] && slots[slotIdx].t);
    if ((meta.pos === 'GK') !== (node.group === 'GK')) return -10;
    const chem = slotChemistry(meta.pos, node);
    return chem === 'exact' ? 3 : chem === 'line' ? 2 : 0;
  };
  const pairs = [];
  for (const s of starters) for (let n = 0; n < xi; n++) pairs.push([score(s, tpl[n]), playerMeta(slots[s] && slots[s].t).ovr, s, n]);
  pairs.sort((a, b) => b[0] - a[0] || b[1] - a[1] || a[3] - b[3]);
  const placed = new Set();
  for (const [, , s, n] of pairs) {
    if (placed.has(s) || out[n] !== -1) continue;
    out[n] = s;
    placed.add(s);
  }
  return out;
}

function defaultPitch(len = FOOTBALL_SQUAD_SIZE) {
  return Array.from({ length: len }, () => -1);
}

function formationOf(name) {
  return FORMATIONS[name] ? name : DEFAULT_FORMATION;
}

function normalizePitch(pitch, slotsCount, size = FOOTBALL_SQUAD_SIZE) {
  const out = Array.isArray(pitch) ? pitch.slice(0, size) : [];
  while (out.length < size) out.push(-1);
  const seen = new Set();
  for (let i = 0; i < size; i++) {
    const idx = Number(out[i]);
    if (!Number.isInteger(idx) || idx < 0 || idx >= slotsCount || seen.has(idx)) out[i] = -1;
    else seen.add(idx);
  }
  for (let s = 0; s < slotsCount; s++) {
    if (seen.has(s)) continue;
    const empty = out.indexOf(-1);
    if (empty >= 0) {
      out[empty] = s;
      seen.add(s);
    }
  }
  return out;
}

/** Place a newly acquired footballer into their best open natural XI slot or bench. */
function placePickOnPitch(pitch, slots, newSlotIdx, formationName, totalSize = FOOTBALL_SQUAD_SIZE) {
  const tpl = FORMATIONS[formationOf(formationName)] || [];
  const xiSize = Math.min(totalSize, tpl.length || XI_SIZE);
  const arr = normalizePitch(pitch, newSlotIdx, totalSize);
  const meta = playerMeta(slots[newSlotIdx]?.t);

  // 1. Exact position label match on Starting XI (0..10)
  let target = -1;
  for (let i = 0; i < xiSize; i++) {
    if (arr[i] !== -1 || !tpl[i]) continue;
    const cleanSlot = tpl[i].label.replace(/^[LRC]/, '');
    if (cleanSlot === meta.pos.replace(/^[LRC]/, '') && (tpl[i].label === meta.pos || meta.pos === 'CB' || meta.pos === 'CM' || meta.pos === 'CDM')) {
      target = i;
      break;
    }
  }
  // 2. Same line group match on Starting XI (FWD / MID / DEF / GK)
  if (target < 0) {
    for (let i = 0; i < xiSize; i++) {
      if (arr[i] === -1 && tpl[i] && tpl[i].group === meta.group) {
        target = i;
        break;
      }
    }
  }
  // 3. Open outfield XI slot before GK XI slot
  if (target < 0) {
    for (let i = 0; i < xiSize; i++) {
      if (arr[i] === -1 && tpl[i] && tpl[i].group !== 'GK') {
        target = i;
        break;
      }
    }
  }
  // 4. Open GK XI slot or first open bench slot (11..13)
  if (target < 0) {
    target = arr.indexOf(-1);
  }
  if (target >= 0) arr[target] = newSlotIdx;
  return arr;
}

/** Update pitch/bench indices cleanly when selling/removing a pick from `slots`. */
function removePickFromPitch(pitch, removedSlotIdx, size = FOOTBALL_SQUAD_SIZE) {
  const out = Array.isArray(pitch) ? pitch.slice(0, size) : [];
  while (out.length < size) out.push(-1);
  return out.map(v => {
    const idx = Number(v);
    if (!Number.isInteger(idx) || idx < 0 || idx === removedSlotIdx) return -1;
    return idx > removedSlotIdx ? idx - 1 : idx;
  });
}

function swapPitchSlots(pitch, slotsCount, a, b, size = FOOTBALL_SQUAD_SIZE) {
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a >= size || b >= size || a === b) {
    return null;
  }
  const arr = normalizePitch(pitch, slotsCount, size);
  [arr[a], arr[b]] = [arr[b], arr[a]];
  return arr;
}

module.exports = {
  FOOTBALL_THEME,
  DEFAULT_FORMATION,
  XI_SIZE,
  BENCH_SIZE,
  FOOTBALL_SQUAD_SIZE,
  FORMATIONS,
  FORMATION_NAMES,
  STAGES,
  isFootball,
  footballAuctionRounds,
  slotChemistry,
  arrangeForFormation,
  roleGroup,
  playerMeta,
  orderedFootballList,
  defaultPitch,
  formationOf,
  normalizePitch,
  placePickOnPitch,
  removePickFromPitch,
  swapPitchSlots,
};
