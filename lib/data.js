'use strict';

const { loadManifest, buildThemes } = require('./images');

module.exports = { THEMES: buildThemes(loadManifest()) };
