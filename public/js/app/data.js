// Turns the public API feeds into the one shape the app draws:
// (happy hours also carry i: the first few deals, d: every menu line, for the drink search in drinks.js)
//   { n: name, h: neighborhood, p: [lat, lng], w: [[days (0 = Sunday), startMin, endMin, openEnd]], ... }
// Plain browser script; also loads in Node for data.test.js.
(function (root) {
  const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const Drinks = typeof module === 'object' && module.exports ? require('../drinks.js') : root.MappyDrinks;
  const text = v => String(v ?? '').trim();
  const web = v => (/^https?:\/\//i.test(text(v)) ? text(v) : '');
  const titleCase = s => s.toLowerCase().replace(/(^|[^a-z'])([a-z])/g, (m, a, b) => a + b.toUpperCase());

  function point(row) {
    const lat = parseFloat(row.Latitude ?? row.lat), lng = parseFloat(row.Longitude ?? row.lng);
    return Number.isFinite(lat) && Number.isFinite(lng) ? [Math.round(lat * 1e6) / 1e6, Math.round(lng * 1e6) / 1e6] : null;
  }

  // "7:00 PM" -> minutes. `evening` reads a bare "07:00" (from the add form) as 7 PM.
  function minutes(s, evening) {
    const m = /^\s*(\d{1,2})(?::(\d\d))?\s*([ap])?\.?m?\.?\s*$/i.exec(s || '');
    if (!m) return null;
    let h = +m[1];
    const mm = +(m[2] || 0), ap = (m[3] || '').toLowerCase();
    if (ap) h = h % 12 + (ap === 'p' ? 12 : 0);
    else if (evening && h < 11) h += 12;
    return h * 60 + mm;
  }

  // Weekly opening hours stored as one string per weekday.
  function week(row) {
    const out = [];
    WEEKDAYS.forEach((name, d) => {
      const raw = text(row[name]);
      if (/24 hours/i.test(raw)) return out.push([[d], 0, 1560, false]);
      for (const m of raw.matchAll(/(\d{1,2}(?::\d\d)?\s*[ap]m)\s*[-–—]\s*(\d{1,2}(?::\d\d)?\s*[ap]m)/gi)) {
        const s = minutes(m[1]), e = minutes(m[2]);
        if (s !== null && e !== null) out.push([[d], s, e > s ? e : e + 1440, false]);
      }
    });
    return out;
  }

  // ── neighborhood from the city polygons, then from the address ──
  function areaFinder(geojson) {
    const areas = [];
    for (const f of geojson?.features || []) {
      const p = f.properties, raw = p.MAPNAME || p.LISTNAME || p.NAME || '';
      const name = raw === raw.toUpperCase() ? titleCase(raw) : raw;
      const polys = f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates : [f.geometry.coordinates];
      for (const poly of polys) areas.push([name, poly[0]]);
    }
    const find = ([lat, lng]) => {
      for (const [name, ring] of areas) {
        let inside = false;
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const [xi, yi] = ring[i], [xj, yj] = ring[j];
          if ((yi > lat) !== (yj > lat) && lng < (xj - xi) * (lat - yi) / (yj - yi) + xi) inside = !inside;
        }
        if (inside) return name;
      }
      return '';
    };
    find.names = [...new Set(areas.map(a => a[0]))].sort();
    find.areas = areas;                                     // [name, ring of [lng, lat]] for drawing the outlines
    return find;
  }
  function townOf(address) {
    const parts = text(address).split(',').map(x => x.trim());
    const i = parts.findIndex((x, n) => n && /^(PA|NJ|DE)\b/.test(x));
    return i > 0 && parts[i - 1].toLowerCase() !== 'philadelphia' ? parts[i - 1] : '';
  }

  // What somebody types in one address box, for the separate fields the bars are stored with. Units stay with
  // the street: "600 Washington Ave, Ste 11, Philadelphia, PA 19147, USA". The city is the part before the state.
  function addressParts(line) {
    const parts = text(line).split(',').map(text).filter(Boolean);
    if (parts.length > 1 && /^(USA|US|United States)\.?$/i.test(parts.at(-1))) parts.pop();
    let state = 'PA', zip = '', end = parts.length;
    const m = parts.length > 1 && /^(?:(.*\S)\s+)?(PA|NJ|DE|NY|MD|Pennsylvania|New Jersey|Delaware)\.?(?:\s+(\d{5})(?:-\d{4})?)?$/i.exec(parts.at(-1));
    if (m) {
      state = ({ pennsylvania: 'PA', 'new jersey': 'NJ', delaware: 'DE' })[m[2].toLowerCase()] || m[2].toUpperCase(); zip = m[3] || '';
      if (m[1]) parts[end - 1] = m[1]; else parts.length = --end;
    } else if (parts.length > 1 && /^\d{5}(-\d{4})?$/.test(parts.at(-1))) { zip = parts.pop().slice(0, 5); end--; }
    const city = end > 1 && !/\d|^(unit|suite|ste|apt|floor|fl|rear)\b/i.test(parts[end - 1]) ? parts.pop() : 'Philadelphia';
    return { street: parts.join(', '), city, state, zip };
  }

  function rating(row) {
    for (const k of ['Yelp_Rating', 'Yelp Rating']) { const n = parseFloat(row[k]); if (Number.isFinite(n)) return n; }
    return null;
  }

  function happyHours(rows) {
    const out = [];
    for (const r of rows) {
      const seen = new Set(), w = [];
      for (const x of r.windows || []) {
        const s = x.start_min;
        if (s === null || s === undefined) continue;
        const openEnd = x.end_min === null || x.end_min === undefined;
        let e = openEnd ? s + 180 : x.end_min;
        if (e <= s) e += 1440;
        let days = (x.days || []).map(d => DAYS.indexOf(d)).filter(d => d >= 0).sort((a, b) => a - b);
        if (!days.length) days = [0, 1, 2, 3, 4, 5, 6];
        const key = `${days}|${s}|${e}`;
        if (!seen.has(key)) { seen.add(key); w.push([days, s, e, openEnd]); }      // the feed repeats windows for some bars
      }
      const p = point(r);
      if (!w.length || !p) continue;
      const items = [];
      for (const it of r.items || []) {
        const name = text(it.normalized_item), price = it.hh_price, amt = it.amount, kind = it.deal_type || 'fixed_price';
        if (!name || name.length > 28 || /(?:\b\w\b ){3}/.test(name) || (price == null && amt == null)) continue;   // "T H I B I T E S"
        items.push([name, price ?? null, it.category || 'other', kind, amt ?? null]);
        if (items.length === 8) break;
      }
      out.push({ n: text(r.name), h: text(r.neighborhood) || 'Philadelphia', p, w, i: items, d: Drinks.lines(r.items), u: web(r.source_url) || web(r.website) });
    }
    return out;
  }

  function quizzo(rows, hood) {
    const venues = new Map();
    for (const r of rows) {
      const p = point(r), s = minutes(r.TIME, true), d = WEEKDAYS.findIndex(x => x.toUpperCase() === text(r.WEEKDAY).toUpperCase());
      if (!p || s === null || d < 0) continue;
      const name = text(r.BUSINESS), street = text(r.ADDRESS_STREET), key = `${name}|${street}`;
      if (!venues.has(key)) {
        const town = titleCase(text(r.ADDRESS_CITY));
        venues.set(key, { n: name, h: text(r.NEIGHBORHOOD) || hood(p) || (town === 'Philadelphia' ? '' : town), p, a: street, w: [], nights: [] });
      }
      const v = venues.get(key), prizes = [];
      for (const i of [1, 2, 3]) {
        const kind = text(r[`PRIZE_${i}_TYPE`]), amt = r[`PRIZE_${i}_AMOUNT`] ?? null;
        if (kind || amt !== null) prizes.push([titleCase(kind), amt]);
      }
      v.w.push([[d], s, s + 120, false]);
      v.nights.push({ d, s, host: text(r.HOST), prizes, music: r.EVENT_TYPE === 'MUSIC_QUIZZO', row: r });
    }
    return [...venues.values()].sort((a, b) => a.n.localeCompare(b.n));
  }

  const placed = (r, hood, p) => ({
    n: text(r.Name), h: text(r.Neighborhood) || hood(p) || townOf(r.Address), p, w: week(r), a: text(r.Address).split(',')[0],
    rating: rating(r), tel: text(r.Phone), u: web(r.Website),
  });

  function pool(rows, hood) {
    return rows.flatMap(r => {
      const p = point(r);
      return p ? [{ ...placed(r, hood, p), tables: r.Number_of_Tables, model: text(r.Payment_Model), game: r.Cost_Per_Game ?? null,
        hour: r.Cost_Per_Hour ?? null, size: text(r.Table_Type), price: text(r.Price), row: r }] : [];
    });
  }

  function sports(rows, teamRows, hood) {
    const all = new Map((teamRows || []).map(t => [t.team_name.toLowerCase(), t]));
    const find = name => {
      const n = name.toLowerCase();
      if (all.has(n)) return all.get(n);
      const hits = [...all].filter(([k]) => k.endsWith(' ' + n));              // "Bills" -> "Buffalo Bills"
      return hits.length === 1 ? hits[0][1] : null;
    };
    const teams = {};
    const items = rows.flatMap(r => {
      const p = point(r);
      if (!p) return [];
      const names = [...(r.philly_affiliates || []), ...(r.other_nhl_nba_mlb_nfl_teams || []), ...(r.other_soccer_teams || []),
        ...(r.premier_league_team ? [r.premier_league_team] : [])];
      const mine = names.map(raw => {
        const t = find(raw), label = t ? t.team_name : raw;
        teams[label] = { logo: web(t?.logo_url), color: t?.team_color || '', league: t?.league || '' };
        return label;
      });
      return [{ ...placed(r, hood, p), teams: mine, photo: (r.Photos || []).map(web).find(Boolean) || '' }];
    });
    return { items, teams };
  }

  // ── fetching: each map loads only when it is first opened ──
  const get = async url => { const res = await fetch(url); if (!res.ok) throw new Error(`${res.status} ${url}`); return res.json(); };
  let geoPromise;
  const hoodFinder = () => (geoPromise ||= get('assets/philadelphia-neighborhoods.geojson').then(areaFinder, () => areaFinder(null)));

  async function load(key, api) {
    if (key === 'hh') return { items: happyHours(await get(`${api}/api/happy-hours`)) };
    const hood = await hoodFinder();
    if (key === 'qz') return { items: quizzo(await get(`${api}/api/quizzo`), hood) };
    if (key === 'pl') return { items: pool(await get(`${api}/api/pool-bars`), hood) };
    const [bars, teams] = await Promise.all([get(`${api}/api/sports-bars`), get(`${api}/api/sports-teams`).catch(() => [])]);
    return sports(bars, teams, hood);
  }

  const api = { load, hoodFinder, addressParts, happyHours, quizzo, pool, sports, areaFinder, minutes, week };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.MappyData = api;
})(this);
