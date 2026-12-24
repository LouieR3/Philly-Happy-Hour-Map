const API_BASE = window.location.hostname === 'localhost'
  ? 'http://localhost:3000'
  : 'https://philly-happy-hour-map-production.up.railway.app';

// Escape every database value before it goes into popup/card HTML: bar names and notes come
// from public submissions. Defined in mh-escape.js; this fallback covers a cached older page.
var mhEsc = window.mhEsc || function (s) { return s == null ? '' : String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };

var leafletmap = L.map("leaflet-map").setView([39.951, -75.163], 12);

leafletmap.zoomControl.setPosition("bottomright");

// Add OpenStreetMap tile layer
// L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
//     attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
// }).addTo(leafletmap);

var quizzoBasemapLayer = MappyBasemap.create(leafletmap, 'dark');   // dark first, like the other maps and the app

var quizzoIsLightMode = false;

// ─── Basemap toggle functionality ─────────────────────────────────────────
function toggleQuizzoBasemap() {
  quizzoBasemapLayer.remove();
  if (quizzoIsLightMode) {
    // Switch to dark
    quizzoBasemapLayer = MappyBasemap.create(leafletmap, 'dark');
    quizzoIsLightMode = false;
    document.getElementById('quizzo-basemap-toggle').innerHTML = '<i class="fa-solid fa-moon"></i><span>Dark Mode</span>';
  } else {
    // Switch to light
    quizzoBasemapLayer = MappyBasemap.create(leafletmap, 'light');
    quizzoIsLightMode = true;
    document.getElementById('quizzo-basemap-toggle').innerHTML = '<i class="fa-solid fa-sun"></i><span>Light Mode</span>';
  }
}

const quizzoToggleBtn = document.getElementById('quizzo-basemap-toggle');
if (quizzoToggleBtn) {
  quizzoToggleBtn.addEventListener('click', toggleQuizzoBasemap);
}

function createMartiniIcon(color = "var(--primary)") {
  return L.divIcon({
    html: `
    <div class="custom-pin">
        <div class="pin-circle" style="background-color: ${color};">
        <i class="fa-solid fa-martini-glass"></i>
        </div>
        <div class="pin-tail" style="background-color: ${color};"></div>
    </div>
    `,
    className: "custom-fa-icon", // avoids default icon styling
    iconSize: [30, 30],
    iconAnchor: [15, 30],
    popupAnchor: [0, -30],
  });
}

// ─── Active filter state ────────────────────────────────────────────────────
var markers = [];
var quizzoGeoJson = null;

function getQuizzoNhFromLatLng(lat, lng) {
  if (!quizzoGeoJson || !window.turf) return null;
  const pt = turf.point([lng, lat]);
  for (const feature of quizzoGeoJson.features) {
    try {
      if (turf.booleanPointInPolygon(pt, feature)) return feature.properties.LISTNAME || null;
    } catch(e) {}
  }
  return null;
}
const TIME_BUCKETS = ['6 - 7', '7 - 8', '8 - 9'];

function getTimeBucket(timeStr) {
  if (!timeStr) return null;
  const m = timeStr.match(/(\d+)(?::(\d+))?\s*(AM|PM)/i);
  if (!m) return null;
  let h = parseInt(m[1], 10);
  const min = parseInt(m[2] || '0', 10);
  if (m[3].toUpperCase() === 'PM' && h !== 12) h += 12;
  if (m[3].toUpperCase() === 'AM' && h === 12) h = 0;
  const t = h + min / 60;
  if (t >= 18 && t < 19) return '6 - 7';
  if (t >= 19 && t < 20) return '7 - 8';
  if (t >= 20 && t < 21) return '8 - 9';
  return null;
}

const activeFilters = {
  weekday: null,
  time: null,
  firstPrize: null,
  prizeAmount: null,
  neighborhoods: new Set(),
};

function applyFilters() {
  markers.forEach((marker) => {
    if (!(marker instanceof L.Marker)) return;
    const passes =
      (!activeFilters.weekday || marker.weekday === activeFilters.weekday) &&
      (!activeFilters.time || getTimeBucket(marker.time) === activeFilters.time) &&
      (!activeFilters.firstPrize || marker.firstPrize === activeFilters.firstPrize) &&
      (!activeFilters.prizeAmount || marker.prizeAmount === activeFilters.prizeAmount) &&
      (activeFilters.neighborhoods.size === 0 || activeFilters.neighborhoods.has(marker.neighborhood));
    if (passes) {
      if (!leafletmap.hasLayer(marker)) marker.addTo(leafletmap);
    } else {
      if (leafletmap.hasLayer(marker)) leafletmap.removeLayer(marker);
    }
  });
  if (typeof updateQuizzoStatus === 'function' && markers.length) updateQuizzoStatus();
}

function setFilterLabel(buttonId, text) {
  document.querySelector(`#${buttonId} .filter-label`).textContent = text;
}

function setFilterActive(buttonId, isActive) {
  document.getElementById(buttonId).classList.toggle("filter-active", isActive);
}

// 2. Load CSV and add markers

// Loading / error / empty states and the "Showing X of Y" line (map-status.js). The no-op
// fallback keeps the map working if a cached older index.html lacks the script tag.
var quizzoStatus = (window.MappyStatus && window.MappyStatus.create({
  noun: 'bars', mapColumnId: 'map-column', listHeadingSelector: '#bar-table-container h3',
  listBtnId: 'quizzo-list-btn', filterBarSelector: '#filters',
  resetButtonIds: ['quizzo-mobile-filter-reset', 'reset-filters-button'],
})) || { loading: function () {}, error: function () {}, update: function () {} };

function updateQuizzoStatus() {
  var all = markers.filter(function (m) { return m instanceof L.Marker; });
  quizzoStatus.update({ shown: all.filter(function (m) { return leafletmap.hasLayer(m); }).length, total: all.length });
}

