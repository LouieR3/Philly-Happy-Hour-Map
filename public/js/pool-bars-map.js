const POOL_API_BASE = window.location.hostname === 'localhost'
  ? 'http://localhost:3000'
  : 'https://philly-happy-hour-map-production.up.railway.app';
console.log(POOL_API_BASE);
// ─── Map init ─────────────────────────────────────────────────────────────────
var poolMap = L.map('pool-leaflet-map').setView([39.951, -75.163], 12);
poolMap.zoomControl.setPosition('bottomright');

var poolBasemapLayer = MappyBasemap.create(poolMap, 'dark');

var poolIsLightMode = false;

// ─── Basemap toggle functionality ─────────────────────────────────────────
function togglePoolBasemap() {
  poolBasemapLayer.remove();
  if (poolIsLightMode) {
    // Switch to dark
    poolBasemapLayer = MappyBasemap.create(poolMap, 'dark');
    poolIsLightMode = false;
    document.getElementById('pool-basemap-toggle').innerHTML = '<i class="fa-solid fa-moon"></i><span>Dark Mode</span>';
  } else {
    // Switch to light
    poolBasemapLayer = MappyBasemap.create(poolMap, 'light');
    poolIsLightMode = true;
    document.getElementById('pool-basemap-toggle').innerHTML = '<i class="fa-solid fa-sun"></i><span>Light Mode</span>';
  }
}

const poolToggleBtn = document.getElementById('pool-basemap-toggle');
if (poolToggleBtn) {
  poolToggleBtn.addEventListener('click', togglePoolBasemap);
}

// ─── Marker icon ──────────────────────────────────────────────────────────────
// Hue (the pin background) encodes payment type — see paymentColor(). The glyph
// is an 8-ball so the marker reads as "pool" at a glance; the colored ring around
// it carries the payment-type meaning.
function eightBallSvg() {
  return `<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="11" fill="black"/>
      <circle cx="12" cy="12" r="5.5" fill="white"/>
      <text x="12" y="12.4" text-anchor="middle" dominant-baseline="central"
            font-family="Arial, sans-serif" font-size="8" font-weight="700" fill="black">8</text>
    </svg>`;
}
function createPoolIcon(color = 'var(--primary)') {
  return L.divIcon({
    html: `<div class="custom-pin">
      <div class="pin-circle" style="background-color:${color};">${eightBallSvg()}</div>
      <div class="pin-tail" style="background-color:${color};"></div>
    </div>`,
    className: 'custom-fa-icon',
    iconSize: [30, 30],
    iconAnchor: [15, 30],
    popupAnchor: [0, -30],
  });
}

function paymentColor(model) {
  if (!model) return 'var(--primary)';
  const m = model.toLowerCase();
  if (m.includes('hour'))              return 'var(--bg)';        // dark indigo (hourly)
  if (m.includes('free'))              return 'var(--muted)';     // pale lavender (free)
  return 'var(--primary)';                                 // amber (per_game / default)
}

// Human-readable payment tier (used in the popup stat row and the legend).
function paymentLabel(model) {
  if (!model) return 'Per game';
  const m = model.toLowerCase();
  if (m.includes('hour')) return 'Hourly';
  if (m.includes('free')) return 'Free play';
  return 'Per game';
}

// Single source of truth for the marker legend — colors mirror paymentColor()
// so the legend can never drift from what's actually drawn on the map.
const POOL_PAYMENT_TIERS = [
  { label: 'Hourly',    color: 'var(--bg)' },
  { label: 'Free play', color: 'var(--muted)' },
  { label: 'Per game',  color: 'var(--primary)' },
];

// Decide the Price stat block from the payment model + cost fields.
function poolPriceBlock(row) {
  const m = (row.Payment_Model || '').toLowerCase();
  if (m.includes('free')) return { value: 'Free', sub: '' };
  if (m.includes('hour')) {
    return { value: row.Cost_Per_Hour ? `$${row.Cost_Per_Hour}` : '—', sub: 'per hour' };
  }
  // per game / coin-op / default all bill per game
  return row.Cost_Per_Game
    ? { value: `$${row.Cost_Per_Game}`, sub: 'per game' }
    : { value: '—', sub: 'price' };
}

// Link targets: only http(s) survive, so a "javascript:" Website can't become a live link.
// Defined in mh-escape.js; this fallback covers a cached older page without that tag.
var mhHref = window.mhHref || function (u) { try { var p = new URL(String(u || '').trim()); return (p.protocol === 'http:' || p.protocol === 'https:') ? p.href : ''; } catch (e) { return ''; } };

