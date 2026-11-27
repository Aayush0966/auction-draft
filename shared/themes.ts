import catalog from './catalog.json';
import { collections } from './collections';

const mixed = collections.flatMap(c => c.lots.map(lot => lot.name));

export const THEMES: Record<string, string[]> = {
  'Mixed collection': mixed,
  ...catalog.themes,
};