quizzoStatus.loading();
fetch(`${API_BASE}/api/quizzo`)
  .then(window.MappyStatus ? window.MappyStatus.json : (response) => response.json())
  .then(function (data) {
    if (!Array.isArray(data)) throw new Error("unexpected response");

    // Expose the loaded rows so location services ("Near Me") can read/sort them.
    liveData = data;

    const eventTypes = [
      ...new Set(
        data
          .map((row) => row.EVENT_TYPE)
          .filter((eventType) => eventType) // Remove null or undefined values
          .map((eventType) => eventType.replace(/_/g, " ")), // Replace underscores with spaces
      ),
    ].sort();
    const firstPrizes = [
      ...new Set(
        data
          .map((row) => row.PRIZE_1_TYPE)
          .filter((firstPrize) => firstPrize) // Remove null or undefined values
          .map((firstPrize) => firstPrize.replace(/_/g, " ")), // Replace underscores with spaces
      ),
    ].sort();
    const neighborhoods = [
      ...new Set(
        data
          .map((row) => row.NEIGHBORHOOD)
          .filter((neighborhood) => neighborhood) // Remove null or undefined values
          .map((neighborhood) => neighborhood.replace(/_/g, " ")), // Replace underscores with spaces
      ),
    ].sort();

    // Populate the Start Time dropdown — grouped into hour buckets
    const timeOptions = document.getElementById("time-options");
    TIME_BUCKETS.forEach((bucket) => {
      const li = document.createElement("li");
      li.className = "time-option";
      li.setAttribute("data-value", bucket);
      li.textContent = bucket + ' PM';
      li.addEventListener("click", () => {
        activeFilters.time = bucket;
        setFilterLabel("time-button", bucket + ' PM');
        setFilterActive("time-button", true);
        document.getElementById("time-dropdown").style.display = "none";
        applyFilters();
      });
      timeOptions.appendChild(li);
    });
    const allTimeOption = document.createElement("li");
    allTimeOption.className = "time-option";
    allTimeOption.setAttribute("data-value", "All");
    allTimeOption.textContent = "All";
    allTimeOption.addEventListener("click", () => {
      activeFilters.time = null;
      setFilterLabel("time-button", "Start Time");
      setFilterActive("time-button", false);
      document.getElementById("time-dropdown").style.display = "none";
      applyFilters();
    });
    timeOptions.prepend(allTimeOption);

    // // Populate the Event Type dropdown
    // const eventTypeOptions = document.getElementById("event-type-options");
    // eventTypes.forEach(eventType => {
    //   const li = document.createElement("li");
    //   li.className = "event-type-option";
    //   li.setAttribute("data-value", eventType);
    //   li.textContent = eventType;

    //   li.addEventListener("click", event => {
    //     const selectedEventType = event.target.getAttribute("data-value");
    //     console.log("Selected eventType:", selectedEventType);

    //     markers.forEach(function (marker) {
    //       if (!(marker instanceof L.Marker)) return;

    //       // If "All" is selected, add all markers back to the map
    //       if (selectedEventType === "All" || marker.eventType === selectedEventType) {
    //         if (!leafletmap.hasLayer(marker)) {
    //           marker.addTo(leafletmap);
    //         }
    //       } else {
    //         if (leafletmap.hasLayer(marker)) {
    //           leafletmap.removeLayer(marker);
    //         }
    //       }
    //     });

    //   });
    //   eventTypeOptions.appendChild(li);
    // });
    // // Add the "All" option to the Event Type dropdown
    // const allEventTypeOption = document.createElement("li");
    // allEventTypeOption.className = "event-type-option";
    // allEventTypeOption.setAttribute("data-value", "All");
    // allEventTypeOption.textContent = "All";
    // allEventTypeOption.addEventListener("click", event => {
    //   const selectedEventType = event.target.getAttribute("data-value");
    //   console.log("Selected eventType:", selectedEventType);

    //   markers.forEach(function (marker) {
    //     if (!(marker instanceof L.Marker)) return;

    //     // Add all markers back to the map when "All" is selected
    //     if (!leafletmap.hasLayer(marker)) {
    //       marker.addTo(leafletmap);
    //     }
    //   });

    //   // Close the dropdown after selection
    //   const eventTypeDropdown = document.getElementById("event-type-dropdown");
    //   eventTypeDropdown.style.display = "none";
    // });
    // eventTypeOptions.prepend(allEventTypeOption);

    // Populate the First Prize dropdown
    const firstPrizeOptions = document.getElementById("first-prize-options");
    firstPrizes.forEach((firstPrize) => {
      const li = document.createElement("li");
      li.className = "first-prize-option";
      li.setAttribute("data-value", firstPrize);
      li.textContent = firstPrize;
      li.addEventListener("click", () => {
        activeFilters.firstPrize = firstPrize;
        setFilterLabel("first-prize-button", firstPrize);
        setFilterActive("first-prize-button", true);
        document.getElementById("first-prize-dropdown").style.display = "none";
        applyFilters();
      });
      firstPrizeOptions.appendChild(li);
    });
    const allFirstPrizeOption = document.createElement("li");
    allFirstPrizeOption.className = "first-prize-option";
    allFirstPrizeOption.setAttribute("data-value", "All");
    allFirstPrizeOption.textContent = "All";
    allFirstPrizeOption.addEventListener("click", () => {
      activeFilters.firstPrize = null;
      setFilterLabel("first-prize-button", "First Prize");
      setFilterActive("first-prize-button", false);
      document.getElementById("first-prize-dropdown").style.display = "none";
      applyFilters();
    });
    firstPrizeOptions.prepend(allFirstPrizeOption);

    // Populate the Prize Amount dropdown
    const prizeAmounts = [
      ...new Set(
        data
          .flatMap((row) => [row.PRIZE_1_AMOUNT, row.PRIZE_2_AMOUNT, row.PRIZE_3_AMOUNT])
          .filter((a) => a != null && a !== "" && !isNaN(a))
          .map((a) => Number(a))
      ),
    ].sort((a, b) => a - b);

    const prizeAmountOptions = document.getElementById("prize-amount-options");
    prizeAmounts.forEach((amount) => {
      const li = document.createElement("li");
      li.className = "prize-amount-option";
      li.setAttribute("data-value", amount);
      li.textContent = `$${amount}`;
      li.addEventListener("click", () => {
        activeFilters.prizeAmount = amount;
        setFilterLabel("prize-amount-button", `$${amount}`);
        setFilterActive("prize-amount-button", true);
        document.getElementById("prize-amount-dropdown").style.display = "none";
        applyFilters();
      });
      prizeAmountOptions.appendChild(li);
    });
    const allPrizeAmountOption = document.createElement("li");
    allPrizeAmountOption.className = "prize-amount-option";
    allPrizeAmountOption.setAttribute("data-value", "All");
    allPrizeAmountOption.textContent = "All";
    allPrizeAmountOption.addEventListener("click", () => {
      activeFilters.prizeAmount = null;
      setFilterLabel("prize-amount-button", "Prize Amount");
      setFilterActive("prize-amount-button", false);
      document.getElementById("prize-amount-dropdown").style.display = "none";
      applyFilters();
    });
    prizeAmountOptions.prepend(allPrizeAmountOption);

    // ── GeoJSON-based Region + Neighborhood filters ──────────────────────
    fetch('assets/philadelphia-neighborhoods.geojson')
      .then(r => r.json())
      .then(function(geoJson) {
        quizzoGeoJson = geoJson;
        const nhHasMarker     = {};  // LISTNAME → feature
        const regionHasMarker = {};  // GENERAL_AREA → [features]

        markers.forEach(function(marker) {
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

        function zoomToFeatures(features) {
          const bbox = turf.bbox(turf.featureCollection(features));
          leafletmap.fitBounds([[bbox[1], bbox[0]], [bbox[3], bbox[2]]], { padding: [30, 30] });
        }

        const DD_STYLE = 'padding:7px 12px;cursor:pointer;color:var(--ink);';
        const DD_HOVER_IN  = function() { this.style.background = 'color-mix(in srgb,var(--ink) 8%,transparent)'; };
        const DD_HOVER_OUT = function() { this.style.background = ''; };

        function makeLi(text, onClick) {
          const li = document.createElement('li');
          li.style.cssText = DD_STYLE;
          li.textContent   = text;
          li.addEventListener('mouseover', DD_HOVER_IN);
          li.addEventListener('mouseout',  DD_HOVER_OUT);
          li.addEventListener('click', onClick);
          return li;
        }

        // ── Region dropdown ───────────────────────────────────────────────
        const regionOpts    = document.getElementById('region-options');
        const sortedRegions = Object.keys(regionHasMarker).sort();

        regionOpts.appendChild(makeLi('All', () => {
          activeFilters.region      = null;
          activeFilters.neighborhoods.clear();
          setFilterLabel('region-button', 'Region');
          setFilterActive('region-button', false);
          document.getElementById('region-dropdown').style.display = 'none';
          buildQuizzoNeighborhoodList(nhHasMarker, null);
          applyFilters();
          leafletmap.setView([39.951, -75.163], 12);
        }));

        sortedRegions.forEach(region => {
          regionOpts.appendChild(makeLi(region, () => {
            activeFilters.region      = region;
            activeFilters.neighborhoods.clear();
            setFilterLabel('region-button', region);
            setFilterActive('region-button', true);
            document.getElementById('region-dropdown').style.display = 'none';
            buildQuizzoNeighborhoodList(nhHasMarker, region);
            applyFilters();
            zoomToFeatures(regionHasMarker[region]);
          }));
        });

        setupDropdownToggle('region-button', 'region-dropdown');

        // ── Neighborhood dropdown ─────────────────────────────────────────
        function buildQuizzoNeighborhoodList(nhMap, filterRegion) {
          const opts  = document.getElementById('neighborhood-options');
          opts.innerHTML = '';

          opts.appendChild(makeLi('All', () => {
            activeFilters.neighborhoods.clear();
            setFilterLabel('neighborhood-button', 'Neighborhood');
            setFilterActive('neighborhood-button', false);
            document.getElementById('neighborhood-dropdown').style.display = 'none';
            applyFilters();
          }));

          let names = Object.keys(nhMap).sort();
          if (filterRegion) {
            names = names.filter(n => (nhMap[n].properties.GENERAL_AREA || '').trim() === filterRegion);
          }

          names.forEach(name => {
            const feature = nhMap[name];
            opts.appendChild(makeLi(name, () => {
              activeFilters.neighborhoods.clear();
              activeFilters.neighborhoods.add(name);
              setFilterLabel('neighborhood-button', name);
              setFilterActive('neighborhood-button', true);
              document.getElementById('neighborhood-dropdown').style.display = 'none';
              applyFilters();
              zoomToFeatures([feature]);
            }));
          });
        }

        buildQuizzoNeighborhoodList(nhHasMarker, null);
        setupDropdownToggle('neighborhood-button', 'neighborhood-dropdown');

        // Mobile filter options
        if (typeof populateQuizzoMobileFilterOptions === 'function') {
          populateQuizzoMobileFilterOptions({
            times: TIME_BUCKETS,
            firstPrizes: firstPrizes,
            prizeAmounts: prizeAmounts,
            neighborhoods: Object.keys(nhHasMarker).sort()
          });
        }
      });


    // Create a layer group for markers
    const markerLayerGroup = L.layerGroup().addTo(leafletmap);

    data.forEach(function (row) {
      var lat = parseFloat(row.Latitude);
      var lng = parseFloat(row.Longitude);
      var weekday = row.WEEKDAY;
      var neighborhood = row.NEIGHBORHOOD;
      var time = row.TIME;
      var businessName = row.BUSINESS;
      // var eventType = row.EVENT_TYPE.replace(/_/g, ' ');
      var firstPrize = row.PRIZE_1_TYPE
        ? row.PRIZE_1_TYPE.replace(/_/g, " ")
        : "";
      var secondPrize = row.PRIZE_2_TYPE
        ? row.PRIZE_2_TYPE.replace(/_/g, " ")
        : "";
      var address =
        row.ADDRESS_STREET +
        ", " +
        row.ADDRESS_CITY +
        ", " +
        row.ADDRESS_STATE +
        " " +
        row.ADDRESS_ZIP;

      if (!isNaN(lat) && !isNaN(lng)) {
        
        var address = [row.ADDRESS_STREET, row.ADDRESS_CITY, row.ADDRESS_STATE]
          .filter(Boolean).join(', ');
        var locationLine = row.ADDRESS_STREET 
          ? address 
          : `${row.NEIGHBORHOOD ? row.NEIGHBORHOOD + ' · ' : ''}${row.ADDRESS_CITY || 'Philadelphia'}, PA`;

        var popupContent = `
          <div style="font-family: 'Red Hat Text', sans-serif; width: 240px; overflow: hidden; border-radius: 8px;">
            <div style="background: var(--surface2); padding: 14px 16px 12px;">
              <p style="margin: 0; font-size: 15px; font-weight: 600; color: var(--ink);">${mhEsc(row.BUSINESS)}</p>
              <p style="margin: 4px 0 0; font-size: 12px; color: var(--muted);">${mhEsc(locationLine)}</p>
              <p style="margin: 4px 0 0; font-size: 12px; color: var(--ink);">${mhEsc(row.NEIGHBORHOOD)}</p>
            </div>
            <div style="padding: 12px 16px; display: flex; flex-direction: column; gap: 10px; background: var(--surface);">
              <div style="display: flex; align-items: center; gap: 6px; font-size: 13px; color: var(--muted);">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>
                <span style="color: var(--ink); font-weight: 600;">${mhEsc(row.WEEKDAY)}</span>
                <span style="color: var(--mh-line);">·</span>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="margin-left:4px"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
                <span style="color: var(--ink); font-weight: 600;">${mhEsc(row.TIME)}</span>
              </div>
              ${row.HOST ? `
              <div style="font-size: 12px; color: var(--muted);">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path><circle cx="12" cy="7" r="4"></circle></svg>
                Host: <span style="color: var(--ink); font-weight: 600;">${mhEsc(row.HOST)}</span>
              </div>` : ''}
              ${firstPrize || secondPrize ? `
              <div style="border-top: 1px solid var(--mh-line); padding-top: 10px; display: flex; gap: 6px; flex-wrap: wrap;">
                ${firstPrize ? `<span style="background: var(--surface2); color: var(--ink); font-size: 11px; font-weight: 600; padding: 3px 8px; border-radius: 20px;">🥇 ${mhEsc(firstPrize)}${row.PRIZE_1_AMOUNT ? ' · $' + mhEsc(row.PRIZE_1_AMOUNT) : ''}</span>` : ''}
                ${secondPrize ? `<span style="background: var(--surface2); color: var(--ink); font-size: 11px; font-weight: 600; padding: 3px 8px; border-radius: 20px;">🥈 ${mhEsc(secondPrize)}${row.PRIZE_2_AMOUNT ? ' · $' + mhEsc(row.PRIZE_2_AMOUNT) : ''}</span>` : ''}
              </div>` : ''}
            </div>
          </div>
        `;
        var marker = L.marker([lat, lng], {
          icon: createMartiniIcon(),
        }).bindPopup(function () {
          // Every night this bar runs, the clicked one first, so "Fix info" can offer them all.
          var nights = data.filter(function (r) { return r !== row && r.BUSINESS === row.BUSINESS && r.ADDRESS_STREET === row.ADDRESS_STREET; });
          return popupContent + (window.MappySite ? MappySite.strip('qz', { n: row.BUSINESS, p: [lat, lng] }, { rows: [row].concat(nights) }) : '');
        });
        marker.weekday = weekday;
        marker.time = time;
        marker.firstPrize = firstPrize;
        marker.prizeAmount = row.PRIZE_1_AMOUNT != null ? Number(row.PRIZE_1_AMOUNT) : null;
        marker.businessName = businessName;
        marker.neighborhood = neighborhood;
        marker.address = address;
        marker.mongoId = row._id || null;
        marker.secondPrize = row.PRIZE_2_TYPE ? row.PRIZE_2_TYPE.replace(/_/g, ' ') : '';
        marker.host = row.HOST || '';
        markers.push(marker);
        marker.addTo(leafletmap);
        markerLayerGroup.addLayer(marker); // Add marker to the layer group
      }
    });

    // ── Custom map search overlay ─────────────────────────────────────────
    const QuizzoSearchControl = L.Control.extend({
      options: { position: 'topleft' },
      onAdd: function() {
        const c = L.DomUtil.create('div', 'map-search-control');
        c.innerHTML = '<input type="text" id="map-search-field" placeholder="Search bars\u2026" autocomplete="off" /><ul id="map-search-list"></ul>';
        L.DomEvent.disableClickPropagation(c);
        L.DomEvent.disableScrollPropagation(c);
        return c;
      }
    });
    leafletmap.addControl(new QuizzoSearchControl());

    document.getElementById('map-search-field').addEventListener('input', function() {
      const q = this.value.trim().toLowerCase();
      const list = document.getElementById('map-search-list');
      list.innerHTML = '';
      if (q.length < 2) return;
      markers
        .filter(m => m.businessName && m.businessName.toLowerCase().includes(q))
        .slice(0, 8)
        .forEach(m => {
          const li = document.createElement('li');
          li.textContent = m.businessName;
          li.addEventListener('click', () => {
            leafletmap.setView(m.getLatLng(), 16);
            m.openPopup();
            document.getElementById('map-search-field').value = m.businessName;
            list.innerHTML = '';
          });
          list.appendChild(li);
        });
    });

    document.addEventListener('click', function(e) {
      const field = document.getElementById('map-search-field');
      const list  = document.getElementById('map-search-list');
      if (field && list && !field.contains(e.target) && !list.contains(e.target)) {
        list.innerHTML = '';
      }
    });

    // Populate the table here — markers are fully built so the name lookup works
    populateTable(data);
    if (window._quizzoDrawerSetData) window._quizzoDrawerSetData(data);
    updateQuizzoStatus();

    // Populate mobile filter options
    if (window.populateQuizzoMobileFilterOptions) {
      window.populateQuizzoMobileFilterOptions({
        times: TIME_BUCKETS,
        firstPrizes: firstPrizes,
        prizeAmounts: prizeAmounts,
        neighborhoods: neighborhoods
      });
    }
  })
  .catch(function (err) {
    console.error("Failed to load quizzo data:", err);
    quizzoStatus.error();
  });

// Default map center and zoom level
const defaultCenter = [39.951, -75.163]; // Philadelphia center
const defaultZoom = 12;

// Reset Filters Button Functionality
document
  .getElementById("reset-filters-button")
  .addEventListener("click", () => {
    // Clear all active filters
    activeFilters.weekday = null;
    activeFilters.time = null;
    activeFilters.firstPrize = null;
    activeFilters.prizeAmount = null;
    activeFilters.neighborhoods.clear();

    // Reset button labels and active state
    setFilterLabel("weekday-button", "Weekday");
    setFilterActive("weekday-button", false);
    setFilterLabel("time-button", "Start Time");
    setFilterActive("time-button", false);
    setFilterLabel("first-prize-button", "First Prize");
    setFilterActive("first-prize-button", false);
    setFilterLabel("prize-amount-button", "Prize Amount");
    setFilterActive("prize-amount-button", false);
    setFilterLabel("neighborhood-button", "Neighborhood");
    setFilterActive("neighborhood-button", false);

    // Clear neighborhood selection highlights
    document.querySelectorAll(".filter-option-selected").forEach((el) => el.classList.remove("filter-option-selected"));

    // Show all markers and reset map view
    applyFilters();
    leafletmap.setView(defaultCenter, defaultZoom);

    // Reset search inputs
    document.getElementById("neighborhood-search").value = "";
    document.getElementById("bar-search").value = "";
    filterTable("");
  });

// // Toggle Event Type dropdown visibility
// const eventTypeButton = document.getElementById("event-type-button");
// const eventTypeDropdown = document.getElementById("event-type-dropdown");
// eventTypeButton.addEventListener("click", () => {
//   const isVisible = eventTypeDropdown.style.display === "block";
//   eventTypeDropdown.style.display = isVisible ? "none" : "block";
// });
// // Close dropdown if clicked outside
// document.addEventListener("click", event => {
//   if (!eventTypeButton.contains(event.target) && !eventTypeDropdown.contains(event.target)) {
//     eventTypeDropdown.style.display = "none";
//   }
// });

// ─── Dropdown toggles ────────────────────────────────────────────────────────
function setupDropdownToggle(buttonId, dropdownId) {
  const btn = document.getElementById(buttonId);
  const dd = document.getElementById(dropdownId);
  btn.addEventListener("click", () => {
    const isVisible = dd.style.display === "block";
    // Close all other dropdowns first
    document.querySelectorAll(".filter-dropdown-panel").forEach((el) => (el.style.display = "none"));
    dd.style.display = isVisible ? "none" : "block";
  });
  document.addEventListener("click", (event) => {
    if (!btn.contains(event.target) && !dd.contains(event.target)) {
      dd.style.display = "none";
    }
  });
}

setupDropdownToggle("weekday-button", "weekday-dropdown");
setupDropdownToggle("time-button", "time-dropdown");
setupDropdownToggle("first-prize-button", "first-prize-dropdown");
setupDropdownToggle("prize-amount-button", "prize-amount-dropdown");
// setupDropdownToggle for region and neighborhood are now initialized inside the GeoJSON fetch

// Handle weekday selection
document.querySelectorAll(".weekday-option").forEach((option) => {
  option.addEventListener("click", (event) => {
    const selectedWeekday = event.target.getAttribute("data-value");
    if (selectedWeekday === "All") {
      activeFilters.weekday = null;
      setFilterLabel("weekday-button", "Weekday");
      setFilterActive("weekday-button", false);
    } else {
      activeFilters.weekday = selectedWeekday;
      // Title-case the day for the label
      const label = selectedWeekday.charAt(0) + selectedWeekday.slice(1).toLowerCase();
      setFilterLabel("weekday-button", label);
      setFilterActive("weekday-button", true);
    }
    document.getElementById("weekday-dropdown").style.display = "none";
    applyFilters();
  });
});

// Open Add New Bar modal
const addBarButton = document.getElementById("add-bar-button");
// 2026-12-24: the shared form (bar-form.js, through site-kit.js) replaced the two dialogs in index.html.
// Those stay as the fallback for when site-kit.js did not load.
function openQuizzoAdd() {
  if (window.MappySite) return MappySite.add("qz");
  new bootstrap.Modal(document.getElementById("addBarModal")).show();
}
function openQuizzoEdit() {
  if (window.MappySite) return MappySite.fix("qz", liveData);
  new bootstrap.Modal(document.getElementById("editBarModal")).show();
}
addBarButton.addEventListener("click", openQuizzoAdd);

// Open Edit Bar modal
const editBarButton = document.getElementById("edit-bar-button");
editBarButton.addEventListener("click", openQuizzoEdit);

// Mobile buttons for Add/Edit (visible only on mobile)
const mobileAddBtn = document.getElementById("quizzo-mobile-add-btn");
const mobileEditBtn = document.getElementById("quizzo-mobile-edit-btn");
if (mobileAddBtn) {
  mobileAddBtn.addEventListener("click", openQuizzoAdd);
}
if (mobileEditBtn) {
  mobileEditBtn.addEventListener("click", openQuizzoEdit);
}

// ── Search-from-bars for Add Bar modal ────────────────────────────────────────
const quizzoSearchInput       = document.getElementById('quizzo-search-input');
const quizzoSearchResultsList = document.getElementById('quizzo-search-results-list');

if (quizzoSearchInput && quizzoSearchResultsList) {
  quizzoSearchInput.addEventListener('input', async (e) => {
    const q = e.target.value.trim();
    if (q.length < 2) { quizzoSearchResultsList.innerHTML = ''; return; }
    try {
      const res  = await fetch(`${API_BASE}/api/search-bars?q=${encodeURIComponent(q)}`);
      const bars = await res.json();
      quizzoSearchResultsList.innerHTML = '';
      bars.forEach(bar => {
        const li = document.createElement('li');
        li.style.cssText = 'padding:10px;cursor:pointer;border-bottom:1px solid var(--mh-line);';
        li.innerHTML = `<strong>${mhEsc(bar.Name)}</strong><br><small style="color:var(--muted)">${mhEsc(bar.Address)}</small>`;
        li.onclick = () => {
          document.getElementById('business-name').value  = bar.Name    || '';
          document.getElementById('street-address').value = bar.Address || '';
          document.getElementById('quizzo-lat').value     = bar.Latitude  || '';
          document.getElementById('quizzo-lng').value     = bar.Longitude || '';
          const nh = getQuizzoNhFromLatLng(bar.Latitude, bar.Longitude);
          document.getElementById('neighborhood').value = nh || '';
          quizzoSearchInput.value = bar.Name;
          quizzoSearchResultsList.innerHTML = '';
        };
        quizzoSearchResultsList.appendChild(li);
      });
    } catch(err) { console.error('Quizzo search error:', err); }
  });

  document.addEventListener('click', (e) => {
    const container = document.getElementById('quizzo-search-results');
    if (container && !quizzoSearchInput.contains(e.target) && !container.contains(e.target)) {
      quizzoSearchResultsList.innerHTML = '';
    }
  });
}

// Philly Yes/No toggle in Add Bar modal
document.querySelectorAll('input[name="isPhiladelphia"]').forEach((radio) => {
  radio.addEventListener("change", () => {
    const isPhilly = document.getElementById("is-philly-yes").checked;
    document.getElementById("city-state-zip-fields").style.display = isPhilly ? "none" : "block";
  });
});

// Handle Search for Editing
const searchBar = document.getElementById("search-bar");
const searchResults = document.getElementById("search-results");
const editFields = document.getElementById("edit-fields");

searchBar.addEventListener("input", () => {
  const query = searchBar.value.toLowerCase();
  searchResults.innerHTML = ""; // Clear previous results

  if (query.length > 0) {
    const matchingBars = markers.filter((marker) =>
      marker.businessName.toLowerCase().includes(query),
    );
    matchingBars.forEach((marker) => {
      const li = document.createElement("li");
      li.className = "search-option";
      li.textContent = marker.businessName;
      li.style.cursor = "pointer";
      li.addEventListener("click", () => {
        document.getElementById("edit-business-name").value = marker.businessName;
        document.getElementById("edit-address").value = marker.address;
        document.getElementById("edit-original-id").value = marker.mongoId || '';
        // The name box is editable, so keep the bar's real name separately. Reading it from
        // the box at submit time sent the NEW name as "the bar being edited", which the
        // server could not find (2026-12-21).
        document.getElementById("edit-original-name").value = marker.businessName;

        // Populate Weekday dropdown
        const weekdayDropdown = document.getElementById("edit-weekday");
        weekdayDropdown.innerHTML = ""; // Clear existing options
        const weekdays = [
          "MONDAY",
          "TUESDAY",
          "WEDNESDAY",
          "THURSDAY",
          "FRIDAY",
          "SATURDAY",
          "SUNDAY",
        ];
        weekdays.forEach((day) => {
          const option = document.createElement("option");
          option.value = day;
          option.textContent = day;
          if (day === marker.weekday) {
            option.selected = true; // Set the selected option
          }
          weekdayDropdown.appendChild(option);
        });

        // // Populate Event Type dropdown
        // const eventTypeDropdown = document.getElementById("edit-event-type");
        // eventTypeDropdown.innerHTML = ""; // Clear existing options
        // const eventTypes = [...new Set(results.data.map(row => row.EVENT_TYPE).filter(eventType => eventType))];
        // eventTypes.forEach(eventType => {
        //   const option = document.createElement("option");
        //   option.value = eventType;
        //   option.textContent = eventType.replace(/_/g, " "); // Replace underscores with spaces
        //   if (eventType === marker.eventType) {
        //     option.selected = true; // Set the selected option
        //   }
        //   eventTypeDropdown.appendChild(option);
        // });

        // Handle empty fields for Second Prize and Host
        document.getElementById("edit-first-prize").value =
          marker.firstPrize || "";
        document.getElementById("edit-second-prize").value =
          marker.secondPrize || "";
        document.getElementById("edit-host").value = marker.host || "";

        document.getElementById("edit-time").value = marker.time;

        editSnapshot = readEditFields(); // what the bar looks like now, to detect what the user changes

        editFields.style.display = "block"; // Show the edit fields
        searchResults.innerHTML = ""; // Clear search results
      });
      searchResults.appendChild(li);
    });
  }
});

// ─── Form submission throttling ─────────────────────────────────────────────────
// Helper to prevent duplicate/rapid form submissions
function createThrottledSubmitter(cooldownMs = 1000) {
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

const throttleSubmit = createThrottledSubmitter(1500); // 1.5 second cooldown

// POSTs a submission and THROWS unless the server accepted it. A 400/401/429/500 still
// carries a JSON body, so `.then(r => r.json())` alone reads it fine and the form used to
// report success, clear itself and close. Callers keep the form open on a throw.
async function postSubmission(url, payload) {
  const response = await window.authedFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  let data = null;
  try { data = await response.json(); } catch (e) { /* non-JSON body, e.g. a proxy error page */ }
  if (!response.ok) {
    const err = new Error((data && data.error) || "Server error (" + response.status + ")");
    err.status = response.status;
    throw err;
  }
  return data;
}

// What to tell the user when a submission was not accepted.
function submissionErrorMessage(err, what) {
  if (err && err.status === 401) return "Your sign-in expired. Please sign in again and resubmit.";
  if (err && err.status === 429) return "Too many submissions. Please wait a minute and try again.";
  if (err && err.status === 400 && err.message) return err.message;
  return "There was an error submitting your " + what + ". Your entries are still here, so please try again.";
}

// ─── Bar submission form ────────────────────────────────────────────────────────
const barSubmissionForm = document.getElementById("bar-submission-form");
barSubmissionForm.addEventListener("submit", throttleSubmit(barSubmissionForm, async function (event) {

    // Submission gating (SCOPE Phase 2): only authenticated users can contribute.
    if (typeof window.requireSignIn === "function" && !window.requireSignIn("Please sign in to submit a bar.")) return;

    const businessName = document.getElementById("business-name").value;
    const streetAddress = document.getElementById("street-address").value;
    const isPhilly = document.getElementById("is-philly-yes").checked;
    const city = isPhilly ? "Philadelphia" : document.getElementById("address-city").value;
    const state = isPhilly ? "PA" : document.getElementById("address-state").value;
    const zip = isPhilly ? "" : document.getElementById("address-zip").value;
    const weekday = document.getElementById("weekday").value;
    const time = document.getElementById("time").value;
    const firstPrize = document.getElementById("first-prize").value;
    const firstPrizeAmount = document.getElementById("first-prize-amount").value;
    const secondPrize = document.getElementById("second-prize").value;
    const secondPrizeAmount = document.getElementById("second-prize-amount").value;
    const host = document.getElementById("host").value;
    const notes = document.getElementById("notes").value;

    const fullAddress = `${streetAddress}, ${city}, ${state}${zip ? " " + zip : ""}`;

    // Use pre-filled lat/lng from bar search, or geocode the address
    let lat = parseFloat(document.getElementById("quizzo-lat").value) || null;
    let lng = parseFloat(document.getElementById("quizzo-lng").value) || null;
    if (!lat || !lng) {
      try {
        const geoRes  = await fetch(`${API_BASE}/api/geocode?address=${encodeURIComponent(fullAddress)}`);
        const geoData = await geoRes.json();
        lat = geoData.lat;
        lng = geoData.lng;
      } catch (e) {
        console.warn("Geocode failed:", e);
      }
    }

    const neighborhood = (isPhilly && lat && lng) ? (getQuizzoNhFromLatLng(lat, lng) || "") : "";

    const submission = {
      businessName, streetAddress, city, state, zip, neighborhood,
      fullAddress, lat, lng, weekday, time,
      firstPrize, firstPrizeAmount, secondPrize, secondPrizeAmount,
      host, notes,
    };

    try {
      await postSubmission(`${API_BASE}/submit-bar`, submission);
    } catch (error) {
      // Not accepted: say so and leave the form (and the user's typing) in place.
      console.error("Submit bar failed:", error);
      siteToast(submissionErrorMessage(error, "bar"), "error");
      return;
    }
    siteToast("Your submission has been sent for review!");
    document.getElementById("bar-submission-form").reset();
    bootstrap.Modal.getInstance(document.getElementById("addBarModal")).hide();
}));
// Build a name → placeholder-el Map and kick off photo fetch
function populateTable(data) {
  const markerByName = {};
  markers.forEach((m) => { if (m.businessName) markerByName[m.businessName] = m; });

  const list = document.getElementById('bar-list');
  list.innerHTML = '';
  // name → { thumbEl, tagsEl } for post-fetch enrichment
  const barRefs = new Map();

  data.forEach((row) => {
    if (!row.BUSINESS || !row.NEIGHBORHOOD || !row.WEEKDAY || !row.TIME) return;

    const card = document.createElement('div');
    card.className = 'bar-card';

    const placeholder = document.createElement('div');
    placeholder.className = 'bar-card-thumb-placeholder';
    placeholder.innerHTML = '<i class="fa-solid fa-martini-glass-citrus"></i>';

    const tagsEl = document.createElement('div');
    tagsEl.className = 'bar-card-tags';
    tagsEl.innerHTML = `
      <span class="bar-card-tag">${mhEsc(row.WEEKDAY)}</span>
      <span class="bar-card-tag">${mhEsc(row.TIME)}</span>`;

    barRefs.set(row.BUSINESS, { thumbEl: placeholder, tagsEl });

    const nameEl = document.createElement('div');
    nameEl.className = 'bar-card-name';
    nameEl.textContent = row.BUSINESS;

    const addrEl = document.createElement('div');
    addrEl.className = 'bar-card-address';
    addrEl.textContent = row.NEIGHBORHOOD;

    const body = document.createElement('div');
    body.className = 'bar-card-body';
    body.appendChild(nameEl);
    body.appendChild(addrEl);
    body.appendChild(tagsEl);

    card.appendChild(placeholder);
    card.appendChild(body);
    card.addEventListener('click', () => {
      const marker = markerByName[row.BUSINESS];
      if (marker) {
        leafletmap.setView(marker.getLatLng(), 16);
        marker.openPopup();
        // Close mobile sheet after tap
        const sheet = document.getElementById('table-column');
        if (sheet) sheet.classList.remove('sheet-open');
      }
    });
    list.appendChild(card);
  });

  fetchAndApplyMeta(barRefs, API_BASE);
}

// Filter cards by search text
function filterTable(query) {
  const lower = query.toLowerCase();
  document.querySelectorAll('#bar-list .bar-card').forEach((card) => {
    card.style.display = card.textContent.toLowerCase().includes(lower) ? '' : 'none';
  });
}

// Batch-fetch photos + rating + price for drawer cards and inject into cards
async function fetchAndApplyMetaForDrawer(nameToRefs, base) {
  if (!nameToRefs.size) return;
  try {
    const names = [...nameToRefs.keys()];
    const res = await fetch(`${base}/api/bar-photos?names=${encodeURIComponent(names.join('|'))}`);
    const metaMap = await res.json();
    Object.entries(metaMap).forEach(([name, meta]) => {
      const refs = nameToRefs.get(name);
      if (!refs) return;
      const { thumbEl } = refs;
      if (meta.photos?.length) {
        const img = document.createElement('img');
        img.className = 'drawer-card-thumb';
        img.src = meta.photos[0];
        img.alt = name;
        thumbEl.replaceWith(img);
      }
    });
  } catch (e) {
    console.warn('[drawer-meta]', e.message);
  }
}

// Batch-fetch photos + rating + price and inject into cards
async function fetchAndApplyMeta(nameToRefs, base) {
  if (!nameToRefs.size) return;
  try {
    const names = [...nameToRefs.keys()];
    const res = await fetch(`${base}/api/bar-photos?names=${encodeURIComponent(names.join('|'))}`);
    const metaMap = await res.json();
    Object.entries(metaMap).forEach(([name, meta]) => {
      const refs = nameToRefs.get(name);
      if (!refs) return;
      const { thumbEl, tagsEl } = refs;
      if (meta.photos?.length) {
        const img = document.createElement('img');
        img.className = 'bar-card-thumb';
        img.src = meta.photos[0];
        img.alt = name;
        thumbEl.replaceWith(img);
      }
      if (meta.rating) {
        const t = document.createElement('span');
        t.className = 'bar-card-tag';
        t.textContent = `⭐ ${meta.rating}`;
        tagsEl.appendChild(t);
      }
      if (meta.price) {
        const t = document.createElement('span');
        t.className = 'bar-card-tag';
        t.textContent = meta.price;
        tagsEl.appendChild(t);
      }
    });
  } catch (e) {
    console.warn('[bar-meta]', e.message);
  }
}

// Add event listener for the search bar
document.getElementById("bar-search").addEventListener("input", (event) => {
  filterTable(event.target.value);
});

// Table is populated inside the main quizzo fetch above

// ── Quizzo edit form submission ────────────────────────────────────────────
// What the edit form held when the user picked the bar, so submit can send only real changes.
let editSnapshot = null;
function readEditFields() {
  const val = (id) => { const el = document.getElementById(id); return el ? String(el.value || "").trim() : ""; };
  return {
    name:    val("edit-business-name"),
    address: val("edit-address"),
    weekday: val("edit-weekday"),
    time:    val("edit-time"),
    prize1:  val("edit-first-prize"),
    prize2:  val("edit-second-prize"),
    host:    val("edit-host"),
  };
}

const editBarForm = document.getElementById("edit-bar-form");
editBarForm.addEventListener("submit", throttleSubmit(editBarForm, async function (event) {
    // Submission gating (SCOPE Phase 2): only authenticated users can contribute.
    if (typeof window.requireSignIn === "function" && !window.requireSignIn("Please sign in to suggest an edit.")) return;

    const originalId   = document.getElementById("edit-original-id").value;
    // The bar's real name, saved when it was picked. The name box is editable, so reading
    // it here sent the NEW name as "the bar being edited" and a rename could not be found.
    const originalName = document.getElementById("edit-original-name").value
      || document.getElementById("edit-business-name").value;

    // Send only what the user actually changed (compared with the bar as it was when
    // picked). It used to send every field, so approving a one-word fix rewrote the
    // whole bar with whatever the form held.
    const now = readEditFields();
    const was = editSnapshot || {};
    const changed = (key) => now[key] && now[key] !== was[key];
    const changes = {};
    if (changed("name"))    changes.BUSINESS     = now.name.toUpperCase();
    if (changed("address")) changes.Full_Address = now.address;
    if (changed("weekday")) changes.WEEKDAY      = now.weekday;
    if (changed("time"))    changes.TIME         = now.time;
    if (changed("prize1"))  changes.PRIZE_1_TYPE = now.prize1.toUpperCase().replace(/ /g, '_');
    if (changed("prize2"))  changes.PRIZE_2_TYPE = now.prize2.toUpperCase().replace(/ /g, '_');
    if (changed("host"))    changes.HOST         = now.host.toUpperCase();
    const notes = document.getElementById("edit-notes") ? document.getElementById("edit-notes").value.trim() : "";

    if (!Object.keys(changes).length && !notes) {
      siteToast("You haven't changed anything yet. Edit a field or add a note, then submit.", "error");
      return;
    }

    try {
      await postSubmission(`${API_BASE}/submit-edit`, { originalBusiness: originalName, originalId, changes, notes });
    } catch (err) {
      console.error("Edit submission error:", err);
      siteToast(submissionErrorMessage(err, "edit"), "error");
      return;
    }
    siteToast("Your edit has been submitted for review. Thanks!");
    editSnapshot = null;
    document.getElementById("edit-bar-form").reset();
    document.getElementById("edit-fields").style.display = "none";
    bootstrap.Modal.getInstance(document.getElementById("editBarModal")).hide();
}));
// ── Quizzo mobile bottom drawer ────────────────────────────────────────────
(function() {
  var drawerData = [];   // all bars — set when data loads
  var drawerOpen = false;

  function openDrawer() {
    document.getElementById('quizzo-drawer').classList.add('open');
    document.getElementById('quizzo-drawer-backdrop').classList.add('open');
    drawerOpen = true;
    renderDrawerCards(drawerData);
  }

  function closeDrawer() {
    const drawerEl = document.getElementById('quizzo-drawer');
    const backdropEl = document.getElementById('quizzo-drawer-backdrop');
    if (drawerEl) {
      drawerEl.classList.remove('open');
    }
    if (backdropEl) {
      backdropEl.classList.remove('open');
    }
    drawerOpen = false;
  }

  function renderDrawerCards(data) {
    var row = document.getElementById('quizzo-drawer-cards');
    var q = (document.getElementById('quizzo-drawer-search').value || '').toLowerCase();
    row.innerHTML = '';

    var filtered = data.filter(function(bar) {
      if (!bar.BUSINESS || !bar.WEEKDAY) return false;
      if (!q) return true;
      return JSON.stringify(bar).toLowerCase().includes(q);
    });

    if (filtered.length === 0) {
      row.innerHTML = '<p style="color:var(--muted);padding:20px;font-size:0.85rem;">No bars match your search.</p>';
      return;
    }

    var drawerBarRefs = new Map(); // Map of name -> { thumbEl }

    filtered.forEach(function(bar) {
      var card = document.createElement('div');
      card.className = 'drawer-card';

      var thumbEl = document.createElement('div');
      thumbEl.className = 'drawer-card-thumb-placeholder';
      thumbEl.innerHTML = '<i class="fa-solid fa-martini-glass"></i>';

      drawerBarRefs.set(bar.BUSINESS, { thumbEl: thumbEl });

      var addr = [bar.ADDRESS_STREET, bar.ADDRESS_CITY].filter(Boolean).join(', ') || bar.NEIGHBORHOOD || '';
      var prize = bar.PRIZE_1_TYPE ? bar.PRIZE_1_TYPE.replace(/_/g, ' ') : '';

      var body = document.createElement('div');
      body.className = 'drawer-card-body';
      body.innerHTML = '<div class="drawer-card-name">' + mhEsc(bar.BUSINESS) + '</div>' +
        '<div class="drawer-card-meta">' + mhEsc(bar.WEEKDAY) + ' · ' + mhEsc(bar.TIME) + '</div>' +
        (addr ? '<div class="drawer-card-meta">' + mhEsc(addr) + '</div>' : '') +
        (prize ? '<div class="drawer-card-tags"><span class="drawer-card-tag">🥇 ' + mhEsc(prize) + '</span></div>' : '');

      card.appendChild(thumbEl);
      card.appendChild(body);

      card.addEventListener('click', function() {
        var markerByName = {};
        markers.forEach(function(m) { if (m.businessName) markerByName[m.businessName] = m; });
        var marker = markerByName[bar.BUSINESS];
        if (marker) {
          closeDrawer();
          leafletmap.setView(marker.getLatLng(), 16);
          marker.openPopup();
        }
      });

      row.appendChild(card);
    });

    // Batch-fetch photos for drawer cards
    if (drawerBarRefs.size) {
      fetchAndApplyMetaForDrawer(drawerBarRefs, API_BASE);
    }
  }

  // Expose so the main fetch can seed the data
  window._quizzoDrawerSetData = function(data) {
    drawerData = data;
  };

  // Defer initialization until drawer elements are in DOM
  // Use longer timeout to ensure all DOM is ready
  setTimeout(function() {
    var listBtn  = document.getElementById('quizzo-list-btn');
    var closeBtn = document.getElementById('quizzo-drawer-close');
    var backdrop = document.getElementById('quizzo-drawer-backdrop');
    var search   = document.getElementById('quizzo-drawer-search');
    var drawer   = document.getElementById('quizzo-drawer');

    if (listBtn) {
      listBtn.addEventListener('click', function() {
        openDrawer();
      });
    }
    
    if (closeBtn) {
      closeBtn.addEventListener('click', function(e) {
        e.preventDefault();
        e.stopPropagation();
        closeDrawer();
      });
    } else {
      console.warn('[Quizzo Drawer] Close button NOT found with ID quizzo-drawer-close');
      var allCloseButtons = document.querySelectorAll('#quizzo-drawer .drawer-close');
      allCloseButtons.forEach(function(btn, idx) {
        btn.addEventListener('click', function(e) {
          e.preventDefault();
          e.stopPropagation();
          closeDrawer();
        });
      });
    }
    
    if (backdrop) {
      backdrop.addEventListener('click', function(e) {
        e.stopPropagation();
        closeDrawer();
      });
    }
    
    if (search) {
      search.addEventListener('input', function(e) {
        renderDrawerCards(drawerData);
      });
    } else {
      console.warn('[Quizzo Drawer] Search input NOT found');
    }
    
    // Keyboard close on Escape
    if (drawer) {
      document.addEventListener('keydown', function(e) {
        if (e.key === 'Escape') {
          closeDrawer();
        }
      });
    }
  }, 500);
})();

// ── Location services: "Near Me" (SCOPE Phase 3) ────────────────────────────
if (window.LocationServices) {
  window.LocationServices.attach({
    map:           leafletmap,
    getData:       function () { return liveData; },
    getLatLng:     function (r) { return [r.Latitude, r.Longitude]; },
    getName:       function (r) { return r.BUSINESS; },
    renderList:    function (d) { populateTable(d); },
    setDrawerData: function (d) { if (window._quizzoDrawerSetData) window._quizzoDrawerSetData(d); },
    listSelectors: ['#bar-list', '#quizzo-drawer-cards'],
  });
}