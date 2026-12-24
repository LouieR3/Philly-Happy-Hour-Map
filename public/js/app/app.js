// Mappy Hour, one page for four maps: each map is a definition in DEFS (its words, filters, card).
// Data comes from data.js, everything to do with accounts from social.js.
(function () {
  // Same convention as the other pages: a local server on :3000, otherwise Railway.
  const API = location.hostname === 'localhost' ? 'http://localhost:3000' : 'https://philly-happy-hour-map-production.up.railway.app';

  const $ = s => document.querySelector(s);
  const Social = window.MappySocial;
  const DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const MIN_T = 660, MAX_T = 1560, STEP = 30, PAGE = 40;          // 11 AM to 2 AM
  const CENTRE = [39.953, -75.168];
  const LISTS = [['star', 'Starred'], ['save', 'Saved'], ['wishlist', 'Wishlist'], ['friends', 'Friends']];
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const mobile = matchMedia('(max-width: 860px)');
  const esc = window.mhEsc;
  const safeUrl = u => esc(window.mhHref(u));
  const fmt = m => { m %= 1440; const h = Math.floor(m / 60), mm = m % 60; return `${h % 12 || 12}${mm ? ':' + String(mm).padStart(2, '0') : ''} ${h < 12 ? 'AM' : 'PM'}`; };
  const dayList = d => (d.length === 7 ? 'Daily' : d.map(x => DAY[x].slice(0, 3)).join(', '));
  const stored = (k, v) => { try { return v === undefined ? localStorage.getItem(k) : localStorage.setItem(k, v); } catch { return null; } };

  const clockNow = new Date();
  const today = clockNow.getHours() < 2 ? (clockNow.getDay() + 6) % 7 : clockNow.getDay();   // 1 AM still belongs to last night
  const nowMin = () => { const d = new Date(); let m = d.getHours() * 60 + d.getMinutes(); if (m < 120) m += 1440; return m; };
  const inRange = m => m >= MIN_T && m <= MAX_T;
  const startTime = () => (inRange(nowMin()) ? Math.round(nowMin() / 15) * 15 : 1020);
  const state = { line: 'hh', day: today, t: startTime(), chip: '', team: '', host: '', q: '', sel: null, me: null, limit: PAGE };
  const data = {};                                   // per map: { items, teams }, fetched when first opened
  let teams = {};

  // ── the four maps ────────────────────────────────────────────────────────
  const pill = (label, value) => `<span>${label}${value ? `<b>${value}</b>` : ''}</span>`;
  const pills = list => (list.length ? `<div class="deals">${list.join('')}</div>` : '');
  function hoursLines(windows) {                            // same hours on several days become one line
    const same = new Map();
    for (const [days, s, e, openEnd] of windows) {
      const k = `${s}|${e}|${openEnd ? 1 : 0}`;
      if (!same.has(k)) same.set(k, { s, e, openEnd, days: new Set() });
      days.forEach(d => same.get(k).days.add(d));
    }
    return [...same.values()].map(x => `${dayList([...x.days].sort((p, q) => ((p + 6) % 7) - ((q + 6) % 7)))} ${fmt(x.s)} to ${x.openEnd ? 'close' : fmt(x.e)}`);
  }
  const hoursBlock = item => `<div class="times">${[...hoursLines(item.w), ...(item.a ? [esc(item.a)] : [])].join('<br>')}</div>`;
  const link = (url, label) => (safeUrl(url) ? `<a href="${safeUrl(url)}" target="_blank" rel="noopener">${label}</a>` : '');
  const call = tel => { const n = String(tel || '').replace(/[^+\d]/g, ''); return n.length >= 10 ? `<a href="tel:${n}">Call</a>` : ''; };
  const openWords = (st, t, day) => {
    if (st.kind === 'open') return st.e - t <= 45 ? `Closes in ${st.e - t} min` : `Open until ${fmt(st.e)}`;
    if (st.kind === 'later') return `Opens at ${fmt(st.s)}`;
    if (st.kind === 'unknown') return 'Hours not listed';
    return st.hasDay ? 'Closed for the night' : `No hours listed for ${DAY[day]}s`;
  };
  const byRating = (a, b) => (b.rating || 0) - (a.rating || 0);

  const DEFS = {
    hh: {
      name: 'Happy hours', search: 'Search bars or neighborhoods',
      label: n => (n === 1 ? 'happy hour on' : 'happy hours on'),
      chips: [['', 'Anything'], ['beer', 'Beer'], ['wine', 'Wine'], ['cocktail', 'Cocktails'], ['food', 'Food']],
      has: (b, c) => b.i.some(i => i[2] === c),
      words: (st, t, day) => {
        if (st.kind === 'open') return st.openEnd ? 'On now, no end time listed' : st.e - t <= 45 ? `Last call: ends in ${st.e - t} min` : `On until ${fmt(st.e)}`;
        if (st.kind === 'later') return `Starts at ${fmt(st.s)}`;
        return st.hasDay ? 'Over for today' : `Not on ${DAY[day]}s`;
      },
      order: (a, b) => (a.st.kind === 'open' ? b.st.e - a.st.e : (a.st.s || 0) - (b.st.s || 0)),
      body: b => pills(b.i.filter(i => !['beer', 'wine', 'cocktail', 'food'].includes(state.chip) || i[2] === state.chip).slice(0, 3)
        .map(i => pill(esc(i[0]), i[1] != null ? '$' + +i[1] : i[3] === 'percent_off' ? +i[4] + '% off' : '$' + +i[4] + ' off'))),
      more: hoursBlock,
      actions: b => link(b.u, 'Menu'),
      none: 'No happy hours match here.',
    },
    qz: {
      name: 'Quizzo', search: 'Search bars, hosts or towns',
      label: (n, when) => `${n === 1 ? 'quizzo' : 'quizzos'} ${when}`,
      countLater: true,                                    // tonight's later quizzos count too
      chips: [['', 'Any quizzo'], ['prize', 'With a prize'], ['music', 'Music quizzo']],
      hosts: true,
      has: (v, c) => v.nights.some(n => n.d === state.day && (c === 'prize' ? n.prizes.length : n.music)),
      text: v => v.nights.map(n => n.host).join(' '),
      words: (st, t, day) => {
        if (st.kind === 'open') return t - st.s < 15 ? 'Starting now' : `Started at ${fmt(st.s)}`;
        if (st.kind === 'later') return `Starts at ${fmt(st.s)}`;
        return st.hasDay ? 'Already played' : `No quizzo on ${DAY[day]}s`;
      },
      order: (a, b) => (a.st.s || 0) - (b.st.s || 0),
      body: v => {
        const night = v.nights.find(n => n.d === state.day) || v.nights[0];
        return pills([
          ...(night.host ? [pill(esc(night.host))] : []),
          ...night.prizes.map((p, i) => pill(['1st', '2nd', '3rd'][i], esc((p[1] != null ? '$' + p[1] + ' ' : '') + (p[0] || 'prize')))),
          ...(night.music ? [pill('Music quizzo')] : []),
        ]);
      },
      more: v => `<div class="times">${v.nights.slice().sort((a, b) => ((a.d - state.day + 7) % 7) - ((b.d - state.day + 7) % 7))
        .map(n => `${DAY[n.d]}s at ${fmt(n.s)}${n.host ? ', ' + esc(n.host) : ''}`).join('<br>')}<br>${esc(v.a)}</div>`,
      actions: () => '<button data-act="cal">Add to calendar</button>',
      none: 'No quizzos match on this night.',
    },
    pl: {
      name: 'Pool bars', search: 'Search pool bars or neighborhoods',
      label: n => `${n === 1 ? 'pool bar' : 'pool bars'} open`,
      chips: [['', 'Any table'], ['game', 'Pay per game'], ['hour', 'Pay per hour'], ['two', '2 or more tables'], ['cheap', 'Cheap bar ($)']],
      has: (b, c) => (c === 'game' ? b.model === 'Per Game' : c === 'hour' ? b.model === 'Per Hour' : c === 'two' ? b.tables >= 2 : b.price === '$'),
      words: openWords,
      order: (a, b) => byRating(a.bar, b.bar),
      body: b => pills([
        ...(b.tables ? [pill(`${+b.tables} ${+b.tables === 1 ? 'table' : 'tables'}`)] : []),
        ...(b.game != null ? [pill('A game', '$' + Number(b.game).toFixed(2))] : b.hour != null ? [pill('An hour', '$' + +b.hour)]
          : [pill(b.model ? esc(b.model) : 'Table price not listed')]),
        ...(b.size ? [pill(esc(b.size))] : []),
        ...(b.rating ? [pill('Yelp', b.rating.toFixed(1))] : []),
      ]),
      more: hoursBlock,
      actions: b => link(b.u, 'Website') + call(b.tel),
      none: 'No pool bars match here.',
    },
    sp: {
      name: 'Sports bars', search: 'Search sports bars or teams',
      label: n => `${n === 1 ? 'sports bar' : 'sports bars'} open`,
      chips: [['', 'All bars'], ['epl', 'Premier League'], ['nfl', 'Out-of-town NFL']],
      teams: true,
      has: (b, c) => b.teams.some(t => teams[t]?.league === (c === 'epl' ? 'Premier League' : 'NFL')),
      text: b => b.teams.join(' '),
      words: openWords,
      order: (a, b) => b.bar.teams.length - a.bar.teams.length || byRating(a.bar, b.bar),
      photo: b => (safeUrl(b.photo) ? `<img class="photo" src="${safeUrl(b.photo)}" alt="" loading="lazy">` : ''),
      body: b => pills([
        ...b.teams.map(t => pill((safeUrl(teams[t]?.logo) ? `<img src="${safeUrl(teams[t].logo)}" alt="">` : '') + esc(t))),
        ...(b.rating ? [pill('Yelp', b.rating.toFixed(1))] : []),
      ]),
      more: hoursBlock,
      actions: b => link(b.u, 'Website') + call(b.tel),
      none: 'No sports bars match here.',
    },
  };
  let def = DEFS.hh;
  const items = () => data[state.line]?.items || [];

  // ── what is on at this day and minute ────────────────────────────────────
  function status(item, day, t) {
    if (!item.w.length) return { kind: 'unknown' };
    let best = null, next = null, hasDay = false;
    for (const [days, s, e, openEnd] of item.w) {
      if (days.includes(day)) hasDay = true;
      if (days.includes(day) && t >= s && t < e && (!best || e > best.e)) best = { s, e, openEnd };
      if (days.includes((day + 6) % 7) && e > 1440 && t + 1440 < e) best = { s: s - 1440, e: e - 1440, openEnd };   // ran past midnight
      if (days.includes(day) && s > t && (!next || s < next.s)) next = { s, e };
    }
    if (best) return { kind: 'open', hasDay, ...best };
    if (next) return { kind: 'later', hasDay, ...next };
    return { kind: 'off', hasDay };
  }

  const isList = chip => LISTS.some(([k]) => k === chip);
  const matches = item => {
    if (isList(state.chip)) { if (!Social.has(item, state.chip)) return false; }
    else if (state.chip && !def.has(item, state.chip)) return false;
    if (state.team && !item.teams.includes(state.team)) return false;
    if (state.host && !item.nights.some(n => n.d === state.day && n.host === state.host)) return false;
    return !state.q || [item.n, item.h, def.text ? def.text(item) : ''].join(' ').toLowerCase().includes(state.q);
  };
  const miles = (a, b) => { const k = Math.PI / 180, x = (b[1] - a[1]) * k * Math.cos(a[0] * k), y = (b[0] - a[0]) * k; return Math.hypot(x, y) * 3959; };

  // ── map ───────────────────────────────────────────────────────────────────
  const map = L.map('map', { zoomControl: false }).setView(CENTRE, 13);
  L.control.zoom({ position: 'topleft' }).addTo(map);
  let tiles = null;
  const layers = {}, marks = new Map();
  // Dark unless this person switched to light. Colors live in css/tokens.css.
  function setTheme(theme) {
    const light = theme === 'light', b = $('#theme');
    document.body.dataset.theme = light ? 'light' : 'dark';
    b.setAttribute('aria-pressed', light);
    b.title = light ? 'Switch to dark mode' : 'Switch to light mode';
    $('meta[name=theme-color]').content = getComputedStyle(document.body).getPropertyValue('--bg').trim();
    tiles?.remove();
    tiles = window.MappyBasemap.create(map, light ? 'light' : 'dark');
  }
  $('#theme').addEventListener('click', () => {
    const next = document.body.dataset.theme === 'light' ? 'dark' : 'light';
    stored('mh-theme', next); setTheme(next);
  });
  function layerFor(key) {
    return layers[key] ||= L.layerGroup(data[key].items.map(item => {
      const icon = L.divIcon({ className: '', html: '<i class="dot gone"></i>', iconSize: [16, 16] });
      const m = L.marker(item.p, { icon, title: item.n, keyboard: false }).on('click', () => select(item, 'map'));
      marks.set(item.id, m);
      return m;
    }));
  }
  const dot = item => marks.get(item.id)?.getElement()?.querySelector('.dot');

  // ── histogram: how many are running in each half hour of the chosen day ──
  const hist = $('#hist');
  const slots = (MAX_T - MIN_T) / STEP;
  hist.innerHTML = Array.from({ length: slots }, (_, i) => `<rect x="${i * 300 / slots + 1}" width="${300 / slots - 2}" y="40" height="0" rx="2"/>`).join('');
  const rects = [...hist.children];
  function drawHist() {
    const shownItems = items().filter(matches);
    const counts = rects.map((_, i) => shownItems.filter(b => status(b, state.day, MIN_T + i * STEP).kind === 'open').length);
    const max = Math.max(1, ...counts);
    rects.forEach((r, i) => { const h = Math.max(3, counts[i] / max * 38); r.setAttribute('height', h); r.setAttribute('y', 40 - h); });
  }

  // ── list ──────────────────────────────────────────────────────────────────
  const list = $('#list');
  function card(item, st) {
    const dist = state.me ? `<small>${miles(state.me, item.p).toFixed(1)} mi</small>` : '';
    const social = Social.badges(item, state.line), open = state.sel === item.id;
    return `<li class="card${open ? ' sel' : ''}" data-id="${item.id}" tabindex="0">
      ${def.photo ? def.photo(item) : ''}<h2>${esc(item.n)}${dist}</h2><div class="hood">${esc(item.h)}${social.score}</div>
      <div class="status ${st.kind}"><i></i>${def.words(st, state.t, state.day)}</div>${def.body(item)}${social.tags}
      <div class="more"><div>${open ? `${def.more(item)}${Social.marksHtml(item)}<div class="actions">
        <a href="https://www.google.com/maps/dir/?api=1&destination=${+item.p[0]},${+item.p[1]}" target="_blank" rel="noopener">Directions</a>
        ${def.actions(item)}<button data-act="share">Share</button><button data-act="fix">Fix info</button></div>${Social.reviewsHtml(item, state.line)}` : ''}</div></div></li>`;
  }

  let shown = 0;
  function countTo(n) {
    const el = $('#count'), from = shown; shown = n;
    if (reduced || document.hidden) { el.textContent = n; return; }
    const t0 = performance.now();
    (function tick(now) {
      if (shown !== n) return;
      const k = Math.max(0, Math.min(1, (now - t0) / 350));
      el.textContent = Math.round(from + (n - from) * k);
      if (k < 1) requestAnimationFrame(tick);
    })(t0);
  }

  let lastList = '', onScreen = new Set();
  function setList(html) {
    if (html === lastList) return;
    const first = lastList === '';
    lastList = html;
    // Rebuilding the list would drop the keyboard focus, mid-sentence if somebody is typing a review.
    const el = document.activeElement, li = el && list.contains(el) && el.closest('.card');
    const spots = c => [c, ...c.querySelectorAll('button,a,select,textarea')];
    const at = li && { id: li.dataset.id, i: spots(li).indexOf(el), from: el.selectionStart, to: el.selectionEnd };
    list.innerHTML = html;
    const fresh = [];
    for (const c of list.querySelectorAll('.card')) (onScreen.has(c.dataset.id) || reduced ? c.classList.add('in') : fresh.push(c));
    onScreen = new Set([...list.querySelectorAll('.card')].map(c => c.dataset.id));
    const back = at && list.querySelector(`.card[data-id="${at.id}"]`), again = back && spots(back)[at.i];
    if (again) { again.focus({ preventScroll: true }); if (again.tagName === 'TEXTAREA') again.setSelectionRange(at.from, at.to); }
    if (!fresh.length) return;
    if (!('IntersectionObserver' in window)) return fresh.forEach(c => c.classList.add('in'));
    const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { root: list, threshold: .02 });
    fresh.forEach((c, i) => { c.style.transitionDelay = first ? Math.min(i, 8) * 40 + 'ms' : '0ms'; io.observe(c); });
  }

  function render({ rebuild = true } = {}) {
    if (!data[state.line]) return;
    const rows = items().filter(matches).map(bar => ({ bar, st: status(bar, state.day, state.t) }));
    const byItem = new Map(rows.map(r => [r.bar, r.st]));
    const logo = state.team ? window.mhHref(teams[state.team]?.logo) : '';
    for (const item of items()) {
      const el = dot(item); if (!el) continue;
      const st = byItem.get(item);
      el.classList.toggle('gone', !st);
      el.classList.toggle('on', !!st && st.kind === 'open');
      el.classList.toggle('soon', !!st && st.kind === 'later' && !!def.countLater);
      el.classList.toggle('sel', state.sel === item.id);
      el.classList.toggle('logo', !!st && !!logo);
      el.style.backgroundImage = st && logo ? `url("${logo.replace(/["\\]/g, '')}")` : '';
      const fav = Social.has(item, 'star');
      if (el.classList.contains('fav') !== fav) {              // a starred bar is an amber star, drawn over its neighbours
        el.classList.toggle('fav', fav);
        marks.get(item.id).setZIndexOffset(fav ? 1000 : 0);
      }
    }
    const counted = rows.filter(r => r.st.kind === 'open' || (def.countLater && r.st.kind === 'later'));
    countTo(counted.length);
    $('#countLabel').textContent = def.label(counted.length, state.day === today ? 'tonight' : `on ${DAY[state.day]}`);
    $('#when').textContent = `${state.day === today ? 'Today' : DAY[state.day]} at ${fmt(state.t)}`;
    $('#clock').textContent = fmt(state.t);
    $('#time').value = state.t;
    rects.forEach((r, i) => r.classList.toggle('past', MIN_T + i * STEP <= state.t));
    if (!rebuild) return;

    const rank = ['open', 'later', 'unknown', 'off'];
    rows.sort((a, b) => rank.indexOf(a.st.kind) - rank.indexOf(b.st.kind)
      || (state.me ? miles(state.me, a.bar.p) - miles(state.me, b.bar.p) : def.order(a, b)) || a.bar.n.localeCompare(b.bar.n));
    const keepOff = state.q || isList(state.chip) || state.team;       // asked for by name: show it even when closed
    const all = rows.filter(r => keepOff || r.st.kind !== 'off');
    const top = all.slice(0, state.limit);
    if (state.sel && !top.some(r => r.bar.id === state.sel)) { const s = rows.find(r => r.bar.id === state.sel); if (s) top.unshift(s); }
    const done = def.countLater && rows.some(r => r.st.hasDay) && !state.chip && !state.host && !state.q;
    const empty = isList(state.chip)
      ? `<li class="empty">${state.chip === 'friends' ? 'None of your friends have marked a bar on this map yet.' : 'Nothing here yet. Open a bar and add it.'}</li>`
      : `<li class="empty">${done ? 'The quizzos for this night are done.' : def.none}<br><button data-act="early">Jump to ${def.countLater ? '7' : '5'} PM</button>${state.q ? '<br><button data-act="add">Not here? Add it</button>' : ''}</li>`;
    let html = top.map(r => card(r.bar, r.st)).join('') || empty;
    if (all.length > top.length) html += `<li class="empty"><button data-act="more">Show ${Math.min(PAGE, all.length - top.length)} more</button></li>`;
    setList(html);
  }
  const redraw = () => { lastList = ' '; render(); hoods.paint(); };
  const refilter = () => { state.limit = PAGE; drawHist(); render(); };

  // ── selecting ─────────────────────────────────────────────────────────────
  const byId = id => items().find(i => i.id === id);
  function select(item, from) {
    state.sel = state.sel === item.id && from === 'list' ? null : item.id;
    redraw();
    if (!state.sel) return;
    if (from !== 'list' && mobile.matches) setSnap(1);
    const el = list.querySelector(`[data-id="${item.id}"]`);
    if (el && from !== 'list') el.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
    const zoom = Math.max(map.getZoom(), 15);
    const offset = mobile.matches ? L.point(0, innerHeight * .3) : L.point(0, 0);
    map.flyTo(map.unproject(map.project(item.p, zoom).add(offset), zoom), zoom, { duration: reduced ? 0 : .8 });
  }

  const toast = window.Cheer.toast;

  // ── adding and fixing ──
  const sent = () => Social.refreshSent();
  function addBar(name = '') {
    const go = () => window.MappyBarForm.add({ api: API, map: state.line, name, onSent: sent });
    if (Social.needUser(go, 'Sign in to add a bar, so you get the credit for it.')) go();
  }
  function fixBar(item) {
    const map = state.line, rows = map === 'qz' ? item.nights.map(n => n.row) : item.row ? [item.row] : [];
    const night = map === 'qz' && item.nights.find(n => n.d === state.day);
    if (night) rows.sort((a, b) => (b === night.row) - (a === night.row));                  // the night on screen first
    const go = () => window.MappyBarForm.edit({ api: API, map, item, rows, onSent: sent, now: {
      hours: hoursLines(item.w).join('\n'), address: item.a || '', website: item.u || '', teams: (item.teams || []).join(', '),
      deals: (item.i || []).map(i => `${i[0]}${i[1] != null ? ` $${+i[1]}` : i[3] === 'percent_off' ? ` ${+i[4]}% off` : ` $${+i[4]} off`}`).join('\n'),
    } });
    if (Social.needUser(go, 'Sign in to fix a bar, so you get the credit for it.')) go();
  }
  $('#addBar').addEventListener('click', () => addBar());

  // ── neighborhoods, shaded by how far you have got ──
  const hoods = window.MappyHoods.layer(map, name => Social.openPanel('collection', name));
  async function showHoods(on) {
    try { on = await hoods.toggle(on); } catch { on = false; toast('Neighborhoods did not load. Try again.'); }
    $('#hoodsBtn').setAttribute('aria-pressed', !!on);
    return on;
  }
  $('#hoodsBtn').addEventListener('click', async () => stored('mh-hoods', (await showHoods()) ? 'on' : 'off'));

  function addToCalendar(v) {                               // a weekly repeating event for the night on screen
    const night = v.nights.find(n => n.d === state.day) || v.nights[0];
    const d = new Date(); d.setDate(d.getDate() + ((night.d - d.getDay() + 7) % 7)); d.setHours(Math.floor(night.s / 60), night.s % 60, 0, 0);
    const p = n => String(n).padStart(2, '0');
    const stamp = x => `${x.getFullYear()}${p(x.getMonth() + 1)}${p(x.getDate())}T${p(x.getHours())}${p(x.getMinutes())}00`;
    const clean = s => String(s).replace(/[\r\n]+/g, ' ').replace(/[\\;,]/g, '\\$&');
    const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Mappy Hour//EN', 'BEGIN:VEVENT', `UID:${Social.slugify(v.n)}-${night.d}@philly-mappy-hour.com`,
      `DTSTAMP:${stamp(new Date())}`, `DTSTART:${stamp(d)}`, 'DURATION:PT2H', 'RRULE:FREQ=WEEKLY', `SUMMARY:${clean('Quizzo at ' + v.n)}`,
      `LOCATION:${clean(v.a)}`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }));
    a.download = 'quizzo.ics'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  list.addEventListener('click', e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'early') { state.t = def.countLater ? 1140 : 1020; return redraw(); }
    if (act === 'more') { state.limit += PAGE; return redraw(); }
    if (act === 'retry') return show(state.line);
    if (act === 'add') return addBar($('#q').value.trim());
    const li = e.target.closest('.card'); if (!li || e.target.closest('a:not([data-signin])')) return;
    const item = byId(li.dataset.id);
    if (Social.cardClick(e, item, state.line)) return;
    if (act === 'cal') return addToCalendar(item);
    if (act === 'fix') return fixBar(item);
    if (act === 'share') {
      const url = `${location.href.split(/[?#]/)[0]}?map=${state.line}&bar=${encodeURIComponent(item.n)}`;
      if (navigator.share) navigator.share({ title: item.n, url }).catch(() => {});
      else navigator.clipboard?.writeText(url).then(() => toast('Link copied'), () => toast('Could not copy the link'));
      return;
    }
    select(item, 'list');
  });
  const draft = e => { const li = e.target.closest('.card'); if (li) Social.cardInput(e, byId(li.dataset.id), state.line); };
  list.addEventListener('input', draft);
  list.addEventListener('change', draft);
  list.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.classList.contains('card')) select(byId(e.target.dataset.id), 'list'); });
  list.addEventListener('error', e => { if (e.target.tagName === 'IMG') e.target.remove(); }, true);   // dead photo links

  // ── controls ──────────────────────────────────────────────────────────────
  $('#days').innerHTML = Array.from({ length: 7 }, (_, i) => (today + i) % 7)
    .map((d, i) => `<button data-day="${d}" class="${i ? '' : 'on'}">${i ? DAY[d].slice(0, 3) : 'Today'}</button>`).join('');
  const pick = (group, btn) => group.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === btn));
  $('#days').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; state.day = +b.dataset.day; pick(e.currentTarget, b); hostOptions(); refilter(); });

  function drawChips() {
    const chips = [...def.chips, ...(Social.available ? LISTS : [])];
    $('#filters').innerHTML = chips.map(([d, label]) => `<button data-d="${d}" class="${d === state.chip ? 'on' : ''}">${label}</button>`).join('')
      + (def.hosts ? '<select id="host" aria-label="Quizzo host"></select>' : '')
      + `<button id="near" class="${state.me ? 'on' : ''}">Near me</button>`;
    hostOptions();
    const rail = $('#teams');
    rail.hidden = !def.teams;
    if (def.teams) {
      rail.innerHTML = Object.entries(teams).map(([name, t]) => ({ name, t, n: items().filter(b => b.teams.includes(name)).length }))
        .filter(x => x.n && safeUrl(x.t.logo)).sort((a, b) => b.n - a.n)
        .map(x => `<button data-team="${esc(x.name)}" class="${x.name === state.team ? 'on' : ''}" title="${esc(x.name)}" aria-label="${esc(x.name)}, ${x.n} bars"><img src="${safeUrl(x.t.logo)}" alt=""></button>`).join('');
    }
  }
  function hostOptions() {                                  // only the hosts who run a quizzo on the chosen night
    const sel = $('#host'); if (!sel) return;
    const hosts = [...new Set(items().flatMap(v => v.nights.filter(n => n.d === state.day && n.host).map(n => n.host)))].sort();
    if (!hosts.includes(state.host)) state.host = '';
    sel.innerHTML = '<option value="">Any host</option>' + hosts.map(h => `<option${h === state.host ? ' selected' : ''}>${esc(h)}</option>`).join('');
  }
  $('#filters').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'near') return locate(b);
    const choose = () => { state.chip = b.dataset.d; drawChips(); refilter(); };
    if (isList(b.dataset.d) && !Social.needUser(choose, 'Sign in to see your lists and your friends.')) return;
    choose();
  });
  $('#filters').addEventListener('change', e => { if (e.target.id === 'host') { state.host = e.target.value; refilter(); } });
  $('#teams').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    state.team = state.team === b.dataset.team ? '' : b.dataset.team;
    pick(e.currentTarget, state.team ? b : null); refilter();
    const hits = items().filter(matches);
    if (state.team && hits.length) map.flyToBounds(L.latLngBounds(hits.map(x => x.p)), { maxZoom: 14, duration: reduced ? 0 : .8,
      paddingTopLeft: [40, 80], paddingBottomRight: [40, mobile.matches ? sheet.offsetHeight - offsets()[snap] + 30 : 110] });   // keep pins clear of the sheet or the time bar
  });

  let meMarker;
  function locate(btn) {
    if (!navigator.geolocation) return toast('Location is not available');
    btn.textContent = 'Locating…';
    navigator.geolocation.getCurrentPosition(p => {
      state.me = [p.coords.latitude, p.coords.longitude];
      meMarker?.remove();
      meMarker = L.marker(state.me, { icon: L.divIcon({ className: '', html: '<i class="me" style="display:block"></i>' }) }).addTo(map);
      map.flyTo(state.me, 15); btn.textContent = 'Near me'; btn.classList.add('on'); redraw();
    }, () => { btn.textContent = 'Near me'; toast('Could not get your location'); });
  }
  let frame;
  $('#time').addEventListener('input', e => {             // dots follow the finger; the list rebuilds on release
    state.t = +e.target.value; cancelAnimationFrame(frame); frame = requestAnimationFrame(() => render({ rebuild: false }));
  });
  $('#time').addEventListener('change', () => render());
  $('#now').addEventListener('click', () => {
    state.day = today; pick($('#days'), $('#days button'));
    const n = nowMin(); state.t = inRange(n) ? Math.round(n / 15) * 15 : MIN_T;
    if (!inRange(n)) toast('Before 11 AM: showing the earliest time');
    hostOptions(); refilter();
  });
  $('#q').addEventListener('input', e => {
    state.q = e.target.value.trim().toLowerCase(); refilter();
    const hits = items().filter(matches);
    if (state.q.length > 2 && hits.length) map.flyToBounds(L.latLngBounds(hits.map(b => b.p)), { maxZoom: 15, padding: [60, 60], duration: .6 });
    if (mobile.matches && state.q) setSnap(2);
  });

  // ── switching maps ───────────────────────────────────────────────────────
  const loads = {};
  function ensure(key) {                                    // one fetch per map; a failed one can be retried
    return loads[key] ||= window.MappyData.load(key, API).then(result => {
      result.items.forEach((item, i) => { item.id = key + i; });
      if (result.teams) teams = result.teams;
      data[key] = result;
    }).catch(err => { delete loads[key]; throw err; });
  }
  function ripple() {                                       // dots arrive outward from City Hall
    items().forEach(b => { const el = dot(b); if (el) el.style.transitionDelay = reduced ? '0ms' : Math.min(700, miles(CENTRE, b.p) * 200) + 'ms'; });
    setTimeout(() => render(), 30);
    setTimeout(() => items().forEach(b => { const el = dot(b); if (el) el.style.transitionDelay = '0ms'; }), 1200);
  }
  async function show(key) {
    Object.values(layers).forEach(l => l.remove());
    state.line = key; def = DEFS[key];
    Object.assign(state, { chip: '', team: '', host: '', sel: null, limit: PAGE, q: '' });
    document.body.dataset.line = key;
    $('#q').value = ''; $('#q').placeholder = def.search;
    $('#sheet').setAttribute('aria-label', def.name);
    document.querySelectorAll('.line').forEach(b => { const on = b.dataset.line === key; b.classList.toggle('on', on); b.setAttribute('aria-current', on ? 'page' : 'false'); });
    lastList = ''; onScreen = new Set(); list.scrollTop = 0;
    if (!data[key]) {
      $('#filters').innerHTML = ''; $('#teams').hidden = true;
      countTo(0); $('#countLabel').textContent = def.label(0, 'tonight'); $('#when').textContent = 'Loading';
      setList('<li class="empty">Loading</li>');
    }
    try { await ensure(key); }
    catch {
      if (state.line === key) { $('#when').textContent = ''; setList('<li class="empty">This map did not load.<br><button data-act="retry">Try again</button></li>'); }
      return;
    }
    if (state.line !== key) return;                          // switched again while loading
    layerFor(key).addTo(map);
    lastList = '';
    drawChips(); drawHist(); ripple();
  }
  document.querySelectorAll('.line[data-line]').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.line !== state.line) { history.replaceState(null, '', location.pathname + '#' + b.dataset.line); show(b.dataset.line); }
  }));

  async function showVenue(v) {                             // from the friends feed: find the bar on whichever map has it
    for (const key of [state.line, 'hh', 'sp', 'pl', 'qz']) {
      try { await ensure(key); } catch { continue; }
      const found = data[key].items.find(item => Social.near(v, item));
      if (!found) continue;
      if (key !== state.line) await show(key);
      state.chip = ''; drawChips();
      return setTimeout(() => select(found, 'link'), 60);
    }
    toast('That bar is not on a map right now');
  }

  // ── bottom sheet (phones) ────────────────────────────────────────────────
  const sheet = $('#sheet'), grip = $('#grip'), ribbon = $('#ribbon');
  const offsets = () => { const h = sheet.offsetHeight; return [h - 236, h * .2, 0]; };   // peek, half, full
  let snap = 0, y0 = null, base = 0, moved = 0;
  function setSnap(i) { snap = i; if (mobile.matches) sheet.style.transform = `translateY(${offsets()[i]}px)`; }
  const down = e => { if (!mobile.matches) return; y0 = e.clientY; base = offsets()[snap]; moved = 0; sheet.classList.add('drag'); e.currentTarget.setPointerCapture(e.pointerId); };
  const move = e => { if (y0 === null) return; moved = e.clientY - y0; sheet.style.transform = `translateY(${Math.max(0, Math.min(offsets()[0], base + moved))}px)`; };
  const up = () => {
    if (y0 === null) return;
    y0 = null; sheet.classList.remove('drag');
    if (Math.abs(moved) < 8) return setSnap((snap + 1) % 3);
    const y = base + moved + moved * .35, o = offsets();
    setSnap(o.indexOf(o.reduce((a, b) => (Math.abs(b - y) < Math.abs(a - y) ? b : a))));
  };
  for (const el of [grip, $('.head')]) { el.addEventListener('pointerdown', down); el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up); }

  function place() {                                       // the time ribbon lives in the sheet on phones, over the map on desktop
    if (mobile.matches) { $('#ribbonSlot').appendChild(ribbon); setSnap(snap); }
    else { document.body.appendChild(ribbon); sheet.style.transform = ''; }
    map.invalidateSize();
  }
  mobile.addEventListener('change', place);

  // ── start ────────────────────────────────────────────────────────────────
  const params = new URLSearchParams(location.search);
  const asked = params.get('map') || location.hash.slice(1);
  if (Object.hasOwn(DEFS, asked)) state.line = asked;
  document.body.dataset.line = state.line;
  setTheme(stored('mh-theme'));
  place();
  let wasOpen = null;                                       // Social.available as the chips were last drawn
  Social.init({ api: API, toast, showVenue, addBar, onChange: () => {
    hoods.paint();
    if (!data[state.line]) return;
    if (wasOpen !== Social.available) { wasOpen = Social.available; drawChips(); }
    if (isList(state.chip)) drawHist();
    render();
  } });
  // On for people who are collecting, unless they turned it off.
  window.MappyAccount.on('ready', user => { if (user && stored('mh-hoods') !== 'off') showHoods(true); });
  if (stored('mh-hoods') === 'on') showHoods(true);
  $('#moreBtn').addEventListener('click', () => $('#more').showModal());
  // Desktop remembers this choice. A phone keeps it for the visit only and opens the app next time (see index.html).
  document.addEventListener('click', e => {
    if (!e.target.closest('[data-site-choice]')) return;
    if (!mobile.matches) stored('mh-view', 'site');
    try { sessionStorage.setItem('mh-full-site', '1'); } catch { /* private window */ }
  });

  $('#loader p').textContent = `Finding ${DEFS[state.line].name.toLowerCase()}`;
  show(state.line).then(() => {
    $('#loader').classList.add('done');
    const name = params.get('bar');
    const found = name && items().find(b => b.n === name);
    if (found) setTimeout(() => select(found, 'link'), 500);
    const [slug, lat, lng] = (params.get('venue') || '').split('|');      // from the collection on the full site
    if (slug && lat && lng) showVenue({ slug, lat: +lat, lng: +lng });
  });
})();
