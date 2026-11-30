'use strict';

// Validation + reference geometry for the "Draw Philly" neighborhood game.
//
// Players trace where they think a neighborhood (scored against the official
// map) or a looser "vibes" area starts and ends. Anyone can submit, signed in or
// not, so this module is the gatekeeper: it rejects anything malformed, absurdly
// tiny/huge, self-crossing, or nowhere near the area it claims to be.
//
// Limits live in public/assets/draw-config.json and the geometry helpers in
// public/js/drawing-geometry.js; the page loads the same two files, so what the
// page checks and what this module enforces cannot drift apart.

const fs = require('fs');
const G = require('../public/js/drawing-geometry.js');

const { KX, KY, ringAreaM2, ringCentroid, multiPolygonStats, ringSelfIntersects, segmentsIntersect, distM } = G;

// Reference data: official neighborhood areas/centroids, the larger GENERAL_AREA
// groups, and the vibe areas from draw-config.json. Maps (not plain objects) so
// user-supplied keys like "__proto__" can never collide with anything.
function buildIndex({ geojsonPath, configPath }) {
  const gj = JSON.parse(fs.readFileSync(geojsonPath, 'utf8'));
  const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));

  const official = new Map();
  const groupAcc = new Map();
  for (const f of gj.features) {
    const name = f.properties && f.properties.LISTNAME;
    if (!name || !f.geometry) continue;
    const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
    const st = multiPolygonStats(polys);
    const group = f.properties.GENERAL_AREA || null;
    official.set(name, { area_m2: st.area_m2, centroid: st.centroid, group });
    if (group) {
      const g = groupAcc.get(group) || { area_m2: 0, wx: 0, wy: 0 };
      g.area_m2 += st.area_m2; g.wx += st.centroid[0] * st.area_m2; g.wy += st.centroid[1] * st.area_m2;
      groupAcc.set(group, g);
    }
  }
  const groups = new Map();
  groupAcc.forEach((g, name) => groups.set(name, { area_m2: g.area_m2, centroid: [g.wx / g.area_m2, g.wy / g.area_m2] }));

  const vibes = new Map();
  for (const v of cfg.vibeAreas) {
    let ref = null;
    if (Array.isArray(v.groups) && v.groups.length) {
      let area = 0, wx = 0, wy = 0;
      for (const gName of v.groups) {
        const g = groups.get(gName);
        if (!g) continue;
        area += g.area_m2; wx += g.centroid[0] * g.area_m2; wy += g.centroid[1] * g.area_m2;
      }
      if (area > 0) ref = { area_m2: area, centroid: [wx / area, wy / area] };
    }
    vibes.set(v.id, { id: v.id, label: v.label, ref });
  }
  return { limits: cfg.limits, official, groups, vibes };
}

function isKnownArea(index, mode, key) {
  if (!index || typeof key !== 'string') return false;
  if (mode === 'official') return index.official.has(key);
  if (mode === 'vibe') return index.vibes.has(key);
  return false;
}

function fail(code, error) { return { ok: false, code, error }; }

const PLAYER_KEY_RE = /^[A-Za-z0-9-]{16,64}$/;

// Returns { ok: true, mode, area_key, player_key, geometry, area_m2, vertices }
// or { ok: false, code, error } where `error` is safe to show to the player.
function validateSubmission(body, index) {
  if (!index) return fail('unavailable', 'The drawing game is not available right now.');
  if (!body || typeof body !== 'object') return fail('bad_request', 'Invalid request.');
  const L = index.limits;
  const { mode, area_key, player_key, geometry } = body;

  if (mode !== 'official' && mode !== 'vibe') return fail('bad_mode', 'Unknown game mode.');
  if (typeof area_key !== 'string' || area_key.length > 120 || !isKnownArea(index, mode, area_key)) {
    return fail('bad_area', 'Unknown area.');
  }
  if (typeof player_key !== 'string' || !PLAYER_KEY_RE.test(player_key)) {
    return fail('bad_player', 'Missing or invalid player id.');
  }

  if (!geometry || geometry.type !== 'Polygon' || !Array.isArray(geometry.coordinates) || geometry.coordinates.length !== 1) {
    return fail('bad_geometry', 'Outline must be a single polygon.');
  }
  const ringIn = geometry.coordinates[0];
  if (!Array.isArray(ringIn) || ringIn.length < L.minRingPoints || ringIn.length > L.maxRingPoints) {
    return fail('bad_geometry', 'Outline has too few or too many points.');
  }
  const B = L.bbox;
  const ring = [];
  for (const p of ringIn) {
    if (!Array.isArray(p) || p.length !== 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
      return fail('bad_geometry', 'Outline contains an invalid point.');
    }
    if (p[0] < B.minLng || p[0] > B.maxLng || p[1] < B.minLat || p[1] > B.maxLat) {
      return fail('out_of_city', 'Outline must stay inside Philadelphia.');
    }
    const q = [Math.round(p[0] * 1e6) / 1e6, Math.round(p[1] * 1e6) / 1e6];
    // Rounding can collapse neighbouring vertices into identical points; those
    // zero-length edges would make the two edges beside them look like they cross.
    const prev = ring[ring.length - 1];
    if (!prev || prev[0] !== q[0] || prev[1] !== q[1]) ring.push(q);
  }
  if (ring.length < L.minRingPoints) return fail('bad_geometry', 'Outline has too few or too many points.');
  const first = ring[0], last = ring[ring.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) return fail('bad_geometry', 'Outline must be closed.');

  // A shape can never be bigger than its bounding box, so a tiny box is "too
  // small" outright. Checking this first also keeps microscopic outlines (whose
  // rounded vertices collapse into near-duplicates) from being misreported as
  // self-crossing.
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of ring) {
    minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]);
    minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]);
  }
  if ((maxX - minX) * KX * (maxY - minY) * KY < L.minAreaM2) {
    return fail('too_small', 'That outline is too small. Zoom in and trace the whole area.');
  }

  if (ringSelfIntersects(ring)) return fail('self_intersect', 'The outline crosses itself.');

  const area = ringAreaM2(ring);
  if (area < L.minAreaM2) return fail('too_small', 'That outline is too small. Zoom in and trace the whole area.');

  let ref = null;
  if (mode === 'official') {
    ref = index.official.get(area_key);
    if (area < ref.area_m2 * L.officialMinRatio) return fail('too_small', 'That outline is much smaller than this area really is.');
    if (area > ref.area_m2 * L.officialMaxRatio) return fail('too_big', 'That outline is much larger than this area really is. Try tightening it up.');
  } else {
    if (area > L.vibeMaxAreaM2) return fail('too_big', 'That outline is too big. Try tightening it up.');
    ref = index.vibes.get(area_key).ref; // may be null (no official shape)
  }
  if (ref && distM(ringCentroid(ring), ref.centroid) > L.maxCentroidDistM[mode]) {
    return fail('too_far', 'That is far from where this area actually is, so it will not count toward the crowd map.');
  }

  return {
    ok: true, mode, area_key, player_key,
    geometry: { type: 'Polygon', coordinates: [ring] },
    area_m2: Math.round(area), vertices: ring.length - 1,
  };
}

module.exports = {
  buildIndex, validateSubmission, isKnownArea,
  ringAreaM2, ringCentroid, multiPolygonStats, ringSelfIntersects, segmentsIntersect, distM,
};