// Escape user-/DB-sourced strings before they enter popup innerHTML.
function escPoolHtml(s) {
  if (s === undefined || s === null) return '';
  return String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// ─── Filter state ─────────────────────────────────────────────────────────────
var poolMarkers = [];
var poolAllData = [];
var poolGeoJson = null;

function getNhFromLatLng(lat, lng, geoJson) {
  if (!geoJson || !window.turf) return null;
  const pt = turf.point([lng, lat]);
  for (const feature of geoJson.features) {
    try {
      if (turf.booleanPointInPolygon(pt, feature)) return feature.properties.LISTNAME || null;
    } catch(e) {}
  }
  return null;
}
const poolActiveFilters = {
  paymentModel: null,
  minTables:    null,
  hasHappyHour: false,
  hasLeague:    false,
  neighborhood: null,
  region:       null,
};

function applyPoolFilters() {
  poolMarkers.forEach((marker) => {
    if (!(marker instanceof L.Marker)) return;
    const passes =
      (!poolActiveFilters.paymentModel || marker.paymentModel === poolActiveFilters.paymentModel) &&
      (poolActiveFilters.minTables === null || marker.tableCount >= poolActiveFilters.minTables) &&
      (!poolActiveFilters.hasHappyHour || marker.hasHappyHour) &&
      (!poolActiveFilters.hasLeague    || marker.hasLeague) &&
      (!poolActiveFilters.neighborhood || marker.neighborhood === poolActiveFilters.neighborhood);
    if (passes) {
      if (!poolMap.hasLayer(marker)) marker.addTo(poolMap);
    } else {
      if (poolMap.hasLayer(marker)) poolMap.removeLayer(marker);
    }
  });
  if (typeof updatePoolStatus === 'function' && poolMarkers.length) updatePoolStatus();
}

function setPoolFilterLabel(buttonId, text) {
  const el = document.querySelector(`#${buttonId} .filter-label`);
  if (el) el.textContent = text;
}
function setPoolFilterActive(buttonId, isActive) {
  const btn = document.getElementById(buttonId);
  if (btn) btn.classList.toggle('filter-active', isActive);
}

// ─── Load data ────────────────────────────────────────────────────────────────
// Loading / error / empty states and the "Showing X of Y" line (map-status.js). The no-op
// fallback keeps the map working if a cached older index.html lacks the script tag.
var poolStatus = (window.MappyStatus && window.MappyStatus.create({
  noun: 'bars', mapColumnId: 'pool-map-column', listHeadingSelector: '#pool-bar-table-container h3',
  listBtnId: 'pool-list-btn', filterBarSelector: '#pool-filters',
  resetButtonIds: ['pool-mobile-filter-reset', 'pool-reset-button'],
})) || { loading: function () {}, error: function () {}, update: function () {} };

function updatePoolStatus() {
  var all = poolMarkers.filter(function (m) { return m instanceof L.Marker; });
  poolStatus.update({ shown: all.filter(function (m) { return poolMap.hasLayer(m); }).length, total: all.length });
}

poolStatus.loading();
fetch(`${POOL_API_BASE}/api/pool-bars`)
  .then(window.MappyStatus ? window.MappyStatus.json : (res) => res.json())
  .then((data) => {
    if (!Array.isArray(data)) throw new Error('unexpected response');
    poolAllData = data;

    // Populate Payment Model dropdown (coin-op intentionally excluded as an option)
    const paymentModels = [...new Set(data.map((d) => d.Payment_Model).filter(Boolean))]
      .filter((pm) => !/coin/i.test(pm))
      .sort();
    const pmOptions = document.getElementById('pool-payment-options');
    paymentModels.forEach((pm) => {
      const li = document.createElement('li');
      li.className = 'pool-payment-option';
      li.textContent = pm;
      li.addEventListener('click', () => {
        poolActiveFilters.paymentModel = pm;
        setPoolFilterLabel('pool-payment-button', pm);
        setPoolFilterActive('pool-payment-button', true);
        document.getElementById('pool-payment-dropdown').style.display = 'none';
        applyPoolFilters();
      });
      pmOptions.appendChild(li);
    });
    const allPm = document.createElement('li');
    allPm.className = 'pool-payment-option';
    allPm.textContent = 'All';
    allPm.addEventListener('click', () => {
      poolActiveFilters.paymentModel = null;
      setPoolFilterLabel('pool-payment-button', 'Payment');
      setPoolFilterActive('pool-payment-button', false);
      document.getElementById('pool-payment-dropdown').style.display = 'none';
      applyPoolFilters();
    });
    pmOptions.prepend(allPm);

    // Create markers
    const markerGroup = L.layerGroup().addTo(poolMap);
    data.forEach((row, i) => {
      const lat = parseFloat(row.Latitude);
      const lng = parseFloat(row.Longitude);
      if (isNaN(lat) || isNaN(lng)) return;
      const pay_model = row.Payment_Model;

      const color = paymentColor(row.Payment_Model);

      // ── Popup: lead with the three decision-critical facts (tables, price,
      //    payment type) as an equal-weight stat row, then subordinate the rest.
      const price     = poolPriceBlock(row);
      const tablesVal = row.Number_of_Tables ? escPoolHtml(row.Number_of_Tables) : '—';
      const payVal    = paymentLabel(row.Payment_Model);

      const statBlock = (value, label, size) => `
        <div style="background:color-mix(in srgb,var(--ink) 6%,transparent);border-radius:8px;padding:8px 4px;text-align:center;">
          <div style="font-size:${size || 16}px;font-weight:700;color:var(--ink);line-height:1.15;">${value}</div>
          <div style="font-size:10px;color:var(--muted);margin-top:2px;">${label}</div>
        </div>`;

      // Vibe: a labeled section with each descriptor as its own pill.
      const vibePills = String(row.Vibe || '')
        .split(/[,/]| and /i)
        .map((v) => v.trim())
        .filter(Boolean)
        .map((v) => `<span style="background:color-mix(in srgb,var(--ink) 8%,transparent);color:var(--ink);font-size:11px;font-weight:600;padding:3px 10px;border-radius:999px;">${escPoolHtml(v)}</span>`)
        .join('');
      const vibeSection = vibePills ? `
            <div style="margin-top:12px;">
              <div style="font-size:10px;text-transform:uppercase;letter-spacing:0.05em;color:var(--muted);margin-bottom:5px;">Vibe</div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">${vibePills}</div>
            </div>` : '';

      const chips = [];
      if (row.Has_Happy_Hour) chips.push(`<span style="background:color-mix(in srgb,var(--primary) 14%,transparent);color:var(--primary-text);font-size:11px;font-weight:600;padding:2px 8px;border-radius:999px;">Happy hour</span>`);
      if (row['Yelp Rating'])  chips.push(`<span style="background:color-mix(in srgb,var(--primary) 14%,transparent);color:var(--primary-text);font-size:11px;font-weight:600;padding:2px 8px;border-radius:999px;">★ ${escPoolHtml(row['Yelp Rating'])}</span>`);
      if (row.Has_League)      chips.push(`<span style="background:var(--surface2);color:var(--ink);font-size:11px;font-weight:600;padding:2px 8px;border-radius:999px;">League</span>`);

      const popupContent = `
        <div style="font-family:'Red Hat Text',sans-serif;width:240px;border-radius:8px;overflow:hidden;">
          <div style="background:var(--surface2);padding:12px 16px;">
            <p style="margin:0;font-size:15px;font-weight:600;color:var(--ink);">🎱 ${escPoolHtml(row.Name || '—')}</p>
            ${row.Neighborhood ? `<p style="margin:3px 0 0;font-size:12px;color:var(--muted);">${escPoolHtml(row.Neighborhood)}</p>` : ''}
          </div>
          <div style="padding:12px 14px;background:var(--surface);color:var(--ink);">
            <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;">
              ${statBlock(tablesVal, 'tables')}
              ${statBlock(escPoolHtml(price.value), price.sub || 'price')}
              ${statBlock(payVal, 'payment', 13)}
            </div>
            ${vibeSection}
            ${chips.length ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;">${chips.join('')}</div>` : ''}
            ${mhHref(row.Website) ? `<a href="${escPoolHtml(mhHref(row.Website))}" target="_blank" rel="noopener noreferrer" style="display:inline-block;margin-top:10px;font-size:12px;color:var(--primary-text);text-decoration:none;">Visit website →</a>` : ''}
          </div>
        </div>`;

      const marker = L.marker([lat, lng], {
        icon: createPoolIcon(color)
      }).bindPopup(function () {
        return popupContent + (window.MappySite && row.Name ? MappySite.strip('pl', { n: row.Name, p: [lat, lng] }, { rows: [row] }) : '');
      }, { maxWidth: 260 });
      marker.paymentModel = row.Payment_Model || null;
      marker.tableCount   = row.Number_of_Tables ? Number(row.Number_of_Tables) : 0;
      marker.hasHappyHour = !!row.Has_Happy_Hour;
      marker.hasLeague    = !!row.Has_League;
      marker.name         = row.Name;
      marker.rowIndex     = i;
      marker.neighborhood = row.Neighborhood || null;
      marker.region       = row.Philly_Region || null;
      poolMarkers.push(marker);
      marker.addTo(poolMap);
      markerGroup.addLayer(marker);
    });

    populatePoolTable(data);
    if (window._poolDrawerSetData) window._poolDrawerSetData(data);
    updatePoolStatus();

    // ── Custom map search overlay ──────────────────────────────────────────
    const PoolSearchControl = L.Control.extend({
      options: { position: 'topleft' },
      onAdd: function() {
        const c = L.DomUtil.create('div', 'map-search-control');
        c.innerHTML = '<input type="text" id="pool-map-search-field" placeholder="Search bars\u2026" autocomplete="off" /><ul id="pool-map-search-list"></ul>';
        L.DomEvent.disableClickPropagation(c);
        L.DomEvent.disableScrollPropagation(c);
        return c;
      }
    });
    poolMap.addControl(new PoolSearchControl());

    // ── Marker legend: maps pin color → payment type so the hue encoding is
    //    legible. Without this, the color logic is invisible to users.
    const PoolLegendControl = L.Control.extend({
      options: { position: 'bottomleft' },
      onAdd: function() {
        const c = L.DomUtil.create('div', 'pool-legend-control');
        c.innerHTML =
          '<div class="pool-legend-title">Payment type</div>' +
          POOL_PAYMENT_TIERS.map(t =>
            `<div class="pool-legend-row"><span class="pool-legend-dot" style="background:${t.color};"></span>${t.label}</div>`
          ).join('') +
          '<div class="pool-legend-note">Number on pin = tables</div>';
        L.DomEvent.disableClickPropagation(c);
        return c;
      }
    });
    poolMap.addControl(new PoolLegendControl());

    document.getElementById('pool-map-search-field').addEventListener('input', function() {
      const q = this.value.trim().toLowerCase();
      const list = document.getElementById('pool-map-search-list');
      list.innerHTML = '';
      if (q.length < 2) return;
      poolMarkers
        .filter(m => m.name && m.name.toLowerCase().includes(q))
        .slice(0, 8)
        .forEach(m => {
          const li = document.createElement('li');
          li.textContent = m.name;
          li.addEventListener('click', () => {
            poolMap.setView(m.getLatLng(), 16);
            m.openPopup();
            document.getElementById('pool-map-search-field').value = m.name;
            list.innerHTML = '';
          });
          list.appendChild(li);
        });
    });

    document.addEventListener('click', function(e) {
      const field = document.getElementById('pool-map-search-field');
      const list  = document.getElementById('pool-map-search-list');
      if (field && list && !field.contains(e.target) && !list.contains(e.target)) {
        list.innerHTML = '';
      }
    });

    // ── GeoJSON-based Region + Neighborhood filters for pool bars ─────────
    fetch('assets/philadelphia-neighborhoods.geojson')
      .then(r => r.json())
      .then(function(geoJson) {
        poolGeoJson = geoJson;
        const nhHasMarker     = {};  // LISTNAME → feature
        const regionHasMarker = {};  // GENERAL_AREA → [features]

        poolMarkers.forEach(function(marker) {
          const pt = turf.point([marker.getLatLng().lng, marker.getLatLng().lat]);
          geoJson.features.forEach(function(feature) {
            try {
              if (turf.booleanPointInPolygon(pt, feature)) {
                const name   = feature.properties.LISTNAME;
                const region = (feature.properties.GENERAL_AREA || '').trim();
                if (!nhHasMarker[name]) nhHasMarker[name] = feature;
                if (region) {
                  if (!regionHasMarker[region]) regionHasMarker[region] = [];
                  regionHasMarker[region].push(feature);
                }
              }
            } catch(e) {}
          });
        });

        function zoomPoolToFeatures(features) {
          const bbox = turf.bbox(turf.featureCollection(features));
          poolMap.fitBounds([[bbox[1], bbox[0]], [bbox[3], bbox[2]]], { padding: [30, 30] });
        }

        const POOL_DD_STYLE = 'padding:7px 12px;cursor:pointer;color:var(--ink);';
        const POOL_DD_HOVER_IN  = function() { this.style.background = 'color-mix(in srgb,var(--ink) 8%,transparent)'; };
        const POOL_DD_HOVER_OUT = function() { this.style.background = ''; };

        function makeLi(text, onClick) {
          const li = document.createElement('li');
          li.style.cssText = POOL_DD_STYLE;
          li.textContent   = text;
          li.addEventListener('mouseover', POOL_DD_HOVER_IN);
          li.addEventListener('mouseout',  POOL_DD_HOVER_OUT);
          li.addEventListener('click', onClick);
          return li;
        }

        // ── Region dropdown ───────────────────────────────────────────────
        const regionOpts    = document.getElementById('pool-region-options');
        const sortedRegions = Object.keys(regionHasMarker).sort();

        regionOpts.appendChild(makeLi('All', () => {
          poolActiveFilters.region      = null;
          poolActiveFilters.neighborhood = null;
          setPoolFilterLabel('pool-region-button', 'Region');
          setPoolFilterActive('pool-region-button', false);
          document.getElementById('pool-region-dropdown').style.display = 'none';
          buildPoolNeighborhoodList(nhHasMarker, null);
          applyPoolFilters();
          poolMap.setView([39.951, -75.163], 12);
        }));

        sortedRegions.forEach(region => {
          regionOpts.appendChild(makeLi(region, () => {
            poolActiveFilters.region      = region;
            poolActiveFilters.neighborhood = null;
            setPoolFilterLabel('pool-region-button', region);
            setPoolFilterActive('pool-region-button', true);
            document.getElementById('pool-region-dropdown').style.display = 'none';
            buildPoolNeighborhoodList(nhHasMarker, region);
            applyPoolFilters();
            zoomPoolToFeatures(regionHasMarker[region]);
          }));
        });

        setupPoolDropdown('pool-region-button', 'pool-region-dropdown');

        // ── Neighborhood dropdown ─────────────────────────────────────────
        function buildPoolNeighborhoodList(nhMap, filterRegion) {
          const opts  = document.getElementById('pool-neighborhood-options');
          opts.innerHTML = '';

          opts.appendChild(makeLi('All', () => {
            poolActiveFilters.neighborhood = null;
            setPoolFilterLabel('pool-neighborhood-button', 'Neighborhood');
            setPoolFilterActive('pool-neighborhood-button', false);
            document.getElementById('pool-neighborhood-dropdown').style.display = 'none';
            applyPoolFilters();
          }));

          let names = Object.keys(nhMap).sort();
          if (filterRegion) {
            names = names.filter(n => (nhMap[n].properties.GENERAL_AREA || '').trim() === filterRegion);
          }

          names.forEach(name => {
            const feature = nhMap[name];
            opts.appendChild(makeLi(name, () => {
              poolActiveFilters.neighborhood = name;
              setPoolFilterLabel('pool-neighborhood-button', name);
              setPoolFilterActive('pool-neighborhood-button', true);
              document.getElementById('pool-neighborhood-dropdown').style.display = 'none';
              applyPoolFilters();
              zoomPoolToFeatures([feature]);
            }));
          });
        }

        buildPoolNeighborhoodList(nhHasMarker, null);
        setupPoolDropdown('pool-neighborhood-button', 'pool-neighborhood-dropdown');

        // Mobile filter options
        if (typeof populatePoolMobileFilterOptions === 'function') {
          populatePoolMobileFilterOptions({
            neighborhoods: Object.keys(nhHasMarker).sort(),
            regions:       sortedRegions,
          });
        }
      });
  })
  .catch((err) => { console.error('Failed to load pool bars:', err); poolStatus.error(); });

// ─── Card sidebar population ──────────────────────────────────────────────────
function populatePoolTable(data) {
  const list = document.getElementById('pool-bar-list');
  list.innerHTML = '';
  const photoTargets = new Map();

  // Keep the caller's order when "Near Me" is active (already distance-sorted);
  // otherwise default to most-tables-first.
  const sorted = window.mappyUserLocation
    ? [...data]
    : [...data].sort((a, b) => (Number(b.Number_of_Tables) || 0) - (Number(a.Number_of_Tables) || 0));
  sorted.forEach((row) => {
    if (!row.Name) return;

    const pmLower = (row.Payment_Model || '').toLowerCase();
    const cost = pmLower.includes('hour')
      ? (row.Cost_Per_Hour ? `$${row.Cost_Per_Hour}/hr` : null)
      : (row.Cost_Per_Game ? `$${row.Cost_Per_Game}` : null);

    const payLabel = row.Payment_Model || '';

    // Each tag ends up in innerHTML below, so every database value is escaped here.
    const tags = [
      row.Number_of_Tables ? `🎱 ${escPoolHtml(row.Number_of_Tables)} table${row.Number_of_Tables !== 1 ? 's' : ''}` : null,
      payLabel ? `<span style="font-weight:600;">${escPoolHtml(payLabel)}${cost ? ' · ' + escPoolHtml(cost) : ''}</span>` : null,
      row['Yelp Rating'] ? `⭐ ${escPoolHtml(row['Yelp Rating'])}` : null,
      row.Price ? escPoolHtml(row.Price) : null,
    ].filter(Boolean);

    const card = document.createElement('div');
    card.className = 'bar-card';

    const placeholder = document.createElement('div');
    placeholder.className = 'bar-card-thumb-placeholder';
    placeholder.innerHTML = '<i class="fa-solid fa-circle-dot"></i>';
    photoTargets.set(row.Name, placeholder);

    const body = document.createElement('div');
    body.className = 'bar-card-body';
    body.innerHTML = `
      <div class="bar-card-name">${escPoolHtml(row.Name)}</div>
      <div class="bar-card-address">${escPoolHtml(row.Address || row.Neighborhood || '')}</div>
      <div class="bar-card-tags">${tags.map(t => `<span class="bar-card-tag">${t}</span>`).join('')}</div>`;

    card.appendChild(placeholder);
    card.appendChild(body);
    card.addEventListener('click', () => {
      const marker = poolMarkers.find((m) => m.name === row.Name);
      if (marker) {
        poolMap.setView(marker.getLatLng(), 16);
        marker.openPopup();
        const sheet = document.getElementById('pool-table-column');
        if (sheet) sheet.classList.remove('sheet-open');
      }
    });
    list.appendChild(card);
  });

  fetchPoolPhotos(photoTargets);
}

async function fetchPoolPhotos(nameToEl) {
  if (!nameToEl.size) return;
  try {
    const names = [...nameToEl.keys()];
    const res = await fetch(`${POOL_API_BASE}/api/bar-photos?names=${encodeURIComponent(names.join('|'))}`);
    const metaMap = await res.json();
    Object.entries(metaMap).forEach(([name, meta]) => {
      const el = nameToEl.get(name);
      if (!el || !meta.photos?.length) return;
      const img = document.createElement('img');
      img.className = 'bar-card-thumb';
      img.src = meta.photos[0];
      img.alt = name;
      el.replaceWith(img);
    });
  } catch (e) {
    console.warn('[bar-photos]', e.message);
  }
}
// ── Pool bar search (prepopulate from bars collection) ────────────────────
const poolSearchInput = document.getElementById('pool-search-input');
const poolSearchResultsList = document.getElementById('pool-search-results-list');

// Only set up search if elements exist (for admin panel)
if (poolSearchInput && poolSearchResultsList) {
  poolSearchInput.addEventListener('input', async (e) => {
      const q = e.target.value.trim();
      if (q.length < 2) {
          poolSearchResultsList.innerHTML = '';
          return;
      }

      try {
          const res = await fetch(`${POOL_API_BASE}/api/search-bars?q=${encodeURIComponent(q)}`);
          const bars = await res.json();

          poolSearchResultsList.innerHTML = '';
          bars.forEach(bar => {
              const li = document.createElement('li');
              li.style.padding = '10px';
              li.style.cursor = 'pointer';
              li.style.borderBottom = '1px solid var(--mh-line)';
              li.innerHTML = `<strong>${escPoolHtml(bar.Name)}</strong><br><small style="color:var(--muted)">${escPoolHtml(bar.Address)}</small>`;
              
              li.onclick = () => {
                  document.getElementById('pool-business-name').value = bar.Name || '';
                  document.getElementById('pool-street-address').value = bar.Address || '';
                  document.getElementById('pool-lat').value = bar.Latitude || '';
                  document.getElementById('pool-lng').value = bar.Longitude || '';
                  const nh = getNhFromLatLng(bar.Latitude, bar.Longitude, poolGeoJson);
                  document.getElementById('pool-neighborhood-input').value = nh || '';
                  document.getElementById("pool-yelp-alias").value = bar["Yelp Alias"] || "";

                  if (bar["Sunday"]) document.getElementById("pool-Sunday").value = bar.Sunday;
                  if (bar["Monday"]) document.getElementById("pool-Monday").value = bar.Monday;
                  if (bar["Tuesday"]) document.getElementById("pool-Tuesday").value = bar.Tuesday;
                  if (bar["Wednesday"]) document.getElementById("pool-Wednesday").value = bar.Wednesday;
                  if (bar["Thursday"]) document.getElementById("pool-Thursday").value = bar.Thursday;
                  if (bar["Friday"]) document.getElementById("pool-Friday").value = bar.Friday;
                  if (bar["Saturday"]) document.getElementById("pool-Saturday").value = bar.Saturday;
                  poolSearchInput.value = bar.Name;
                  poolSearchResultsList.innerHTML = '';
              };
              poolSearchResultsList.appendChild(li);
          });
      } catch (err) {
          console.error('Search error:', err);
      }
  });

  document.addEventListener('click', (e) => {
    const poolSearchResults = document.getElementById('pool-search-results');
    if (poolSearchResults &&
        !poolSearchInput.contains(e.target) && !poolSearchResults.contains(e.target)) {
      poolSearchResultsList.innerHTML = '';
    }
  });
}

// ─── Card search ─────────────────────────────────────────────────────────────
document.getElementById('pool-bar-search').addEventListener('input', (e) => {
  const q = e.target.value.toLowerCase();
  document.querySelectorAll('#pool-bar-list .bar-card').forEach((card) => {
    card.style.display = card.textContent.toLowerCase().includes(q) ? '' : 'none';
  });
});

// ─── Dropdown toggles ─────────────────────────────────────────────────────────
function setupPoolDropdown(buttonId, dropdownId) {
  const btn = document.getElementById(buttonId);
  const dd  = document.getElementById(dropdownId);
  if (!btn || !dd) return;
  btn.addEventListener('click', () => {
    const visible = dd.style.display === 'block';
    document.querySelectorAll('#pool-filters [id$="-dropdown"]').forEach((el) => (el.style.display = 'none'));
    dd.style.display = visible ? 'none' : 'block';
  });
  document.addEventListener('click', (e) => {
    if (!btn.contains(e.target) && !dd.contains(e.target)) dd.style.display = 'none';
  });
}
setupPoolDropdown('pool-payment-button', 'pool-payment-dropdown');
setupPoolDropdown('pool-tables-button',  'pool-tables-dropdown');

// Tables filter options (static in HTML)
document.querySelectorAll('.pool-tables-option').forEach((opt) => {
  opt.addEventListener('click', () => {
    const val = opt.getAttribute('data-value');
    if (val === 'All') {
      poolActiveFilters.minTables = null;
      setPoolFilterLabel('pool-tables-button', 'Tables');
      setPoolFilterActive('pool-tables-button', false);
    } else {
      poolActiveFilters.minTables = parseInt(val);
      setPoolFilterLabel('pool-tables-button', `${val}+ Tables`);
      setPoolFilterActive('pool-tables-button', true);
    }
    document.getElementById('pool-tables-dropdown').style.display = 'none';
    applyPoolFilters();
  });
});

// Happy Hour toggle
const poolHhBtn = document.getElementById('pool-hh-button');
if (poolHhBtn) {
  poolHhBtn.addEventListener('click', () => {
    poolActiveFilters.hasHappyHour = !poolActiveFilters.hasHappyHour;
    setPoolFilterActive('pool-hh-button', poolActiveFilters.hasHappyHour);
    applyPoolFilters();
  });
}

// League toggle
const poolLeagueBtn = document.getElementById('pool-league-button');
if (poolLeagueBtn) {
  poolLeagueBtn.addEventListener('click', () => {
    poolActiveFilters.hasLeague = !poolActiveFilters.hasLeague;
    setPoolFilterActive('pool-league-button', poolActiveFilters.hasLeague);
    applyPoolFilters();
  });
}

// Reset
document.getElementById('pool-reset-button').addEventListener('click', () => {
  poolActiveFilters.paymentModel  = null;
  poolActiveFilters.minTables     = null;
  poolActiveFilters.hasHappyHour  = false;
  poolActiveFilters.hasLeague     = false;
  poolActiveFilters.neighborhood  = null;
  poolActiveFilters.region        = null;
  setPoolFilterLabel('pool-payment-button',      'Payment');
  setPoolFilterActive('pool-payment-button',     false);
  setPoolFilterLabel('pool-tables-button',       'Tables');
  setPoolFilterActive('pool-tables-button',      false);
  setPoolFilterLabel('pool-region-button',       'Region');
  setPoolFilterActive('pool-region-button',      false);
  setPoolFilterLabel('pool-neighborhood-button', 'Neighborhood');
  setPoolFilterActive('pool-neighborhood-button',false);
  setPoolFilterActive('pool-hh-button',          false);
  setPoolFilterActive('pool-league-button',      false);
  poolMap.setView([39.951, -75.163], 12);
  applyPoolFilters();
});

// ─── Add / Edit modals ────────────────────────────────────────────────────────
// 2026-12-24: the shared form (bar-form.js, through site-kit.js) replaced the two dialogs in index.html.
// Those stay as the fallback for when site-kit.js did not load.
function openPoolAdd() {
  if (window.MappySite) return MappySite.add('pl');
  new bootstrap.Modal(document.getElementById('addPoolBarModal')).show();
}
function openPoolEdit() {
  if (window.MappySite) return MappySite.fix('pl', poolAllData);
  new bootstrap.Modal(document.getElementById('editPoolBarModal')).show();
}
document.getElementById('add-pool-bar-button').addEventListener('click', openPoolAdd);
document.getElementById('edit-pool-bar-button').addEventListener('click', openPoolEdit);

// Mobile buttons for Add/Edit Pool Bars (visible only on mobile)
const poolMobileAddBtn = document.getElementById('pool-mobile-add-btn');
const poolMobileEditBtn = document.getElementById('pool-mobile-edit-btn');
if (poolMobileAddBtn) {
  poolMobileAddBtn.addEventListener('click', openPoolAdd);
}
if (poolMobileEditBtn) {
  poolMobileEditBtn.addEventListener('click', openPoolEdit);
}

// Philly toggle in add pool bar form
document.querySelectorAll('input[name="poolIsPhiladelphia"]').forEach((radio) => {
  radio.addEventListener('change', () => {
    const isPhilly = document.getElementById('pool-philly-yes').checked;
    document.getElementById('pool-city-state-zip-fields').style.display = isPhilly ? 'none' : 'block';
  });
});

// Cost field visibility based on payment model
document.getElementById('pool-payment-model-select').addEventListener('change', function () {
  const v = this.value;
  document.getElementById('pool-cost-game-field').style.display = (v === 'Coin-op' || v === 'Per Game') ? 'block' : 'none';
  document.getElementById('pool-cost-hour-field').style.display = (v === 'Hourly') ? 'block' : 'none';
});

// ── Form submission throttling ─────────────────────────────────────────────
// Helper to prevent duplicate/rapid form submissions
function createThrottledPoolSubmitter(cooldownMs = 1000) {
  let isSubmitting = false;
  let lastSubmitTime = 0;
  
  return function(formElement, submitFn) {
    return async function(event) {
      event.preventDefault();
      
      const now = Date.now();
      if (isSubmitting || (now - lastSubmitTime) < cooldownMs) {
        console.warn('Form submission throttled — please wait before submitting again');
        return;
      }
      
      isSubmitting = true;
      const submitBtn = formElement.querySelector('button[type="submit"]');
      const originalText = submitBtn ? submitBtn.textContent : '';
      
      try {
        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.textContent = 'Submitting...';
        }
        
        await submitFn(event);
        lastSubmitTime = Date.now();
      } catch (error) {
        console.error('Submission error:', error);
      } finally {
        isSubmitting = false;
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = originalText;
        }
      }
    };
  };
}

const throttlePoolSubmit = createThrottledPoolSubmitter(1500); // 1.5 second cooldown

// POSTs a submission and THROWS unless the server accepted it. A 400/401/429/500 still has a
// JSON body, so `.then(r => r.json())` alone read it fine and the form reported success,
// cleared itself and closed. Callers keep the form open on a throw.
async function postPoolSubmission(url, payload) {
  const response = await window.authedFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  let data = null;
  try { data = await response.json(); } catch (e) { /* non-JSON body, e.g. a proxy error page */ }
  if (!response.ok) {
    const err = new Error((data && data.error) || 'Server error (' + response.status + ')');
    err.status = response.status;
    throw err;
  }
  return data;
}

// What to tell the user when a submission was not accepted.
function poolSubmissionErrorMessage(err, what) {
  if (err && err.status === 401) return 'Your sign-in expired. Please sign in again and resubmit.';
  if (err && err.status === 429) return 'Too many submissions. Please wait a minute and try again.';
  if (err && err.status === 400 && err.message) return err.message;
  return 'There was an error submitting your ' + what + '. Your entries are still here, so please try again.';
}

// Submit new pool bar
const poolSubmissionForm = document.getElementById('pool-bar-submission-form');
poolSubmissionForm.addEventListener('submit', throttlePoolSubmit(poolSubmissionForm, async function (e) {
  e.preventDefault();
  // Submission gating (SCOPE Phase 2): only authenticated users can contribute.
  if (typeof window.requireSignIn === 'function' && !window.requireSignIn('Please sign in to submit a pool bar.')) return;
  const isPhilly      = document.getElementById('pool-philly-yes').checked;
  const streetAddress = document.getElementById('pool-street-address').value;
  
  let lat = parseFloat(document.getElementById('pool-lat').value) || null;
  let lng = parseFloat(document.getElementById('pool-lng').value) || null;
  
  // Check if we have initial coords from search result (means streetAddress is already full)
  const hadInitialCoords = lat && lng;
  
  // Define city, state, zip outside if block so they're always available
  let city  = isPhilly ? 'Philadelphia' : document.getElementById('pool-address-city').value;
  let state = isPhilly ? 'PA' : document.getElementById('pool-address-state').value;
  let zip   = isPhilly ? '' : document.getElementById('pool-address-zip').value;
  
  let fullAddress = streetAddress;
  if (!lat || !lng) {
    fullAddress = `${streetAddress}, ${city}, ${state}${zip ? ' ' + zip : ''}`;
    
    try {
      const geo = await fetch(`${POOL_API_BASE}/api/geocode?address=${encodeURIComponent(fullAddress)}`);
      const gd  = await geo.json();
      lat = gd.lat; lng = gd.lng;
    } catch (_) {}
  }

  // If we had initial coords from search, don't duplicate city/state/zip in submission
  if (hadInitialCoords) {
    city = '';
    state = '';
    zip = '';
  }

  const neighborhood = (isPhilly && lat && lng) ? (getNhFromLatLng(lat, lng, poolGeoJson) || '') : '';

  const payModel = document.getElementById('pool-payment-model-select').value;
  const submission = {
    name:          document.getElementById('pool-business-name').value,
    yelpAlias:     document.getElementById('pool-yelp-alias').value || null,
    streetAddress, city, state, zip, Latitude: lat, Longitude: lng,
    neighborhood,
    numTables:     document.getElementById('pool-num-tables').value || null,
    paymentModel:  payModel,
    costPerGame:   document.getElementById('pool-cost-per-game').value || null,
    costPerHour:   document.getElementById('pool-cost-per-hour').value || null,
    notes:         document.getElementById('pool-sub-notes').value,
  };

  try {
    await postPoolSubmission(`${POOL_API_BASE}/submit-pool-bar`, submission);
  } catch (err) {
    // Not accepted: say so and leave the form (and the user's typing) in place.
    console.error('Submit pool bar failed:', err);
    siteToast(poolSubmissionErrorMessage(err, 'pool bar'), 'error');
    return;
  }
  siteToast('Your pool bar has been submitted for review. Thanks!');
  document.getElementById('pool-bar-submission-form').reset();
  document.getElementById('pool-cost-game-field').style.display = 'none';
  document.getElementById('pool-cost-hour-field').style.display = 'none';
  bootstrap.Modal.getInstance(document.getElementById('addPoolBarModal')).hide();
}));

// Edit pool bar — search
// Note: uses 'pool-edit-search-results' to avoid ID collision with add modal
const poolSearchBar      = document.getElementById('pool-search-bar');
const poolEditResultsEl  = document.getElementById('pool-edit-search-results');
const poolEditFields     = document.getElementById('pool-edit-fields');
 
if (poolSearchBar) {
  poolSearchBar.addEventListener('input', async () => {
    const q = poolSearchBar.value.trim().toLowerCase();
    poolEditResultsEl.innerHTML = '';
    if (q.length < 2) return;
 
    // First try poolAllData (already loaded from /api/pool-bars)
    let matches = poolAllData.filter((d) => d.Name && d.Name.toLowerCase().includes(q));
 
    // If poolAllData is empty (not yet loaded), fetch from API
    if (poolAllData.length === 0) {
      try {
        const res  = await fetch(`${POOL_API_BASE}/api/pool-bars`);
        const data = await res.json();
        poolAllData = data;
        matches = data.filter((d) => d.Name && d.Name.toLowerCase().includes(q));
      } catch (err) {
        console.error('Pool bar fetch error:', err);
      }
    }
 
    matches.forEach((bar) => {
      const li = document.createElement('li');
      li.className = 'search-option';
      li.style.cssText = 'cursor:pointer;padding:8px 4px;border-bottom:1px solid var(--mh-line);';
      li.innerHTML = `<strong>${escPoolHtml(bar.Name)}</strong><br><small style="color:var(--muted);">${escPoolHtml(bar.Address)}</small>`;
      li.addEventListener('click', () => {
        document.getElementById('pool-edit-name').value          = bar.Name;
        document.getElementById('pool-edit-address').value       = bar.Address || '';
        document.getElementById('pool-edit-num-tables').value    = bar.Number_of_Tables || '';
        document.getElementById('pool-edit-payment-model').value = bar.Payment_Model || '';
        document.getElementById('pool-edit-cost-per-game').value = bar.Cost_Per_Game || '';
        document.getElementById('pool-edit-cost-per-hour').value = bar.Cost_Per_Hour || '';
        document.getElementById('pool-edit-original-id').value   = bar._id || '';
        // Keep the bar's real name: the name box is editable (see the Quizzo edit form).
        document.getElementById('pool-edit-original-name').value = bar.Name || '';
        updateEditCostFields(bar.Payment_Model || '');
        poolEditSnapshot = readPoolEditFields();
        poolEditFields.style.display = 'block';
        poolEditResultsEl.innerHTML  = '';
        poolSearchBar.value = bar.Name;
      });
      poolEditResultsEl.appendChild(li);
    });
  });
}

// Edit modal — cost field visibility
function updateEditCostFields(val) {
  const v = (val || '').toLowerCase();
  document.getElementById('pool-edit-cost-game-field').style.display = v.includes('game') ? 'block' : 'none';
  document.getElementById('pool-edit-cost-hour-field').style.display = v.includes('hour') ? 'block' : 'none';
}

document.getElementById('pool-edit-payment-model').addEventListener('change', function() {
  updateEditCostFields(this.value);
});

// Submit pool bar edit
// What the form held when the bar was picked, so submit can send only real changes.
let poolEditSnapshot = null;
function readPoolEditFields() {
  const val = (id) => { const el = document.getElementById(id); return el ? String(el.value || '').trim() : ''; };
  return {
    Name:             val('pool-edit-name'),
    Address:          val('pool-edit-address'),
    Number_of_Tables: val('pool-edit-num-tables'),
    Payment_Model:    val('pool-edit-payment-model'),
    Cost_Per_Game:    val('pool-edit-cost-per-game'),
    Cost_Per_Hour:    val('pool-edit-cost-per-hour'),
  };
}
const poolEditForm = document.getElementById('pool-edit-form');
poolEditForm.addEventListener('submit', throttlePoolSubmit(poolEditForm, async function (e) {
  e.preventDefault();
  // Submission gating (SCOPE Phase 2): only authenticated users can contribute.
  if (typeof window.requireSignIn === 'function' && !window.requireSignIn('Please sign in to suggest an edit.')) return;
  const originalId   = document.getElementById('pool-edit-original-id').value;
  const originalName = document.getElementById('pool-edit-original-name').value
    || document.getElementById('pool-edit-name').value;

  // Send only what changed since the bar was picked (it used to send every field, so an
  // approval rewrote the whole bar with whatever the form held).
  const now = readPoolEditFields();
  const was = poolEditSnapshot || {};
  const changes = {};
  Object.keys(now).forEach((key) => {
    if (now[key] !== '' && now[key] !== was[key]) changes[key] = now[key];
  });
  const notes = document.getElementById('pool-edit-notes').value;

  if (!Object.keys(changes).length && !notes.trim()) {
    siteToast("You haven't changed anything yet. Edit a field or add a note, then submit.", 'error');
    return;
  }

  try {
    await postPoolSubmission(`${POOL_API_BASE}/submit-pool-bar-edit`, { originalId, originalName, changes, notes });
  } catch (err) {
    console.error('Pool edit submission failed:', err);
    siteToast(poolSubmissionErrorMessage(err, 'edit'), 'error');
    return;
  }
  siteToast('Edit submitted for review. Thanks!');
  poolEditSnapshot = null;
  document.getElementById('pool-edit-form').reset();
  poolEditFields.style.display = 'none';
  bootstrap.Modal.getInstance(document.getElementById('editPoolBarModal')).hide();
}));
// ── Pool bars mobile bottom drawer ─────────────────────────────────────────
(function() {
  var drawerData = [];

  function openPoolDrawer() {
    document.getElementById('pool-drawer').classList.add('open');
    document.getElementById('pool-drawer-backdrop').classList.add('open');
    renderPoolDrawerCards(drawerData);
  }

  function closePoolDrawer() {
    const drawerEl = document.getElementById('pool-drawer');
    const backdropEl = document.getElementById('pool-drawer-backdrop');
    if (drawerEl) {
      drawerEl.classList.remove('open');
    }
    if (backdropEl) {
      backdropEl.classList.remove('open');
    }
  }

  function renderPoolDrawerCards(data) {
    var row = document.getElementById('pool-drawer-cards');
    var q = (document.getElementById('pool-drawer-search').value || '').toLowerCase();
    row.innerHTML = '';

    var filtered = data.filter(function(bar) {
      if (!bar.Name) return false;
      if (!q) return true;
      return JSON.stringify(bar).toLowerCase().includes(q);
    });

    if (filtered.length === 0) {
      row.innerHTML = '<p style="color:var(--muted);padding:20px;font-size:0.85rem;">No bars match.</p>';
      return;
    }

    // Track placeholder elements for photo injection
    var photoTargets = new Map();

    filtered.forEach(function(bar) {
      var card = document.createElement('div');
      card.className = 'drawer-card';

      var placeholder = document.createElement('div');
      placeholder.className = 'drawer-card-thumb-placeholder';
      placeholder.innerHTML = '<i class="fa-solid fa-circle-dot"></i>';
      photoTargets.set(bar.Name, placeholder);

      var cost = /hour/i.test(bar.Payment_Model || '')
        ? (bar.Cost_Per_Hour ? '$' + bar.Cost_Per_Hour + '/hr' : bar.Payment_Model)
        : (bar.Cost_Per_Game ? '$' + bar.Cost_Per_Game + '/game' : (bar.Payment_Model || ''));

      var body = document.createElement('div');
      body.className = 'drawer-card-body';
      body.innerHTML =
          '<div class="drawer-card-name">' + escPoolHtml(bar.Name) + '</div>' +
          (bar.Neighborhood ? '<div class="drawer-card-meta">' + escPoolHtml(bar.Neighborhood) + '</div>' : '') +
          (cost ? '<div class="drawer-card-tags"><span class="drawer-card-tag">🎱 ' + escPoolHtml(cost) + '</span></div>' : '') +
          (bar.Vibe ? '<div class="drawer-card-tags"><span class="drawer-card-tag">' + escPoolHtml(bar.Vibe) + '</span></div>' : '') +
        '';

      card.appendChild(placeholder);
      card.appendChild(body);

      card.addEventListener('click', function() {
        var marker = poolMarkers.find(function(m) { return m.name === bar.Name; });
        if (marker) {
          closePoolDrawer();
          poolMap.setView(marker.getLatLng(), 16);
          marker.openPopup();
        }
      });

      row.appendChild(card);
    });

    // Fetch and apply photos to drawer cards
    if (photoTargets.size > 0) {
      fetchPoolPhotosForDrawer(photoTargets);
    }
  }

  // Fetch photos for drawer cards and inject them
  async function fetchPoolPhotosForDrawer(nameToEl) {
    if (!nameToEl.size) return;
    try {
      const names = [...nameToEl.keys()];
      const res = await fetch(`${POOL_API_BASE}/api/bar-photos?names=${encodeURIComponent(names.join('|'))}`);
      const metaMap = await res.json();
      Object.entries(metaMap).forEach(([name, meta]) => {
        const el = nameToEl.get(name);
        if (!el || !meta.photos?.length) return;
        const img = document.createElement('img');
        img.className = 'drawer-card-thumb';
        img.src = meta.photos[0];
        img.alt = name;
        img.loading = 'lazy';
        el.replaceWith(img);
      });
    } catch (e) {
      console.warn('[pool-drawer-photos]', e.message);
    }
  }

  window._poolDrawerSetData = function(data) {
    drawerData = data;
  };

  // Defer initialization until drawer elements are in DOM
  // Use longer timeout to ensure all DOM is ready
  setTimeout(function() {
    var listBtn  = document.getElementById('pool-list-btn');
    var closeBtn = document.getElementById('pool-drawer-close');
    var backdrop = document.getElementById('pool-drawer-backdrop');
    var search   = document.getElementById('pool-drawer-search');
    var drawer   = document.getElementById('pool-drawer');
    var headerEl = document.querySelector('#pool-drawer .drawer-header');

    if (listBtn) {
      listBtn.addEventListener('click', function() {
        openPoolDrawer();
      });
    }
    
    if (closeBtn) {
      closeBtn.addEventListener('click', function(e) {
        e.preventDefault();
        e.stopPropagation();
        closePoolDrawer();
      });
    } else {
      console.warn('[Pool Drawer] Close button NOT found with ID pool-drawer-close');
      var allCloseButtons = document.querySelectorAll('#pool-drawer .drawer-close');
      allCloseButtons.forEach(function(btn, idx) {
        btn.addEventListener('click', function(e) {
          e.preventDefault();
          e.stopPropagation();
          closePoolDrawer();
        });
      });
    }
    
    if (backdrop) {
      backdrop.addEventListener('click', function(e) {
        e.stopPropagation();
        closePoolDrawer();
      });
    }
    
    if (search) {
      search.addEventListener('input', function(e) {
        renderPoolDrawerCards(drawerData);
      });
    } else {
      console.warn('[Pool Drawer] Search input NOT found');
    }
    
    // Keyboard close on Escape
    if (drawer) {
      document.addEventListener('keydown', function(e) {
        if (e.key === 'Escape') {
          closePoolDrawer();
        }
      });
    }
  }, 500);
})();

// ── Location services: "Near Me" (SCOPE Phase 3) ────────────────────────────
if (window.LocationServices) {
  window.LocationServices.attach({
    map:           poolMap,
    getData:       function () { return poolAllData; },
    getLatLng:     function (r) { return [r.Latitude, r.Longitude]; },
    getName:       function (r) { return r.Name; },
    renderList:    function (d) { populatePoolTable(d); },
    setDrawerData: function (d) { if (window._poolDrawerSetData) window._poolDrawerSetData(d); },
    listSelectors: ['#pool-bar-list', '#pool-drawer-cards'],
  });
}