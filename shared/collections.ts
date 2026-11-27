import catalog from './catalog.json';

export interface PhotoLot {
  name: string;
  file: string;
  /** Small, clear one-line description of this lot. */
  description?: string;
  url?: string;
}

export interface Collection {
  folder: string;
  title: string;
  icon: string;
  cover: string;
  lots: readonly PhotoLot[];
}

export const collections: readonly Collection[] = catalog.collections;

export function photoUrl(collection: Pick<Collection, 'folder'>, lot: PhotoLot) {
  return lot.url || `images/${collection.folder}/${lot.file}.webp`;
}
