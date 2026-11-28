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
  isFootball,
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
