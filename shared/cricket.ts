import catalog from '../shared/catalog.json';

export interface CricketMeta {
  pos: string;
  ovr: number;
  tier: number;
  group: 'WK' | 'BAT' | 'AR' | 'BOWL';
}

export const CRICKET_THEME = 'Cricket players';
export const XI_COUNT = 11;
export const BENCH_COUNT = 3;
export const CRICKET_SQUAD_SIZE = XI_COUNT + BENCH_COUNT;
export const CRICKET_BUDGET = 120;

const RAW_RATINGS = (
  catalog as { cricketRatings?: Record<string, { pos: string; ovr: number; tier: number }> }
).cricketRatings || {};

export function isCricketTheme(theme?: string): boolean {
  return theme === CRICKET_THEME;
}

export function roleGroup(pos: string): 'WK' | 'BAT' | 'AR' | 'BOWL' {
  if (pos === 'WK') return 'WK';
  if (pos === 'AR') return 'AR';
  if (pos === 'BOWL') return 'BOWL';
  return 'BAT';
}

export function cricketMeta(name: string): CricketMeta {
  const m = RAW_RATINGS[name];
  if (m) return { pos: m.pos, ovr: m.ovr, tier: m.tier || 2, group: roleGroup(m.pos) };
  return { pos: 'BAT', ovr: 84, tier: 3, group: 'BAT' };
}
