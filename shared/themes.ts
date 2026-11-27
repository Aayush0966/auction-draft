import catalog from './catalog.json';
import { collections } from './collections';

const mixed = collections.flatMap(c => c.lots.map(lot => lot.name));

export const THEMES: Record<string, string[]> = {
  'Mixed collection': mixed,
  ...catalog.themes,
};

/**
 * Small, clear one-line description for every item in every theme,
 * keyed by theme name, then item name (see `itemDescriptions` in catalog.json).
 * Collection lots carry their description on the lot itself.
 */
export const ITEM_DESCRIPTIONS: Record<string, Record<string, string>> =
  (catalog as { itemDescriptions?: Record<string, Record<string, string>> }).itemDescriptions || {};

export function descriptionForItem(name: string, theme?: string): string {
  if (theme && ITEM_DESCRIPTIONS[theme]?.[name]) return ITEM_DESCRIPTIONS[theme][name];
  for (const byItem of Object.values(ITEM_DESCRIPTIONS)) {
    if (byItem[name]) return byItem[name];
  }
  for (const c of collections) {
    const lot = c.lots.find(l => l.name === name);
    if (lot?.description) return lot.description;
  }
  return '';
}
