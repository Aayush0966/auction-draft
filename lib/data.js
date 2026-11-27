'use strict';

const { loadManifest, buildThemes, lookupPhoto } = require('./images');

const manifest = loadManifest();
const THEMES = buildThemes(manifest);
const hasPhoto = (name, theme) => Boolean(lookupPhoto(manifest, name, theme));

module.exports = { THEMES, manifest, hasPhoto };
