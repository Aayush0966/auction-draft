'use strict';

const { loadManifest, buildThemes, lookupPhoto } = require('./images');
const CATALOG = require('../shared/catalog.json');

const manifest = loadManifest();
const THEMES = buildThemes(manifest);
const hasPhoto = (name, theme) => Boolean(lookupPhoto(manifest, name, theme));

/** Small, clear one-line descriptions, keyed by theme/category, then item name. */
const DESCRIPTIONS = CATALOG.itemDescriptions || {};

function descriptionFor(name, theme) {
  if (theme && DESCRIPTIONS[theme] && DESCRIPTIONS[theme][name]) return DESCRIPTIONS[theme][name];
  for (const byItem of Object.values(DESCRIPTIONS)) {
    if (byItem[name]) return byItem[name];
  }
  for (const col of CATALOG.collections || []) {
    const lot = (col.lots || []).find(l => l.name === name);
    if (lot && lot.description) return lot.description;
  }
  return '';
}

module.exports = { THEMES, manifest, hasPhoto, DESCRIPTIONS, descriptionFor };
