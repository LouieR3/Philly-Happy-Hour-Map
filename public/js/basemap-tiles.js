// ─── Shared basemap tile provider ───────────────────────────────────────────
// CARTO's free basemaps.cartocdn.com tiles started requiring an API key we
// don't have, which broke every map (tiles rendered as "API KEY REQUIRED"
// watermarks). This swaps in free, no-key sources.
//
// Two tiers, because no single free no-key style has everything:
//   zoom <= 16  Esri "Canvas" Light/Dark Gray: clean, matches the site's themes.
//               Esri only renders these natively up to zoom 16 (beyond that the
//               server returns a "no data" placeholder), so Leaflet would just
//               stretch them into a blur.
//   zoom 17-19  OpenStreetMap standard tiles: real street-level detail. Its
//               colours are different, so a CSS filter greys it (and inverts it
//               for dark mode) to sit alongside the gray canvas. OSM's strong road
//               outlines survive inversion; Esri's World Street Map, also real
//               through zoom 19, did not (roads vanished into the land).
//
// OSM's tile servers are community-run: fine for a site this size, but if traffic
// grows, swap DETAIL_URL for a keyed provider (MapTiler, Stadia) or self-host.
//
// Esri splits the gray style into a "Base" and a transparent "Reference" (labels)
// layer. MappyBasemap.create() bundles everything into one object so every map can
// keep treating "the basemap" as a single thing to add/remove.
//
// Usage:
//   var bm = MappyBasemap.create(map, 'dark');   // or 'light'
//   ...
//   bm.remove();
//   bm = MappyBasemap.create(map, 'light');
(function (global) {
  var ATTRIBUTION = 'Esri, HERE, Garmin, &copy; OpenStreetMap contributors, and the GIS user community';

  var CANVAS_NATIVE_MAX = 16;   // last zoom with real Gray Canvas tiles
  var DETAIL_MIN = 17, DETAIL_MAX = 19; // OSM is real through 19 (zoom 20 returns an error)
  var DETAIL_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

  function canvasUrl(style, layer) {
    var cap = style === 'dark' ? 'Dark' : 'Light';
    return 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_' +
      cap + '_Gray_' + layer + '/MapServer/tile/{z}/{y}/{x}';
  }

  // Injected once so pages don't each need extra CSS for the detail tiles.
  function injectCss() {
    if (document.getElementById('mappy-basemap-css')) return;
    var s = document.createElement('style');
    s.id = 'mappy-basemap-css';
    s.textContent =
      '.mappy-detail-dark{filter:invert(1) grayscale(1) brightness(.98) contrast(1.12);}' +
      '.mappy-detail-light{filter:grayscale(1) brightness(1.06) contrast(.92);}';
    document.head.appendChild(s);
  }

  function create(map, style) {
    injectCss();
    // The Gray base stays visible past zoom 16 (stretched) underneath the detail
    // layer, so there is no blank flash while detail tiles load, and it is the
    // graceful fallback if they fail to load.
    var base = L.tileLayer(canvasUrl(style, 'Base'), {
      attribution: ATTRIBUTION, maxZoom: DETAIL_MAX, maxNativeZoom: CANVAS_NATIVE_MAX,
    }).addTo(map);
    // Labels are a transparent overlay: stretched they'd smear, and the detail
    // tiles carry their own street names, so hide them once the detail layer takes over.
    var labels = L.tileLayer(canvasUrl(style, 'Reference'), {
      maxZoom: CANVAS_NATIVE_MAX, pane: base.options.pane,
    }).addTo(map);
    var detail = L.tileLayer(DETAIL_URL, {
      minZoom: DETAIL_MIN, maxZoom: DETAIL_MAX, className: 'mappy-detail-' + style,
    }).addTo(map);
    return {
      style: style,
      base: base,
      labels: labels,
      detail: detail,
      // Detail first. Left alone for a moment it says "zoom 17 at least", and Leaflet zoomed the whole map in
      // every time somebody switched light and dark (2026-12-24).
      remove: function () { map.removeLayer(detail); map.removeLayer(labels); map.removeLayer(base); },
    };
  }

  global.MappyBasemap = { create: create, ATTRIBUTION: ATTRIBUTION };
})(window);
