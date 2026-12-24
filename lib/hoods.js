// Neighborhood of a point, from the same outlines the maps draw. Read once, at start.
const fs = require('fs');
const path = require('path');
const { areaFinder } = require('../public/js/app/data.js');

module.exports = areaFinder(JSON.parse(fs.readFileSync(path.join(__dirname, '../public/assets/philadelphia-neighborhoods.geojson'), 'utf8')));
