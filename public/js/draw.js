// ─── Draw Philly ────────────────────────────────────────────────────────────
// Players trace where they think a neighborhood begins and ends.
//   Official mode: scored against the City's neighborhood polygons.
//   Vibes mode:    looser areas (Center City, South Philly...) with no right
//                  answer; they feed the crowd heat map.
// Every submission is stored server-side; the Heat map tab aggregates them.
// Size/sanity limits come from assets/draw-config.json, shared with the server
// (lib/drawing-validation.js), which re-checks everything.
(function () {
  'use strict';

  var API_BASE = window.location.hostname === 'localhost'
    ? 'http://localhost:3000'
    : 'https://philly-happy-hour-map-production.up.railway.app';

  var $ = function (id) { return document.getElementById(id); };
  var app = $('dr-app');
  var sheet = $('dr-sheet');

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function isMobile() { return window.matchMedia('(max-width: 899.98px)').matches; }
  function km2(m2) { return (m2 / 1e6) < 10 ? (m2 / 1e6).toFixed(2) : (m2 / 1e6).toFixed(1); }

  // ── State ─────────────────────────────────────────────────────────────────
  var CFG = null;                 // draw-config.json
  var OFFICIAL = new Map();       // LISTNAME -> { feature, group }
  var GROUPS = new Map();         // GENERAL_AREA -> [LISTNAME]
  var VIBES = [];                 // config vibeAreas
  var COUNTS = {};                // "mode|area" -> number of drawings
  var CITY_BOUNDS = null;

  var S = {
    tab: 'play', view: 'pick', tool: 'draw',
    mode: 'official', area: null,
    points: [], groups: [],        // freehand/tap points + start index of each stroke (for Undo)
    final: null, result: null,
    shape: 'grid', detail: 'medium', cons: 50, showRef: true, showAll: false,
    heat: { mode: 'official', area: null }, heatData: null, heatToken: 0,
  };

  // ── Local storage (all guarded: private mode can throw) ────────────────────
  function lsGet(k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { window.localStorage.setItem(k, v); } catch (e) { /* ignore */ } }
  function playerKey() {
    var k = lsGet('mh_draw_pid');
    if (!k || !/^[A-Za-z0-9-]{16,64}$/.test(k)) {
      k = (window.crypto && crypto.randomUUID) ? crypto.randomUUID()
        : 'p' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2) + Date.now().toString(36);
      lsSet('mh_draw_pid', k);
    }
    return k;
  }
  function doneSet() {
    try { return JSON.parse(lsGet('mh_draw_done') || '{}'); } catch (e) { return {}; }
  }
  function isDone(mode, area) { var d = doneSet(); return !!(d[mode] && d[mode].indexOf(area) !== -1); }
  function markDone(mode, area) {
    var d = doneSet(); d[mode] = d[mode] || [];
    if (d[mode].indexOf(area) === -1) d[mode].push(area);
    lsSet('mh_draw_done', JSON.stringify(d));
  }

  // ── Toast ─────────────────────────────────────────────────────────────────
  var toastTimer = null;
  function toast(msg, isErr) {
    var t = $('dr-toast');
    t.textContent = msg; t.classList.toggle('err', !!isErr); t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, isErr ? 4200 : 2600);
  }

  // ── Map ───────────────────────────────────────────────────────────────────
  var map, bm, dark = true, labelsOn = true;
  var drawLayer, revealLayer, refLayer, allLayer, heatLayer, consLayer;
  var heatRenderer;

  function initMap() {
    var B = CFG.limits.bbox;
    CITY_BOUNDS = L.latLngBounds([B.minLat, B.minLng], [B.maxLat, B.maxLng]);
    // No maxBounds: on a tall phone screen the view is bigger than the city, and
    // Leaflet then ignores fitBounds padding and re-centres behind the bottom sheet.
    map = L.map('dr-map', { zoomControl: false, boxZoom: false, minZoom: 9, maxZoom: 19 });
    L.control.zoom({ position: 'topright' }).addTo(map);
    map.fitBounds(CITY_BOUNDS, { animate: false });

    // Heat cells under outlines under the live drawing.
    map.createPane('heatPane').style.zIndex = 410;
    map.createPane('outlinePane').style.zIndex = 420;
    map.createPane('drawPane').style.zIndex = 430;
    heatRenderer = L.canvas({ pane: 'heatPane', padding: 0.4 });

    bm = MappyBasemap.create(map, 'dark');
    drawLayer = L.layerGroup().addTo(map);
    revealLayer = L.layerGroup().addTo(map);
    refLayer = L.layerGroup().addTo(map);
    allLayer = L.layerGroup().addTo(map);
    heatLayer = L.layerGroup().addTo(map);
    consLayer = L.layerGroup().addTo(map);

    $('dr-theme').addEventListener('click', function () {
      bm.remove(); dark = !dark;
      bm = MappyBasemap.create(map, dark ? 'dark' : 'light');
      if (!labelsOn) map.removeLayer(bm.labels);
      this.innerHTML = dark ? '<i class="fa-solid fa-sun"></i>' : '<i class="fa-solid fa-moon"></i>';
    });
    $('dr-labels').addEventListener('click', function () {
      labelsOn = !labelsOn;
      if (labelsOn) bm.labels.addTo(map); else map.removeLayer(bm.labels);
      this.classList.toggle('active', labelsOn);
    });

    if (window.ResizeObserver) new ResizeObserver(function () { map.invalidateSize(); }).observe($('dr-mapwrap'));
  }

  function fitBoundsPadded(bounds, maxZoom) {
    var bottom = isMobile() ? sheet.getBoundingClientRect().height + 20 : 24;
    map.fitBounds(bounds, { paddingTopLeft: [24, 76], paddingBottomRight: [24, bottom], maxZoom: maxZoom || 16 });
  }
  // Whole-city view, centred in the part of the map the sheet/toolbar don't cover.
  function fitCity(animate) {
    var drawing = S.tab === 'play' && S.view === 'draw';
    var bottom = (isMobile() ? sheet.getBoundingClientRect().height : 0) + (drawing ? 104 : 16);
    map.fitBounds(CITY_BOUNDS, { paddingTopLeft: [12, 64], paddingBottomRight: [12, bottom], animate: !!animate });
  }

  // ── Reference geometry ────────────────────────────────────────────────────
  var refCache = new Map();
  function vibeById(id) { for (var i = 0; i < VIBES.length; i++) if (VIBES[i].id === id) return VIBES[i]; return null; }

  function combineFeatures(a, b) {
    var polys = [];
    [a, b].forEach(function (f) {
      if (f.geometry.type === 'Polygon') polys.push(f.geometry.coordinates);
      else f.geometry.coordinates.forEach(function (p) { polys.push(p); });
    });
    return turf.multiPolygon(polys);
  }
  function balancedUnion(feats) {
    var cur = feats.slice();
    if (!cur.length) return null;
    while (cur.length > 1) {
      var next = [];
      for (var i = 0; i < cur.length; i += 2) {
        if (i + 1 >= cur.length) { next.push(cur[i]); continue; }
        var u = null;
        try { u = turf.union(cur[i], cur[i + 1]); } catch (e) { u = null; }
        next.push(u || combineFeatures(cur[i], cur[i + 1]));
      }
      cur = next;
    }
    return cur[0];
  }
  // The City's neighborhood borders were digitised piece by piece, so neighbours
  // almost-but-not-quite touch, and polygon-clipping (inside turf.union) throws on
  // 6 of the 9 groups. Growing every piece a few metres, merging, then shrinking
  // back closes those slivers and keeps the true area.
  var SLIVER_KM = 0.004;
  function dissolve(feats) {
    if (feats.length < 2) return feats[0] || null;
    try {
      var grown = feats.map(function (f) { return turf.buffer(f, SLIVER_KM, { units: 'kilometers' }); });
      return turf.buffer(balancedUnion(grown), -SLIVER_KM, { units: 'kilometers' });
    } catch (e) {
      return balancedUnion(feats);
    }
  }
  function refFeature(mode, key) {
    var ck = mode + '|' + key;
    if (refCache.has(ck)) return refCache.get(ck);
    var f = null;
    if (mode === 'official') {
      var o = OFFICIAL.get(key); f = o ? o.feature : null;
    } else {
      var v = vibeById(key);
      if (v && v.groups && v.groups.length) {
        var feats = [];
        v.groups.forEach(function (g) { (GROUPS.get(g) || []).forEach(function (n) { feats.push(OFFICIAL.get(n).feature); }); });
        f = dissolve(feats);
      }
    }
    refCache.set(ck, f);
    return f;
  }
  var refAreaCache = new Map();
  function refArea(mode, key) {
    var ck = mode + '|' + key;
    if (!refAreaCache.has(ck)) { var f = refFeature(mode, key); refAreaCache.set(ck, f ? turf.area(f) : 0); }
    return refAreaCache.get(ck);
  }
  function areaLabel(mode, key) {
    if (mode === 'vibe') { var v = vibeById(key); return v ? v.label : key; }
    return key;
  }
  function refName(mode) { return mode === 'official' ? 'Official outline' : 'Our grouping'; }

  // ── Point-in-polygon (ray casting) ─────────────────────────────────────────
  function inRing(x, y, ring) {
    var inside = false;
    for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      var xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
      if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }
  var polyBoxCache = new WeakMap(); // polygon coords -> [minX, minY, maxX, maxY]
  function polyBox(poly) {
    var b = polyBoxCache.get(poly);
    if (!b) {
      b = [1e9, 1e9, -1e9, -1e9];
      poly[0].forEach(function (c) { b[0] = Math.min(b[0], c[0]); b[1] = Math.min(b[1], c[1]); b[2] = Math.max(b[2], c[0]); b[3] = Math.max(b[3], c[1]); });
      polyBoxCache.set(poly, b);
    }
    return b;
  }
  function inFeature(x, y, f) {
    var polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
    for (var p = 0; p < polys.length; p++) {
      var pb = polyBox(polys[p]);
      if (x < pb[0] || x > pb[2] || y < pb[1] || y > pb[3]) continue;
      if (!inRing(x, y, polys[p][0])) continue;
      var hole = false;
      for (var h = 1; h < polys[p].length; h++) if (inRing(x, y, polys[p][h])) { hole = true; break; }
      if (!hole) return true;
    }
    return false;
  }

  // ── Area picker (play tab) ─────────────────────────────────────────────────
  function populateSelect(sel, mode, withCounts) {
    sel.innerHTML = '';
    function opt(value, text) { var o = document.createElement('option'); o.value = value; o.textContent = text; return o; }
    function label(mode2, key, text) {
      var s = text;
      if (withCounts) s += '  (' + (COUNTS[mode2 + '|' + key] || 0) + ')';
      else if (isDone(mode2, key)) s = '✓ ' + s;
      return s;
    }
    if (mode === 'official') {
      var byGroup = new Map();
      OFFICIAL.forEach(function (o, name) {
        var g = o.group || 'Other neighborhoods';
        if (!byGroup.has(g)) byGroup.set(g, []);
        byGroup.get(g).push(name);
      });
      Array.from(byGroup.keys()).sort(function (a, b) {
        if (a === 'Other neighborhoods') return 1; if (b === 'Other neighborhoods') return -1; return a.localeCompare(b);
      }).forEach(function (g) {
        var og = document.createElement('optgroup'); og.label = g;
        byGroup.get(g).sort().forEach(function (n) { og.appendChild(opt(n, label('official', n, n))); });
        sel.appendChild(og);
      });
    } else {
      VIBES.forEach(function (v) { sel.appendChild(opt(v.id, label('vibe', v.id, v.label))); });
    }
  }

  function allKeys(mode) {
    return mode === 'official' ? Array.from(OFFICIAL.keys()) : VIBES.map(function (v) { return v.id; });
  }
  function pickRandom(mode, exclude) {
    var keys = allKeys(mode);
    var fresh = keys.filter(function (k) { return k !== exclude && !isDone(mode, k); });
    var pool = fresh.length ? fresh : keys.filter(function (k) { return k !== exclude; });
    return pool[Math.floor(Math.random() * pool.length)];
  }

  var EXPLAIN = {
    official: 'We will score your outline against the City of Philadelphia’s official neighborhood map. Draw it as well as you can from memory.',
    vibe: 'There is no official answer here. Draw what the area means to you; your outline joins everyone else’s on the crowd heat map.',
  };

  function refreshPick() {
    var mode = S.mode;
    $('dr-mode-seg').querySelectorAll('button').forEach(function (b) { b.classList.toggle('active', b.dataset.mode === mode); });
    $('dr-explain').textContent = EXPLAIN[mode];
    populateSelect($('dr-area-select'), mode, false);
    if (!S.area || !isKnown(mode, S.area)) S.area = pickRandom(mode);
    $('dr-area-select').value = S.area;
    $('dr-prompt-name').textContent = areaLabel(mode, S.area);
    var sub = '';
    if (mode === 'vibe') { var v = vibeById(S.area); sub = v ? v.blurb : ''; }
    else sub = 'An official Philadelphia neighborhood.';
    if (isDone(mode, S.area)) sub += (sub ? ' ' : '') + 'You have drawn this one already; drawing it again replaces your earlier outline.';
    $('dr-prompt-sub').textContent = sub;
    var total = allKeys(mode).length, done = (doneSet()[mode] || []).length;
    $('dr-progress').textContent = 'You have drawn ' + done + ' of ' + total + (mode === 'official' ? ' neighborhoods.' : ' vibes areas.');
  }
  function isKnown(mode, key) { return mode === 'official' ? OFFICIAL.has(key) : !!vibeById(key); }

  // ── Views / sheet ──────────────────────────────────────────────────────────
  function syncSheetVars() {
    requestAnimationFrame(function () {
      app.style.setProperty('--sheet-h', (isMobile() ? Math.round(sheet.getBoundingClientRect().height) : 0) + 'px');
    });
  }
  function setSheet(open) {
    sheet.classList.toggle('collapsed', !open);
    $('dr-sheet-handle').setAttribute('aria-expanded', open ? 'true' : 'false');
    syncSheetVars();
  }
  function hud(text) {
    var el = $('dr-hud');
    if (!text) { el.hidden = true; return; }
    $('dr-hud-text').textContent = text; el.hidden = false;
  }
  function handleLabel(text) { $('dr-handle-label').textContent = text; }

  function clearMapLayers() {
    [drawLayer, revealLayer, refLayer, allLayer, heatLayer, consLayer].forEach(function (g) { g.clearLayers(); });
    $('dr-legend').hidden = true;
  }

  function setView(v) {
    S.view = v;
    app.dataset.state = v;
    applyTool();
    var name = areaLabel(S.mode, S.area);
    if (v === 'pick') { hud(''); handleLabel('Choose an area to draw'); setSheet(true); }
    if (v === 'draw') { updateLive(); handleLabel('Drawing: ' + name + '  ·  tap to open tips'); setSheet(false); }
    if (v === 'review') { hud('Check your outline'); handleLabel('Check your outline'); setSheet(true); }
    if (v === 'result') { hud(''); handleLabel('Your ' + name); setSheet(true); }
    if (isMobile()) $('dr-sheet-body').scrollTop = 0;
    syncSheetVars();
  }

  function setTab(tab) {
    S.tab = tab;
    app.dataset.tab = tab;
    document.querySelectorAll('.dr-tabs button').forEach(function (b) {
      var on = b.dataset.tab === tab; b.classList.toggle('active', on); b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    clearMapLayers();
    // Each tab keeps its own place: peeking at the heat map mid-drawing must not lose the outline.
    if (tab === 'heat') { enterHeat(); }
    else {
      if (S.view === 'pick') refreshPick();
      setView(S.view);
      if (S.view === 'draw') renderPreview();
      if (S.view === 'review' && S.final) showFinalOnMap();
      if (S.view === 'result' && S.result) revealOnMap(S.result);
    }
    updateUrl();
  }

  function updateUrl() {
    try {
      var q = S.tab === 'heat' && S.heat.area
        ? '?tab=heat&mode=' + encodeURIComponent(S.heat.mode) + '&area=' + encodeURIComponent(S.heat.area)
        : window.location.pathname;
      history.replaceState(null, '', q);
    } catch (e) { /* ignore */ }
  }

  // ── Drawing engine ─────────────────────────────────────────────────────────
  var MOVE_PX = 6;   // finger/mouse travel before a press becomes a freehand stroke
  var STEP_PX = 5;   // spacing between recorded freehand points
  var previewRaf = 0;

  function canDraw() { return S.tab === 'play' && S.view === 'draw' && S.tool === 'draw'; }

  function setTool(tool, quiet) {
    S.tool = tool;
    applyTool();
    if (!quiet && tool === 'move') toast('Move mode: drag to pan. Tap Draw to keep outlining.');
  }
  // S.tool is the player's preference; whether the map actually lets a drag
  // draw depends on where they are in the flow.
  function applyTool() {
    app.dataset.tool = S.tool;
    $('dr-tool-seg').querySelectorAll('button').forEach(function (b) { b.classList.toggle('active', b.dataset.tool === S.tool); });
    if (!map) return;
    if (canDraw()) { map.dragging.disable(); map.doubleClickZoom.disable(); }
    else { map.dragging.enable(); map.doubleClickZoom.enable(); }
  }

  function addPoint(latlng) { S.points.push(latlng); }

  function schedulePreview() {
    if (previewRaf) return;
    previewRaf = requestAnimationFrame(function () { previewRaf = 0; renderPreview(); });
  }

  var prevLine = null, prevPoly = null, startDot = null, tapDots = null;
  function renderPreview() {
    // A frame scheduled just before a tab/view switch must not repaint the preview over the new screen.
    if (S.tab !== 'play' || S.view !== 'draw') return;
    drawLayer.clearLayers();
    prevLine = prevPoly = startDot = null;
    var pts = S.points;
    updateToolbarState();
    if (!pts.length) return;
    var accent = tok('--secondary');
    if (pts.length >= 3) {
      prevPoly = L.polygon(pts, { pane: 'drawPane', color: accent, weight: 1.5, dashArray: '4 6', fillColor: tok('--secondary'), fillOpacity: 0.2, interactive: false }).addTo(drawLayer);
    }
    prevLine = L.polyline(pts, { pane: 'drawPane', color: accent, weight: 3.5, opacity: 0.95, lineCap: 'round', lineJoin: 'round', interactive: false }).addTo(drawLayer);
    // Single-tap vertices get a dot so you can see what you placed.
    S.groups.forEach(function (start, i) {
      var end = i + 1 < S.groups.length ? S.groups[i + 1] : pts.length;
      if (end - start === 1) L.circleMarker(pts[start], { pane: 'drawPane', radius: 5, color: tok('--bg'), weight: 2, fillColor: accent, fillOpacity: 1, interactive: false }).addTo(drawLayer);
    });
    startDot = L.circleMarker(pts[0], { pane: 'drawPane', radius: 7, color: tok('--bg'), weight: 2, fillColor: tok('--primary-mark'), fillOpacity: 1, interactive: false }).addTo(drawLayer);
  }

  function updateToolbarState() {
    $('dr-undo').disabled = !S.points.length;
    $('dr-clear').disabled = !S.points.length;
  }

  function undo() {
    if (!S.groups.length) return;
    S.points.length = S.groups.pop();
    renderPreview(); updateLive();
  }
  function clearDrawing() {
    S.points = []; S.groups = []; S.final = null;
    renderPreview(); updateLive();
  }

  function initDrawEvents() {
    var el = map.getContainer();
    var active = new Map();

    function cancelStroke(st) {
      var had = st.moving && st.start != null;
      if (had) { S.points.length = st.start; S.groups.pop(); }
      st.cancelled = true;
      if (had) { renderPreview(); updateLive(); } // otherwise the discarded stroke lingers on screen
    }
    el.addEventListener('pointerdown', function (e) {
      if (!canDraw()) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (e.target.closest && e.target.closest('.leaflet-control')) return;
      if (active.size >= 1) {
        // A second finger means pinch-zoom: abandon the stroke in progress.
        active.forEach(cancelStroke);
        active.set(e.pointerId, { cancelled: true });
        return;
      }
      var p = map.mouseEventToContainerPoint(e);
      active.set(e.pointerId, { sx: p.x, sy: p.y, lx: p.x, ly: p.y, moving: false, start: null, cancelled: false });
      try { el.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      e.preventDefault();
    });
    el.addEventListener('pointermove', function (e) {
      var st = active.get(e.pointerId);
      if (!st || st.cancelled || !canDraw()) return;
      var p = map.mouseEventToContainerPoint(e);
      if (!st.moving) {
        if (Math.hypot(p.x - st.sx, p.y - st.sy) < MOVE_PX) return;
        st.moving = true; st.start = S.points.length; S.groups.push(st.start);
        addPoint(map.containerPointToLatLng(L.point(st.sx, st.sy)));
        st.lx = st.sx; st.ly = st.sy;
      }
      if (Math.hypot(p.x - st.lx, p.y - st.ly) >= STEP_PX) {
        addPoint(map.containerPointToLatLng(p)); st.lx = p.x; st.ly = p.y;
      }
      schedulePreview();
    });
    function end(e) {
      var st = active.get(e.pointerId);
      active.delete(e.pointerId);
      if (!st || st.cancelled) return;
      if (!st.moving) { // a tap drops a single vertex
        S.groups.push(S.points.length);
        addPoint(map.containerPointToLatLng(L.point(st.sx, st.sy)));
      }
      renderPreview(); updateLive();
    }
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', function (e) {
      var st = active.get(e.pointerId); active.delete(e.pointerId);
      if (st && !st.cancelled) cancelStroke(st);
      renderPreview();
    });
  }

  // Live readout while drawing (area + size warnings), shown in the HUD and panel.
  function updateLive() {
    var live = $('dr-live');
    var name = areaLabel(S.mode, S.area);
    if (S.view !== 'draw') return;
    if (S.points.length < 3) {
      live.className = 'dr-live'; live.textContent = S.points.length ? 'Keep going: add a few more points.' : 'Start outlining on the map.';
      hud('Draw: ' + name);
      return;
    }
    var ring = S.points.map(function (p) { return [p.lng, p.lat]; }); ring.push(ring[0]);
    var area = 0;
    try { area = turf.area(turf.polygon([ring])); } catch (e) { /* ignore */ }
    var msg = sizeProblem(area);
    live.className = 'dr-live ' + (msg ? 'bad' : 'ok');
    live.textContent = 'About ' + km2(area) + ' km².' + (msg ? ' ' + msg : ' Tap Done when it looks right.');
    hud('Draw: ' + name + '  ·  ' + km2(area) + ' km²');
  }

  // Mirrors the server rules (draw-config.json) so players get instant feedback.
  function sizeProblem(areaM2) {
    var L2 = CFG.limits;
    if (areaM2 < L2.minAreaM2) return 'That is too small. Zoom in and trace the whole area.';
    if (S.mode === 'official') {
      var a = refArea('official', S.area);
      if (a && areaM2 < a * L2.officialMinRatio) return 'That is much smaller than this area really is.';
      if (a && areaM2 > a * L2.officialMaxRatio) return 'That is much larger than this area really is. Try tightening it up.';
    } else if (areaM2 > L2.vibeMaxAreaM2) {
      return 'That is too big. Try tightening it up.';
    }
    return '';
  }

  // ── Outline cleanup ────────────────────────────────────────────────────────
  function buildPolygon(pts) {
    var coords = [];
    pts.forEach(function (p) {
      var c = [Math.round(p.lng * 1e6) / 1e6, Math.round(p.lat * 1e6) / 1e6], last = coords[coords.length - 1];
      if (!last || last[0] !== c[0] || last[1] !== c[1]) coords.push(c);
    });
    if (coords.length < 3) return { error: 'Add at least 3 points to outline the area.' };
    // Passing through the exact same point twice (retracing a line, tapping an existing
    // vertex) makes turf.unkinkPolygon throw, so nudge repeats ~0.2 m apart.
    var seen = new Set();
    coords.forEach(function (c) {
      while (seen.has(c[0] + ',' + c[1])) c[1] = Math.round((c[1] + 2e-6) * 1e6) / 1e6;
      seen.add(c[0] + ',' + c[1]);
    });
    coords.push(coords[0].slice());
    var feat = turf.polygon([coords]), notes = [];

    // Thin out freehand points (server accepts at most maxRingPoints).
    var tol = 0.00003, cap = CFG.limits.maxRingPoints - 20, simp = feat;
    for (var i = 0; i < 10; i++) {
      try { simp = turf.simplify(feat, { tolerance: tol, highQuality: false }); } catch (e) { simp = feat; }
      if (simp.geometry.coordinates[0].length <= cap) break;
      tol *= 1.8;
    }
    feat = simp;

    // Freehand strokes often cross themselves a little; keep the biggest loop.
    var kinks = turf.kinks(feat);
    if (kinks.features.length) {
      var parts = turf.unkinkPolygon(feat).features.filter(function (f) { return f.geometry.type === 'Polygon'; });
      if (!parts.length) return { error: 'That outline crosses itself too much. Try Undo and redraw the tangled part.' };
      parts.sort(function (a, b) { return turf.area(b) - turf.area(a); });
      feat = parts[0];
      if (turf.kinks(feat).features.length) {
        return { error: 'That outline crosses itself in a few places. Try Undo or Clear and redraw the tangled part.' };
      }
      notes.push('We tidied up a spot where your line crossed itself.');
    }
    var clean = cleanRing(feat.geometry.coordinates[0]);
    if (clean.length < 4) return { error: 'That outline is too small to use.' };

    // turf's crossing check ignores an outline that merely touches itself (retracing
    // a line does this), but the server's check, the same code loaded here, rejects it.
    if (DrawGeometry.ringSelfIntersects(clean)) {
      var repaired = repairTouching(feat);
      if (!repaired) return { error: 'That outline crosses itself in a few places. Try Undo or Clear and redraw the tangled part.' };
      clean = repaired;
      notes.push('We tidied up a spot where your line touched itself.');
    }
    return { feature: turf.polygon([clean]), notes: notes, vertices: clean.length - 1 };
  }

  // Round to the server's precision and drop consecutive repeats, keeping the ring closed.
  function cleanRing(coords) {
    var out = [];
    coords.forEach(function (c) {
      var p = [Math.round(c[0] * 1e6) / 1e6, Math.round(c[1] * 1e6) / 1e6], l = out[out.length - 1];
      if (!l || l[0] !== p[0] || l[1] !== p[1]) out.push(p);
    });
    return out;
  }

  // A 0.4 m buffer merges a touching spike/pinch into a simple outline without visibly
  // changing the shape; then thin the points again. Returns null if it still isn't valid.
  function repairTouching(feat) {
    try {
      var b = turf.buffer(feat, 0.0004, { units: 'kilometers' });
      var polys = b.geometry.type === 'Polygon' ? [b.geometry.coordinates] : b.geometry.coordinates;
      polys = polys.slice().sort(function (a, c) { return DrawGeometry.ringAreaM2(c[0]) - DrawGeometry.ringAreaM2(a[0]); });
      var poly = turf.polygon([polys[0][0]]); // outer ring only
      for (var i = 0; i < 6; i++) {
        var s = turf.simplify(poly, { tolerance: 0.00002 * Math.pow(1.6, i), highQuality: false });
        var ring = cleanRing(s.geometry.coordinates[0]);
        if (ring.length >= 4 && ring.length <= CFG.limits.maxRingPoints - 20 && !DrawGeometry.ringSelfIntersects(ring)) return ring;
      }
    } catch (e) { /* fall through to null */ }
    return null;
  }

  function finishDrawing() {
    if (S.points.length < 3) { toast('Add at least 3 points to outline the area.', true); return; }
    var built;
    try { built = buildPolygon(S.points); }
    catch (e) { console.error('[draw] outline cleanup failed:', e); toast('Something went wrong tidying that outline. Try Clear and redraw it.', true); return; }
    if (built.error) { toast(built.error, true); return; }
    var msg = sizeProblem(turf.area(built.feature));
    if (msg) { toast(msg, true); return; }
    S.final = built;
    clearMapLayers();
    showFinalOnMap();
    var area = turf.area(built.feature);
    var info = 'About ' + km2(area) + ' km² using ' + built.vertices + ' points.' + (built.notes.length ? ' ' + built.notes.join(' ') : '');
    $('dr-review-name').textContent = areaLabel(S.mode, S.area);
    $('dr-review-info').className = 'dr-live ok';
    $('dr-review-info').textContent = info;
    $('dr-submit').innerHTML = '<i class="fa-solid fa-flag-checkered"></i> ' + (S.mode === 'official' ? 'Score it' : 'Submit');
    setView('review');
  }

  function showFinalOnMap() {
    revealLayer.clearLayers();
    L.geoJSON(S.final.feature, { pane: 'outlinePane', style: { color: tok('--secondary'), weight: 3, fillColor: tok('--secondary'), fillOpacity: 0.22 }, interactive: false }).addTo(revealLayer);
  }

  // ── Scoring ────────────────────────────────────────────────────────────────
  // Exact intersection, then a retry on slightly cleaned copies. `ok:false` means
  // both attempts threw (polygon-clipping can on awkward borders), so the caller
  // estimates instead of reporting a bogus 0%.
  function safeIntersect(a, b) {
    try { return { ok: true, inter: turf.intersect(a, b) }; } catch (e) { /* retry below */ }
    try {
      var u = { units: 'kilometers' }, d = 0.002;
      var ca = turf.buffer(turf.buffer(a, d, u), -d, u), cb = turf.buffer(turf.buffer(b, d, u), -d, u);
      return { ok: true, inter: turf.intersect(ca, cb) };
    } catch (e2) { return { ok: false, inter: null }; }
  }
  // Last resort: sample a 200x200 grid over both shapes and count overlap.
  function sampledScore(refF, mineF, aR, aM) {
    var bb = turf.bbox(turf.featureCollection([refF, mineF])), n = 200, inR = 0, inM = 0, both = 0;
    for (var i = 0; i < n; i++) {
      var x = bb[0] + (i + 0.5) / n * (bb[2] - bb[0]);
      for (var j = 0; j < n; j++) {
        var y = bb[1] + (j + 0.5) / n * (bb[3] - bb[1]);
        var a = inFeature(x, y, refF), b = inFeature(x, y, mineF);
        if (a) inR++; if (b) inM++; if (a && b) both++;
      }
    }
    var uni = inR + inM - both;
    return { iou: uni ? both / uni : 0, coverage: inR ? both / inR : 0, precision: inM ? both / inM : 0, ratio: aR ? aM / aR : 0, inter: null, approx: true };
  }
  function scoreAgainst(refF, mineF) {
    var aR = turf.area(refF), aM = turf.area(mineF);
    var r = safeIntersect(refF, mineF);
    if (!r.ok) return sampledScore(refF, mineF, aR, aM);
    var aI = r.inter ? turf.area(r.inter) : 0, uni = aR + aM - aI;
    return { iou: uni > 0 ? aI / uni : 0, coverage: aR ? aI / aR : 0, precision: aM ? aI / aM : 0, ratio: aR ? aM / aR : 0, inter: r.inter };
  }
  function grade(iou) {
    if (iou >= 0.85) return ['Cartographer', 'Basically traced the official line.'];
    if (iou >= 0.70) return ['Local legend', 'You know this place cold.'];
    if (iou >= 0.55) return ['Knows their way around', 'Solid. A couple of borders were fuzzy.'];
    if (iou >= 0.40) return ['Getting warmer', 'You have the heart of it. The edges are where it gets tricky.'];
    if (iou >= 0.20) return ['Tourist energy', 'In the right neighborhood, loosely speaking.'];
    return ['Lost on Broad Street', 'That is a long way from the official map.'];
  }

  // ── Submit + result ────────────────────────────────────────────────────────
  function submitDrawing() {
    if (!S.final) return;
    var res = { mode: S.mode, area: S.area, feat: S.final.feature, notes: S.final.notes, score: null, save: { state: 'saving' } };
    var rf = refFeature(S.mode, S.area);
    if (rf) res.score = scoreAgainst(rf, res.feat);
    S.result = res;
    markDone(S.mode, S.area);
    clearMapLayers();
    setView('result');
    renderResult(res);
    revealOnMap(res);
    saveResult(res);
  }

  function saveResult(res) {
    res.save = { state: 'saving' };
    updateSaveLine(res);
    var body = {
      mode: res.mode, area_key: res.area, player_key: playerKey(),
      geometry: { type: 'Polygon', coordinates: res.feat.geometry.coordinates },
    };
    var f = window.authedFetch || window.fetch.bind(window);
    f(API_BASE + '/api/drawings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { status: r.status, body: j }; }); })
      .then(function (r) {
        if (r.status >= 200 && r.status < 300 && r.body.ok) {
          res.save = { state: 'ok', crowd: r.body.crowd, replaced: r.body.replaced };
          COUNTS[res.mode + '|' + res.area] = r.body.crowd;
        } else if (r.status === 429) {
          res.save = { state: 'fail', msg: 'Too many submissions in a short time. Wait a minute and try saving again.' };
        } else if (r.body && r.body.code === 'too_far') {
          res.save = { state: 'skipped', msg: 'That outline is far from where this area actually is, so it was not added to the crowd map.' };
        } else {
          res.save = { state: 'fail', msg: (r.body && r.body.error) || 'Could not save this one.' };
        }
        updateSaveLine(res);
      })
      .catch(function () {
        res.save = { state: 'fail', msg: 'Could not reach the server, so this drawing was not saved.' };
        updateSaveLine(res);
      });
  }

  function updateSaveLine(res) {
    var el = $('dr-save'); if (!el || S.result !== res) return;
    var s = res.save, cls = 'dr-save', html = '';
    if (s.state === 'saving') html = '<i class="fa-solid fa-spinner fa-spin"></i><span>Saving your drawing...</span>';
    else if (s.state === 'ok') {
      cls += ' ok';
      var others = s.crowd - 1;
      html = '<i class="fa-solid fa-circle-check"></i><span>' + (s.replaced ? 'Updated your drawing. ' : 'Added to the crowd map. ') +
        (others > 0 ? 'You and ' + others + ' other' + (others === 1 ? '' : 's') + ' have drawn this.' : 'You are the first to draw this one!') + '</span>';
    } else {
      cls += ' warn';
      html = '<i class="fa-solid fa-triangle-exclamation"></i><span>' + esc(s.msg) +
        (s.state === 'fail' ? ' <button class="dr-btn-link" id="dr-retry" style="min-height:0;padding:0">Try again</button>' : '') + '</span>';
    }
    el.className = cls; el.innerHTML = html;
    var rt = $('dr-retry'); if (rt) rt.addEventListener('click', function () { saveResult(res); });
  }

  function renderResult(res) {
    var name = areaLabel(res.mode, res.area), sc = res.score, h = '';
    if (res.mode === 'official' && sc) {
      var g = grade(sc.iou);
      h += '<div class="dr-result-head"><div class="dr-score">' + Math.round(sc.iou * 100) + '<small>%</small></div>' +
        '<div><div class="dr-grade">' + esc(g[0]) + '</div><div class="dr-grade-sub">match with the official ' + esc(name) + ' boundary. ' + esc(g[1]) + '</div></div></div>';
      h += '<div class="dr-metrics">' +
        '<div><b>' + Math.round(sc.coverage * 100) + '%</b><span>of the real area you covered</span></div>' +
        '<div><b>' + Math.round(sc.precision * 100) + '%</b><span>of your outline was inside it</span></div>' +
        '<div><b>' + sc.ratio.toFixed(1) + '×</b><span>the real size</span></div></div>';
      h += '<div class="dr-keyrow"><span><i class="sw-you"></i> You</span><span><i class="sw-ref"></i> Official</span><span><i class="sw-both"></i> Overlap</span></div>';
    } else {
      h += '<div class="dr-prompt-label" style="margin-top:6px">Thanks for drawing</div><div class="dr-prompt-name">' + esc(name) + '</div>';
      h += '<p class="dr-explain">You outlined about ' + km2(turf.area(res.feat)) + ' km². There is no right answer: your version joins everyone else’s on the crowd map.</p>';
      if (sc) {
        h += '<div class="dr-metrics">' +
          '<div><b>' + Math.round(sc.iou * 100) + '%</b><span>overlap with our map’s grouping</span></div>' +
          '<div><b>' + Math.round(sc.coverage * 100) + '%</b><span>of our grouping you included</span></div>' +
          '<div><b>' + sc.ratio.toFixed(1) + '×</b><span>our grouping’s size</span></div></div>';
        h += '<div class="dr-keyrow"><span><i class="sw-you"></i> Your vibe</span><span><i class="sw-ref"></i> Our grouping</span></div>';
      }
    }
    if (res.notes.length) h += '<p class="dr-fine">' + esc(res.notes.join(' ')) + '</p>';
    h += '<div class="dr-save" id="dr-save"></div>';
    h += '<div class="dr-row"><button class="dr-btn dr-btn-ghost" id="dr-res-heat"><i class="fa-solid fa-fire"></i> Crowd map</button>' +
      '<button class="dr-btn dr-btn-primary" id="dr-res-next">Next area <i class="fa-solid fa-arrow-right"></i></button></div>' +
      '<div style="text-align:center;margin-top:4px"><button class="dr-btn-link" id="dr-res-again">Redraw this one</button></div>';
    $('dr-result').innerHTML = h;
    updateSaveLine(res);
    $('dr-res-heat').addEventListener('click', function () {
      S.heat.mode = res.mode; S.heat.area = res.area; setTab('heat');
    });
    $('dr-res-next').addEventListener('click', function () {
      S.area = pickRandom(S.mode, S.area); S.result = null; S.final = null; S.points = []; S.groups = [];
      clearMapLayers(); refreshPick(); setView('pick');
      fitCity(true);
    });
    $('dr-res-again').addEventListener('click', function () { startDrawing(); });
  }

  function revealOnMap(res) {
    revealLayer.clearLayers(); refLayer.clearLayers();
    var rf = refFeature(res.mode, res.area), bounds = L.geoJSON(res.feat).getBounds();
    if (rf && res.score && res.score.inter) {
      L.geoJSON(res.score.inter, { pane: 'outlinePane', style: { stroke: false, fillColor: tok('--tertiary'), fillOpacity: 0.5 }, interactive: false }).addTo(revealLayer);
    }
    L.geoJSON(res.feat, { pane: 'outlinePane', style: { color: tok('--secondary'), weight: 3, fillColor: tok('--secondary'), fillOpacity: 0.18 }, interactive: false }).addTo(revealLayer);
    if (rf) {
      var refGj = L.geoJSON(rf, {
        pane: 'outlinePane', interactive: false,
        style: { color: tok('--primary-mark'), weight: 3, dashArray: res.mode === 'official' ? null : '8 6', fillColor: tok('--primary-mark'), fillOpacity: 0, opacity: 0, className: 'dr-reveal' },
      }).addTo(refLayer);
      bounds.extend(refGj.getBounds());
      // Fade the official shape in after a beat so the reveal lands.
      setTimeout(function () { refGj.setStyle({ opacity: 1, fillOpacity: 0.16 }); }, 350);
    }
    fitBoundsPadded(bounds, 16);
  }

  // ── Start / hint ───────────────────────────────────────────────────────────
  function startDrawing() {
    S.points = []; S.groups = []; S.final = null; S.result = null;
    clearMapLayers();
    S.tool = 'draw';
    $('dr-hint').hidden = !refFeature(S.mode, S.area);
    $('dr-draw-name').textContent = areaLabel(S.mode, S.area);
    setView('draw');
    fitCity(false);
    renderPreview();
    if (isMobile()) toast('Drag to draw. Pinch to zoom, or tap Move to pan.');
  }

  // Zooms to where the area is with plenty of surrounding context, so it narrows
  // the search without framing the exact outline.
  function showHint() {
    var rf = refFeature(S.mode, S.area); if (!rf) return;
    var bb = turf.bbox(rf), b = L.latLngBounds([bb[1], bb[0]], [bb[3], bb[2]]).pad(0.5);
    var bottom = (isMobile() ? sheet.getBoundingClientRect().height : 0) + 104;
    map.flyToBounds(b, { paddingTopLeft: [16, 70], paddingBottomRight: [16, bottom], maxZoom: 15, duration: 0.9 });
    toast('Here is roughly where it is. The outline is up to you.');
  }

  // ── Heat map ───────────────────────────────────────────────────────────────
  var DETAIL_CELLS = { coarse: 220, medium: 600, fine: 1400 };
  var SHAPE_NOTE = {
    grid: 'Squares are easy to read: you can count across a neighborhood.',
    hex: 'Hexagons smooth out the blockiness: every neighbor is the same distance away, so edges look more natural.',
  };

  // Colors come from tokens.css: violet is your drawing, amber the official shape, teal where they agree.
  function tok(k) { return getComputedStyle(document.documentElement).getPropertyValue(k).trim(); }

  function heatColor(t) {
    var stops = [[0, [59, 130, 246]], [0.25, [34, 211, 238]], [0.5, [52, 211, 153]], [0.7, [253, 224, 71]], [0.85, [251, 146, 60]], [1, [239, 68, 68]]];
    for (var i = 1; i < stops.length; i++) {
      if (t <= stops[i][0]) {
        var a = stops[i - 1], b = stops[i], f = (t - a[0]) / (b[0] - a[0]);
        return 'rgb(' + [0, 1, 2].map(function (k) { return Math.round(a[1][k] + (b[1][k] - a[1][k]) * f); }).join(',') + ')';
      }
    }
    return 'rgb(239,68,68)';
  }

  function enterHeat() {
    if (!S.heat.area) {
      // Default to the area with the most drawings, else the one just played.
      var best = null, bn = 0;
      Object.keys(COUNTS).forEach(function (k) { if (COUNTS[k] > bn) { bn = COUNTS[k]; best = k; } });
      if (best) { var i = best.indexOf('|'); S.heat.mode = best.slice(0, i); S.heat.area = best.slice(i + 1); }
      else { S.heat.mode = S.mode; S.heat.area = S.area; }
    }
    app.dataset.state = 'heat';
    applyTool();
    refreshHeatControls();
    setSheet(true);
    if (isMobile()) $('dr-sheet-body').scrollTop = 0;
    loadHeat();
  }

  function refreshHeatControls() {
    $('dr-heat-mode').querySelectorAll('button').forEach(function (b) { b.classList.toggle('active', b.dataset.mode === S.heat.mode); });
    populateSelect($('dr-heat-area'), S.heat.mode, true);
    if (!isKnown(S.heat.mode, S.heat.area)) S.heat.area = allKeys(S.heat.mode)[0];
    $('dr-heat-area').value = S.heat.area;
    $('dr-shape-seg').querySelectorAll('button').forEach(function (b) { b.classList.toggle('active', b.dataset.shape === S.shape); });
    $('dr-detail-seg').querySelectorAll('button').forEach(function (b) { b.classList.toggle('active', b.dataset.detail === S.detail); });
    $('dr-shape-note').textContent = SHAPE_NOTE[S.shape];
    $('dr-cons').value = S.cons; $('dr-cons-val').textContent = S.cons + '%';
    var rn = refName(S.heat.mode);
    $('dr-chk-ref-label').textContent = rn; $('dr-legend-ref').textContent = rn;
    $('dr-chk-ref').checked = S.showRef; $('dr-chk-all').checked = S.showAll;
  }

  function loadHeat() {
    var mode = S.heat.mode, area = S.heat.area, token = ++S.heatToken;
    hud(areaLabel(mode, area) + '  ·  loading...');
    S.heatData = null; renderHeat();
    fetch(API_BASE + '/api/drawings?mode=' + encodeURIComponent(mode) + '&area=' + encodeURIComponent(area))
      .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
      .then(function (j) {
        if (token !== S.heatToken) return;
        S.heatData = { mode: mode, area: area, rings: (j.drawings || []).map(function (g) { return g.coordinates[0]; }), count: j.count || 0 };
        COUNTS[mode + '|' + area] = S.heatData.count;
        renderHeat();
      })
      .catch(function () {
        if (token !== S.heatToken) return;
        S.heatData = { mode: mode, area: area, rings: [], count: 0, failed: true };
        toast('Could not load drawings right now.', true);
        renderHeat();
      });
    updateUrl();
  }

  function ringBBox(r) {
    var a = 1e9, b = 1e9, c = -1e9, d = -1e9;
    for (var i = 0; i < r.length; i++) { a = Math.min(a, r[i][0]); b = Math.min(b, r[i][1]); c = Math.max(c, r[i][0]); d = Math.max(d, r[i][1]); }
    return [a, b, c, d];
  }

  // Cells are built in a local metre grid (so squares are square and hexes are
  // regular) and sized to hold roughly `target` cells over the drawn area. Hexes
  // are scaled to the same area as the squares so the two views are comparable.
  function makeGrid(bb, shape, target) {
    var latMid = (bb[1] + bb[3]) / 2, kx = 111320 * Math.cos(latMid * Math.PI / 180), ky = 110574;
    var W = (bb[2] - bb[0]) * kx, H = (bb[3] - bb[1]) * ky;
    var padX = W * 0.04 + 30, padY = H * 0.04 + 30;
    W += 2 * padX; H += 2 * padY;
    var a = Math.sqrt((W * H) / target), cells = [];
    function ll(x, y) { return [bb[0] + (x - padX) / kx, bb[1] + (y - padY) / ky]; }
    if (shape === 'grid') {
      var cols = Math.ceil(W / a), rows = Math.ceil(H / a);
      for (var r = 0; r < rows; r++) for (var c = 0; c < cols; c++) {
        var x0 = c * a, y0 = r * a;
        cells.push({ xy: [[x0, y0], [x0 + a, y0], [x0 + a, y0 + a], [x0, y0 + a]], cx: x0 + a / 2, cy: y0 + a / 2 });
      }
      return { cells: cells, cellArea: a * a, ll: ll };
    }
    var R = a * Math.sqrt(2 / (3 * Math.sqrt(3))), w = Math.sqrt(3) * R, rowH = 1.5 * R;
    var hr = Math.ceil(H / rowH) + 2, hc = Math.ceil(W / w) + 2;
    for (var i = 0; i < hr; i++) for (var j = 0; j < hc; j++) {
      var cx = j * w + (i % 2 ? w / 2 : 0) - w / 2, cy = i * rowH - R / 2, xy = [];
      for (var k = 0; k < 6; k++) { var ang = Math.PI / 180 * (60 * k + 30); xy.push([cx + R * Math.cos(ang), cy + R * Math.sin(ang)]); }
      cells.push({ xy: xy, cx: cx, cy: cy });
    }
    return { cells: cells, cellArea: 1.5 * Math.sqrt(3) * R * R, ll: ll };
  }

  function renderHeat() {
    heatLayer.clearLayers(); consLayer.clearLayers(); refLayer.clearLayers(); allLayer.clearLayers();
    $('dr-legend').hidden = true;
    var hd = S.heatData, mode = S.heat.mode, area = S.heat.area, name = areaLabel(mode, area);
    var stats = $('dr-heat-stats');
    if (!hd) { stats.innerHTML = '<span class="big">Loading...</span>'; handleLabel('Heat map: ' + name); return; }
    var ref = refFeature(mode, area);
    var N = hd.rings.length;
    handleLabel('Heat map: ' + name + '  ·  ' + hd.count + ' drawing' + (hd.count === 1 ? '' : 's'));
    $('dr-heat-draw').innerHTML = '<i class="fa-solid fa-pencil"></i> Draw ' + esc(name);

    if (ref && S.showRef) {
      L.geoJSON(ref, { pane: 'outlinePane', interactive: false, style: { color: tok('--primary-mark'), weight: 2.5, dashArray: '8 6', fill: false } }).addTo(refLayer);
    }
    var bounds = ref ? L.geoJSON(ref).getBounds() : null;

    if (!N) {
      stats.innerHTML = '<span class="big">No drawings yet</span>' + (hd.failed ? 'The drawings could not be loaded.' : 'Be the first: tap below and outline ' + esc(name) + '.');
      hud(name);
      if (bounds) fitBoundsPadded(bounds, 15); else fitCity(true);
      return;
    }

    var boxes = hd.rings.map(ringBBox);
    var bb = boxes.reduce(function (m, b) { return [Math.min(m[0], b[0]), Math.min(m[1], b[1]), Math.max(m[2], b[2]), Math.max(m[3], b[3])]; }, [1e9, 1e9, -1e9, -1e9]);
    if (ref) { var rb = turf.bbox(ref); bb = [Math.min(bb[0], rb[0]), Math.min(bb[1], rb[1]), Math.max(bb[2], rb[2]), Math.max(bb[3], rb[3])]; }
    var grid = makeGrid(bb, S.shape, DETAIL_CELLS[S.detail]);

    // Count how many drawings contain each cell's centre.
    grid.cells.forEach(function (cell) {
      var p = grid.ll(cell.cx, cell.cy), n = 0;
      cell.lng = p[0]; cell.lat = p[1];
      for (var i = 0; i < N; i++) {
        var b = boxes[i];
        if (p[0] < b[0] || p[0] > b[2] || p[1] < b[1] || p[1] > b[3]) continue;
        if (inRing(p[0], p[1], hd.rings[i])) n++;
      }
      cell.n = n;
    });

    grid.cells.forEach(function (cell) {
      if (!cell.n) return;
      var t = cell.n / N;
      var poly = L.polygon(cell.xy.map(function (q) { var p = grid.ll(q[0], q[1]); return [p[1], p[0]]; }), {
        renderer: heatRenderer, pane: 'heatPane', stroke: true, weight: 0.6, color: 'rgba(255,255,255,0.22)',
        fillColor: heatColor(t), fillOpacity: 0.3 + 0.5 * t,
      });
      poly.on('mouseover click', function () { hud(name + '  ·  ' + Math.round(t * 100) + '% of drawers included this spot (' + cell.n + ' of ' + N + ')'); });
      poly.on('mouseout', function () { hud(name + '  ·  ' + hd.count + ' drawings'); });
      poly.addTo(heatLayer);
    });

    if (S.showAll) {
      hd.rings.forEach(function (r) {
        L.polygon(r.map(function (c) { return [c[1], c[0]]; }), { renderer: heatRenderer, pane: 'heatPane', color: '#ffffff', weight: 1, opacity: 0.22, fill: false, interactive: false }).addTo(allLayer);
      });
    }

    drawConsensus(grid, N, ref);
    $('dr-legend').hidden = false;
    hud(name + '  ·  ' + hd.count + ' drawing' + (hd.count === 1 ? '' : 's'));
    fitBoundsPadded(L.latLngBounds([bb[1], bb[0]], [bb[3], bb[2]]), 16);
  }

  // The consensus line is the outer edge of all cells where >= cons% of drawers
  // agree: an edge shared by two such cells is interior, so only edges that
  // appear once are boundary.
  function drawConsensus(grid, N, ref) {
    var thr = S.cons / 100, edges = new Map(), inCount = 0, tp = 0, refCells = 0;
    function key(p) { return Math.round(p[0] * 10) + ':' + Math.round(p[1] * 10); }
    grid.cells.forEach(function (cell) {
      var inRef = ref ? inFeature(cell.lng, cell.lat, ref) : false;
      if (inRef) refCells++;
      if (cell.n / N < thr) return;
      inCount++; if (inRef) tp++;
      for (var i = 0; i < cell.xy.length; i++) {
        var p = cell.xy[i], q = cell.xy[(i + 1) % cell.xy.length], ka = key(p), kb = key(q);
        var k = ka < kb ? ka + '|' + kb : kb + '|' + ka;
        var e = edges.get(k); if (e) e.c++; else edges.set(k, { p: p, q: q, c: 1 });
      }
    });
    var segs = [];
    edges.forEach(function (e) {
      if (e.c !== 1) return;
      var a = grid.ll(e.p[0], e.p[1]), b = grid.ll(e.q[0], e.q[1]);
      segs.push([[a[1], a[0]], [b[1], b[0]]]);
    });
    if (segs.length) L.polyline(segs, { pane: 'outlinePane', renderer: heatRenderer, color: '#ffffff', weight: 3, opacity: 0.95, interactive: false }).addTo(consLayer);

    var consArea = inCount * grid.cellArea, stats = $('dr-heat-stats'), nm = areaLabel(S.heat.mode, S.heat.area);
    var h = '<span class="big">' + S.heatData.count + ' drawing' + (S.heatData.count === 1 ? '' : 's') + '</span>';
    if (inCount) {
      h += 'Where at least <b>' + S.cons + '%</b> agree covers about <b>' + km2(consArea) + ' km²</b>.';
      if (ref) {
        var refArea = turf.area(ref), iou = tp / Math.max(1, inCount + refCells - tp);
        h += ' ' + (S.heat.mode === 'official' ? 'The official ' : 'Our grouping of ') + esc(nm) + ' is <b>' + km2(refArea) + ' km²</b>, and the crowd’s version overlaps it by about <b>' + Math.round(iou * 100) + '%</b>.';
      }
    } else {
      h += 'Nowhere reaches <b>' + S.cons + '%</b> agreement yet. Try lowering the consensus line.';
    }
    if (N < 5) h += '<br><span style="opacity:.85">Only ' + N + ' so far. The picture sharpens as more people draw.</span>';
    stats.innerHTML = h;
  }

  // ── Wiring ─────────────────────────────────────────────────────────────────
  function wire() {
    document.querySelectorAll('.dr-tabs button').forEach(function (b) { b.addEventListener('click', function () { if (b.dataset.tab !== S.tab) setTab(b.dataset.tab); }); });
    $('dr-sheet-handle').addEventListener('click', function () { setSheet(sheet.classList.contains('collapsed')); });

    // pick
    $('dr-mode-seg').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-mode]'); if (!b || b.dataset.mode === S.mode) return;
      S.mode = b.dataset.mode; S.area = pickRandom(S.mode); refreshPick();
    });
    $('dr-shuffle').addEventListener('click', function () { S.area = pickRandom(S.mode, S.area); refreshPick(); });
    $('dr-area-select').addEventListener('change', function () { S.area = this.value; refreshPick(); });
    $('dr-start').addEventListener('click', startDrawing);

    // draw
    $('dr-tool-seg').addEventListener('click', function (e) { var b = e.target.closest('button[data-tool]'); if (b) setTool(b.dataset.tool); });
    $('dr-undo').addEventListener('click', undo);
    $('dr-clear').addEventListener('click', function () { if (S.points.length > 8 && !window.confirm('Clear your whole outline?')) return; clearDrawing(); });
    $('dr-done').addEventListener('click', finishDrawing);
    $('dr-hint').addEventListener('click', showHint);
    $('dr-cancel').addEventListener('click', function () { clearDrawing(); clearMapLayers(); refreshPick(); setView('pick'); fitCity(true); });

    // review
    $('dr-edit').addEventListener('click', function () { revealLayer.clearLayers(); setView('draw'); renderPreview(); });
    $('dr-submit').addEventListener('click', submitDrawing);

    // heat
    $('dr-heat-mode').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-mode]'); if (!b || b.dataset.mode === S.heat.mode) return;
      S.heat.mode = b.dataset.mode; S.heat.area = null; pickHeatDefault(); refreshHeatControls(); loadHeat();
    });
    $('dr-heat-area').addEventListener('change', function () { S.heat.area = this.value; refreshHeatControls(); loadHeat(); });
    $('dr-shape-seg').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-shape]'); if (!b) return; S.shape = b.dataset.shape; refreshHeatControls(); renderHeat();
    });
    $('dr-detail-seg').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-detail]'); if (!b) return; S.detail = b.dataset.detail; refreshHeatControls(); renderHeat();
    });
    var consRaf = 0;
    $('dr-cons').addEventListener('input', function () {
      S.cons = +this.value; $('dr-cons-val').textContent = S.cons + '%';
      if (!consRaf) consRaf = requestAnimationFrame(function () { consRaf = 0; renderHeat(); });
    });
    $('dr-chk-ref').addEventListener('change', function () { S.showRef = this.checked; renderHeat(); });
    $('dr-chk-all').addEventListener('change', function () { S.showAll = this.checked; renderHeat(); });
    $('dr-heat-draw').addEventListener('click', function () {
      S.mode = S.heat.mode; S.area = S.heat.area; setTab('play'); startDrawing();
    });

    window.addEventListener('resize', function () { map.invalidateSize(); syncSheetVars(); });
    window.addEventListener('orientationchange', function () { setTimeout(function () { map.invalidateSize(); syncSheetVars(); }, 250); });
  }

  // Within a mode, open on the area with the most drawings (or the first).
  function pickHeatDefault() {
    var best = null, bn = -1;
    allKeys(S.heat.mode).forEach(function (k) { var n = COUNTS[S.heat.mode + '|' + k] || 0; if (n > bn) { bn = n; best = k; } });
    S.heat.area = best;
  }

  function loadCounts() {
    return fetch(API_BASE + '/api/drawings/summary').then(function (r) { return r.ok ? r.json() : { counts: {} }; })
      .then(function (j) { COUNTS = j.counts || {}; })
      .catch(function () { /* counts are decoration; the game works without them */ });
  }

  // ── Boot ───────────────────────────────────────────────────────────────────
  function boot() {
    Promise.all([
      fetch('assets/draw-config.json').then(function (r) { return r.json(); }),
      fetch('assets/philadelphia-neighborhoods.geojson').then(function (r) { return r.json(); }),
    ]).then(function (res) {
      CFG = res[0]; VIBES = CFG.vibeAreas;
      res[1].features.forEach(function (f) {
        var name = f.properties.LISTNAME; if (!name) return;
        var group = f.properties.GENERAL_AREA || null;
        OFFICIAL.set(name, { feature: turf.feature(f.geometry, { name: name, group: group }), group: group });
        if (group) { if (!GROUPS.has(group)) GROUPS.set(group, []); GROUPS.get(group).push(name); }
      });
      initMap(); initDrawEvents(); wire();

      var q = new URLSearchParams(window.location.search);
      var qm = q.get('mode'), qa = q.get('area');
      if ((qm === 'official' || qm === 'vibe') && qa && isKnown(qm, qa)) { S.heat.mode = qm; S.heat.area = qa; }
      S.area = pickRandom(S.mode);
      refreshPick();
      if (q.get('tab') === 'heat') setTab('heat'); else { setTab('play'); fitCity(false); }
      // Counts arrive after first paint; refresh whatever is showing.
      loadCounts().then(function () {
        if (S.tab === 'heat') { var keep = S.heat.area; refreshHeatControls(); S.heat.area = keep; $('dr-heat-area').value = keep; }
      });
    }).catch(function (err) {
      console.error('[draw] failed to load:', err);
      toast('Could not load the map data. Please refresh.', true);
    });
  }

  boot();
})();
