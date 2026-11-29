import catalog from '../shared/catalog.json';

export interface PitchNode {
  label: string;
  group: 'GK' | 'DEF' | 'MID' | 'FWD';
  x: number;
  y: number;
}

export interface FootballMeta {
  pos: string;
  ovr: number;
  tier: number;
  group: 'GK' | 'DEF' | 'MID' | 'FWD';
}

export const FOOTBALL_THEME = 'Football players';
export const DEFAULT_FORMATION = '4-3-3';
export const XI_COUNT = 11;
export const BENCH_COUNT = 3;
export const FOOTBALL_SQUAD_SIZE = XI_COUNT + BENCH_COUNT;
export const FOOTBALL_BUDGET = 120;


const RAW_FORMATIONS = (catalog as { footballFormations?: Record<string, PitchNode[]> }).footballFormations || {};
/** Every formation in the catalog, in catalog order. */
export const FORMATION_NAMES: string[] = Object.keys(RAW_FORMATIONS);

const RAW_RATINGS = (
  catalog as { footballRatings?: Record<string, { pos: string; ovr: number; tier: number }> }
).footballRatings || {};

export function isFootballTheme(theme?: string): boolean {
  return theme === FOOTBALL_THEME;
}

export function roleGroup(pos: string): 'GK' | 'DEF' | 'MID' | 'FWD' {
  if (pos === 'GK') return 'GK';
  if (pos === 'LB' || pos === 'CB' || pos === 'RB' || pos === 'LCB' || pos === 'RCB' || pos === 'CCB') return 'DEF';
  if (pos === 'LW' || pos === 'ST' || pos === 'RW' || pos === 'LST' || pos === 'RST' || pos === 'LAM' || pos === 'RAM') {
    return 'FWD';
  }
  return 'MID';
}

export function footballMeta(name: string): FootballMeta {
  const m = RAW_RATINGS[name];
  if (m) return { pos: m.pos, ovr: m.ovr, tier: m.tier || 2, group: roleGroup(m.pos) };
  return { pos: 'CM', ovr: 86, tier: 3, group: 'MID' };
}

export function getFormationNodes(formation?: string): PitchNode[] {
  return (formation && RAW_FORMATIONS[formation]) || RAW_FORMATIONS[DEFAULT_FORMATION] || [];
}

/** Check position chemistry between a footballer and a formation pitch node. */
export function slotChemistry(playerPos: string, node: PitchNode): 'exact' | 'line' | 'out' {
  const cleanPlayer = playerPos.toUpperCase();
  const cleanSlot = node.label.toUpperCase();
  if (cleanPlayer === cleanSlot || cleanPlayer === cleanSlot.replace(/^[LRC]/, '')) return 'exact';
  if (roleGroup(cleanPlayer) === node.group) return 'line';
  return 'out';
}

export function shortCardName(fullName: string): string {
  const parts = String(fullName || '').trim().split(/\s+/);
  if (parts.length <= 1) return parts[0] || '';
  if (parts[0] === 'Son') return 'Son';
  if (parts.length >= 2 && (parts[1] === 'de' || parts[1] === 'van' || parts[1] === 'Nazário')) {
    return parts.slice(1).join(' ');
  }
  if (parts[parts.length - 1] === 'Jr') return parts[0];
  return parts[parts.length - 1];
}

/** Normalize a 14-slot squad assignment map (11 XI + 3 bench) against `slots.length`. */
export function resolvePitch(pitch: number[] | undefined, slotsLength: number, size = FOOTBALL_SQUAD_SIZE): number[] {
  const out = Array.isArray(pitch) ? pitch.slice(0, size) : [];
  while (out.length < size) out.push(-1);
  const seen = new Set<number>();
  for (let i = 0; i < size; i++) {
    const v = out[i];
    if (!Number.isInteger(v) || v < 0 || v >= slotsLength || seen.has(v)) out[i] = -1;
    else seen.add(v);
  }
  for (let s = 0; s < slotsLength; s++) {
    if (seen.has(s)) continue;
    const empty = out.indexOf(-1);
    if (empty >= 0) {
      out[empty] = s;
      seen.add(s);
    }
  }
  return out;
}

/**
 * Re-seat the Starting XI for a new formation so everyone lands in their
 * best spot (natural position, then same line, keepers in goal). The bench
 * and who starts stay the same. Mirrors arrangeForFormation in lib/football.js.
 */
export function arrangeForFormation(
  pitch: number[] | undefined,
  slots: { t: string }[],
  formation: string,
  size = FOOTBALL_SQUAD_SIZE,
): number[] {
  const tpl = getFormationNodes(formation);
  const xi = Math.min(size, tpl.length || XI_COUNT);
  const arr = resolvePitch(pitch, slots.length, size);
  const starters = arr.slice(0, xi).filter(v => v >= 0);
  const out = arr.slice();
  for (let i = 0; i < xi; i++) out[i] = -1;
  const score = (slotIdx: number, node: PitchNode) => {
    const meta = footballMeta(slots[slotIdx]?.t ?? "");
    if ((meta.pos === 'GK') !== (node.group === 'GK')) return -10;
    const chem = slotChemistry(meta.pos, node);
    return chem === 'exact' ? 3 : chem === 'line' ? 2 : 0;
  };
  const pairs: [number, number, number, number][] = [];
  for (const s of starters) for (let n = 0; n < xi; n++) pairs.push([score(s, tpl[n]), footballMeta(slots[s]?.t ?? "").ovr, s, n]);
  pairs.sort((a, b) => b[0] - a[0] || b[1] - a[1] || a[3] - b[3]);
  const placed = new Set<number>();
  for (const [, , s, n] of pairs) {
    if (placed.has(s) || out[n] !== -1) continue;
    out[n] = s;
    placed.add(s);
  }
  return out;
}
