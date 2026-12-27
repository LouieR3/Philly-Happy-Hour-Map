// Mappy Hour, one page for four maps: each map is a definition in DEFS (its words, filters, card).
// Data comes from data.js, everything to do with accounts from social.js.
(function () {
  // Same convention as the other pages: a local server on :3000, otherwise Railway.
  const API = location.hostname === 'localhost' ? 'http://localhost:3000' : 'https://philly-happy-hour-map-production.up.railway.app';

  const $ = s => document.querySelector(s);
  const Social = window.MappySocial, Drinks = window.MappyDrinks;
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
  const state = { line: 'hh', day: today, t: startTime(), chip: '', team: '', host: '', q: '', sel: null, me: null, within: 0, drink: '', limit: PAGE, mine: false, part: '' };   // mine: only what this person reviewed, from all four maps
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
      name: 'Happy hours', search: 'Bars or drinks',
      drinks: true,
      label: n => (n === 1 ? 'happy hour on' : 'happy hours on'),
      chips: [['food', 'Food']],
      has: (b, c) => b.i.some(i => i[2] === c),
      words: (st, t, day) => {
        if (st.kind === 'open') return st.openEnd ? 'On now, no end time listed' : st.e - t <= 45 ? `Last call: ends in ${st.e - t} min` : `On until ${fmt(st.e)}`;
        if (st.kind === 'later') return `Starts at ${fmt(st.s)}`;
        return st.hasDay ? 'Over for today' : `Not on ${DAY[day]}s`;
      },
      order: (a, b) => (a.st.kind === 'open' ? b.st.e - a.st.e : (a.st.s || 0) - (b.st.s || 0)),
      body: b => {                                          // the drink that was asked for comes first
        const asked = drinkHits(b).map(l => l.deal), rest = asked.length ? [] : b.i.filter(i => state.chip !== 'food' || i[2] === 'food');
        return pills([...asked, ...rest].slice(0, 3).map(i => pill(esc(i[0]), i[1] != null ? '$' + +i[1] : i[3] === 'percent_off' ? +i[4] + '% off' : '$' + +i[4] + ' off')));
      },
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
    if (state.drink && !Drinks.find(item.d, state.drink).length) return false;
    if (state.me && state.within && miles(state.me, item.p) > state.within) return false;
    if (state.host && !item.nights.some(n => n.d === state.day && n.host === state.host)) return false;
    return !state.q || [item.n, item.h, def.text ? def.text(item) : ''].join(' ').toLowerCase().includes(state.q) || (!!def.drinks && Drinks.find(item.d, state.q).length > 0);
  };
  const drinkHits = item => (state.drink || state.q ? Drinks.find(item.d, state.drink || state.q) : []);
  const miles = (a, b) => { const k = Math.PI / 180, x = (b[1] - a[1]) * k * Math.cos(a[0] * k), y = (b[0] - a[0]) * k; return Math.hypot(x, y) * 3959; };
  const away = p => { const m = miles(state.me, p); return m < .1 ? 'under 0.1 mi away' : `${m < 10 ? m.toFixed(1) : Math.round(m)} mi away`; };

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
    const dist = state.me ? `<small>${away(item.p)}</small>` : '';
    const social = Social.badges(item, state.line), open = state.sel === item.id && !mobile.matches;   // phones open the bar sheet instead
    return `<li class="card${open ? ' sel' : ''}" data-id="${item.id}" tabindex="0">
      ${def.photo ? def.photo(item) : ''}<h2>${esc(item.n)}${dist}</h2><div class="hood">${esc(item.h)}${social.score}</div>
      <div class="status ${st.kind}"><i></i>${def.words(st, state.t, state.day)}</div>${def.body(item)}${social.tags}
      <div class="more"><div>${open ? detail(item, state.line) : ''}</div></div></li>`;
  }
  const detail = (item, line) => `${Social.marksHtml(item)}${Social.rateHtml(item, line)}<div class="actions">
        <a href="https://www.google.com/maps/dir/?api=1&destination=${+item.p[0]},${+item.p[1]}" target="_blank" rel="noopener">Directions</a>
        ${DEFS[line].actions(item)}<button data-act="share">Share</button><button data-act="fix">Fix info</button></div>${DEFS[line].more(item)}${Social.reviewsHtml(item)}`;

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

  // Rebuilding a card would drop the keyboard focus, mid-sentence if somebody is typing a review.
  function holdFocus(root) {
    const el = document.activeElement, box = el && root.contains(el) && el.closest('[data-id]');
    if (!box) return () => {};
    const spots = c => [c, ...c.querySelectorAll('button,a,select,textarea')];
    // Named controls are found by name, because the review box adds some once there is a rating.
    const name = ['part', 'rate', 'mark', 'act', 'draft'].filter(k => el.dataset[k]).map(k => `[data-${k}="${el.dataset[k]}"]`)[0];
    const id = box.dataset.id, i = spots(box).indexOf(el), from = el.selectionStart, to = el.selectionEnd;
    return () => {
      const back = root.querySelector(`[data-id="${id}"]`), again = back && (name ? back.querySelector(name) : spots(back)[i]);
      if (!again) return;
      again.focus({ preventScroll: true });
      if (again.tagName === 'TEXTAREA') again.setSelectionRange(from, to);
    };
  }

  let lastList = '', onScreen = new Set();
  function setList(html) {
    if (html === lastList) return;
    const first = lastList === '';
    lastList = html;
    const refocus = holdFocus(list);
    list.innerHTML = html;
    const fresh = [];
    for (const c of list.querySelectorAll('.card')) (onScreen.has(c.dataset.id) || reduced ? c.classList.add('in') : fresh.push(c));
    onScreen = new Set([...list.querySelectorAll('.card')].map(c => c.dataset.id));
    refocus();
    if (!fresh.length) return;
    if (!('IntersectionObserver' in window)) return fresh.forEach(c => c.classList.add('in'));
    const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { root: list, threshold: .02 });
    fresh.forEach((c, i) => { c.style.transitionDelay = first ? Math.min(i, 8) * 40 + 'ms' : '0ms'; io.observe(c); });
  }

  function render({ rebuild = true } = {}) {
    if (bar && rebuild) drawBar();
    if (state.mine) return rebuild && renderMine();
    if (!data[state.line]) return;
    const rated = window.MappyAccount.me?.reviews.length;
    const rows = items().filter(matches).map(bar => ({ bar, st: status(bar, state.day, state.t) }));
    const byItem = new Map(rows.map(r => [r.bar, r.st]));
    const logo = state.team ? window.mhHref(teams[state.team]?.logo) : '';
    for (const item of items()) {
      const el = dot(item); if (!el) continue;
      const st = byItem.get(item);
      el.classList.toggle('gone', !st);
      el.classList.toggle('on', !!st && st.kind === 'open');
      el.classList.toggle('soon', !!st && ((st.kind === 'later' && !!def.countLater) || (!!state.drink && st.kind !== 'open')));
      el.classList.toggle('sel', state.sel === item.id);
      el.classList.toggle('logo', !!st && !!logo);
      el.style.backgroundImage = st && logo ? `url("${logo.replace(/["\\]/g, '')}")` : '';
      const fav = Social.has(item, 'star');
      const pins = rated && !logo ? Social.pinHtml(Social.ratings(item).filter(r => r.category === 'overall' || r.category === state.line)) : '';
      if (el.innerHTML !== pins) el.innerHTML = pins;           // a rated bar shows your rating instead of a dot
      if (el.classList.contains('fav') !== fav || el.classList.contains('rated') !== !!pins) {   // a starred bar is an amber star, drawn over its neighbours
        el.classList.toggle('fav', fav); el.classList.toggle('rated', !!pins);
        marks.get(item.id).setZIndexOffset(pins ? 2000 : fav ? 1000 : 0);
      }
    }
    const counted = rows.filter(r => state.drink || r.st.kind === 'open' || (def.countLater && r.st.kind === 'later'));
    countTo(counted.length);
    $('#countLabel').textContent = state.drink ? `${counted.length === 1 ? 'bar lists' : 'bars list'} ${state.drink}` : def.label(counted.length, state.day === today ? 'tonight' : `on ${DAY[state.day]}`);
    $('#when').textContent = `${state.day === today ? 'Today' : DAY[state.day]} at ${fmt(state.t)}${state.me ? ', nearest first' : ''}`;
    $('#clock').textContent = fmt(state.t);
    $('#whenBtn').textContent = `${state.day === today ? 'Today' : DAY[state.day].slice(0, 3)}, ${fmt(state.t)}`;
    $('#time').value = state.t;
    rects.forEach((r, i) => r.classList.toggle('past', MIN_T + i * STEP <= state.t));
    if (!rebuild) return;

    const rank = ['open', 'later', 'unknown', 'off'];
    rows.sort((a, b) => rank.indexOf(a.st.kind) - rank.indexOf(b.st.kind)
      || (state.me ? miles(state.me, a.bar.p) - miles(state.me, b.bar.p) : 0)
      || (state.drink ? Drinks.cheapest(drinkHits(a.bar)) - Drinks.cheapest(drinkHits(b.bar)) || 0 : 0) || def.order(a, b) || a.bar.n.localeCompare(b.bar.n));
    const keepOff = state.q || isList(state.chip) || state.team || state.drink;       // asked for by name: show it even when closed
    const all = rows.filter(r => keepOff || r.st.kind !== 'off');
    const top = all.slice(0, state.limit);
    if (state.sel && !top.some(r => r.bar.id === state.sel)) { const s = rows.find(r => r.bar.id === state.sel); if (s) top.unshift(s); }
    const done = def.countLater && rows.some(r => r.st.hasDay) && !state.chip && !state.host && !state.q;
    const wider = state.me && state.within ? '<br><button data-act="anywhere">Any distance</button>' : '';
    const empty = state.drink || wider
      ? `<li class="empty">${state.drink ? `No bar here lists ${esc(state.drink)}.` : `Nothing within ${state.within} mi of you matches.`}${state.drink ? '<br><button data-act="any-drink">Any drink</button>' : ''}${wider}</li>`
      : isList(state.chip)
      ? `<li class="empty">${state.chip === 'friends' ? 'None of your friends have marked a bar on this map yet.' : 'Nothing here yet. Open a bar and add it.'}</li>`
      : `<li class="empty">${done ? 'The quizzos for this night are done.' : def.none}<br><button data-act="early">Jump to ${def.countLater ? '7' : '5'} PM</button>${state.q ? '<br><button data-act="add">Not here? Add it</button>' : ''}</li>`;
    let html = top.map(r => card(r.bar, r.st)).join('') || empty;
    if (all.length > top.length) html += `<li class="empty"><button data-act="more">Show ${Math.min(PAGE, all.length - top.length)} more</button></li>`;
    if (state.drink && all.length) html += '<li class="empty">Prices are read from each bar’s menu. Some may be the regular price, so check before you go.</li>';
    setList(html);
  }
  const redraw = () => { lastList = ' '; render(); hoods.paint(); };
  const refilter = () => { state.limit = PAGE; if (!state.mine) drawHist(); render(); };

  // ── the bar sheet (phones) ────────────────────────────────────────────────
  // One bar over the map, so rating it never has to share the screen with the filters.
  const barDialog = $('#bar'), barBody = $('#bar-body');
  let bar = null, lastBar = '';                             // { item, line }
  function drawBar() {
    const { item, line } = bar, d = DEFS[line], st = status(item, state.day, state.t), social = Social.badges(item, line);
    const where = [esc(item.h), ...(state.me ? [away(item.p)] : [])].filter(Boolean).join(', ');
    const html = `<article data-id="${item.id}"><header class="bar-top"><i class="handle"></i><div><h2>${esc(item.n)}</h2><p class="hood">${where}${social.score}</p></div>
      <button data-close class="bar-x" aria-label="Close">×</button></header>
      <div class="bar-main">${d.photo ? d.photo(item) : ''}<div class="status ${st.kind}"><i></i>${d.words(st, state.t, state.day)}</div>${d.body(item)}${detail(item, line)}</div></article>`;
    if (html === lastBar) return;
    lastBar = html;
    const refocus = holdFocus(barBody), y = barDialog.scrollTop;
    barBody.innerHTML = html;
    barDialog.scrollTop = y;
    refocus();
  }
  function openBar(item, line) {
    bar = { item, line }; lastBar = '';
    drawBar();
    barDialog.setAttribute('aria-label', item.n);
    if (!barDialog.open) barDialog.showModal();
    barDialog.scrollTop = 0;
  }
  barDialog.addEventListener('close', () => {
    if (bar && state.mine) fit(mineRows.map(b => b.p), 14);
    else if (bar && mobile.matches) {                            // bring the pin down from the top strip to the middle of the open map
      const y = map.latLngToContainerPoint(bar.item.p).y, room = innerHeight - sheet.offsetHeight + offsets()[snap] - 58;
      if (y > 0 && y < room && room > 300) map.panBy([0, y - room * .55], { animate: !reduced });
    }
    bar = null; barDialog.style.transform = '';
    if (state.sel) { state.sel = null; redraw(); }
  });
  let pullFrom = null;                                      // pull the top down to close it
  barDialog.addEventListener('pointerdown', e => { if (e.target.closest('.bar-top') && !e.target.closest('button')) { pullFrom = e.clientY; barDialog.setPointerCapture(e.pointerId); } });
  barDialog.addEventListener('pointermove', e => { if (pullFrom !== null) barDialog.style.transform = `translateY(${Math.max(0, e.clientY - pullFrom)}px)`; });
  const letGo = e => { if (pullFrom === null) return; const far = e.clientY - pullFrom; pullFrom = null; if (e.type === 'pointerup' && far > 90) barDialog.close(); else barDialog.style.transform = ''; };
  barDialog.addEventListener('pointerup', letGo); barDialog.addEventListener('pointercancel', letGo);

  // ── only what you reviewed, from all four maps ────────────────────────────
  const mineLayer = L.layerGroup();
  let mineRows = [];
  function renderMine() {
    const all = Social.reviewed(), parts = Object.keys(Social.CAT).filter(k => all.some(b => b.reviews.some(r => r.category === k)));
    if (!parts.includes(state.part)) state.part = '';
    const chips = parts.length > 1 ? [['', 'All'], ...parts.map(k => [k, Social.CAT[k]])] : [];
    const chipHtml = chips.map(([k, label]) => `<button data-part="${k}" class="${k ? `cat-${k} ` : ''}${k === state.part ? 'on' : ''}">${k ? `<span class="cat cat-${k}">${label}</span>` : label}</button>`).join('');
    if ($('#filters').innerHTML !== chipHtml) $('#filters').innerHTML = chipHtml;
    if (state.me) all.sort((a, b) => miles(state.me, a.p) - miles(state.me, b.p));
    mineRows = all.map(b => (state.part ? { ...b, reviews: b.reviews.filter(r => r.category === state.part) } : b))
      .filter(b => b.reviews.length && b.n.toLowerCase().includes(state.q));
    countTo(mineRows.length);
    $('#countLabel').textContent = `${mineRows.length === 1 ? 'bar' : 'bars'} you reviewed`;
    $('#when').textContent = 'From all four maps';
    mineLayer.clearLayers();
    for (const b of mineRows) {
      const icon = L.divIcon({ className: '', html: `<i class="dot on rated">${Social.pinHtml(b.reviews)}</i>`, iconSize: [16, 16] });
      mineLayer.addLayer(L.marker(b.p, { icon, title: b.n, keyboard: false }).on('click', () => openReviewed(b)));
    }
    setList(mineRows.map((b, i) => Social.reviewedCard(b, i, state.me ? away(b.p) : '')).join('')
      || `<li class="empty">${all.length ? 'None of your reviews match.' : 'Nothing reviewed yet. Open any bar and tap the stars.'}<br><button data-act="mine-off">Back to the map</button></li>`);
  }
  function setMine(on) {
    state.mine = on; state.part = '';
    document.body.classList.toggle('only-mine', on);
    $('#mineBtn').setAttribute('aria-pressed', on);
    if (on) { layers[state.line]?.remove(); mineLayer.addTo(map); } else { mineLayer.remove(); if (data[state.line]) layerFor(state.line).addTo(map); }
    $('#q').value = state.q = ''; $('#q').placeholder = on ? 'Search your reviews' : def.search;
    state.sel = null; lastList = ''; list.scrollTop = 0;
    if (!on && data[state.line]) { drawChips(); drawHist(); }
    render(); setSnap(on && snap === 0 ? 1 : snap);
    if (on) fit(mineRows.map(b => b.p), 14);
  }
  async function openReviewed(b) {                          // open it on the map its rating is about
    const parts = b.reviews.map(r => r.category).filter(c => c !== 'overall');
    const hit = await findVenue({ slug: b.slug, lat: b.p[0], lng: b.p[1] }, [...parts, state.line]);
    if (!hit) return toast('That bar is not on a map right now');
    Social.ratePart(hit.item, b.reviews[0].category);
    if (mobile.matches) { openBar(hit.item, hit.key); return flyToPin(hit.item.p); }
    if (hit.key === state.line) setMine(false); else await show(hit.key);
    setTimeout(() => select(hit.item, 'link'), 60);
  }
  $('#mineBtn').addEventListener('click', () => { if (Social.needUser(() => setMine(true), 'Sign in to see what you reviewed.')) setMine(!state.mine); });

  // Move the map to these points, clear of the sheet on phones and the time bar on desktop.
  const fit = (points, maxZoom) => points.length && map.flyToBounds(L.latLngBounds(points), { maxZoom, duration: reduced ? 0 : .8,
    paddingTopLeft: [60, 130], paddingBottomRight: [60, mobile.matches ? sheet.offsetHeight - offsets()[Math.min(snap, 1)] + 30 : 110] });

  // ── selecting ─────────────────────────────────────────────────────────────
  const byId = id => items().find(i => i.id === id);
  function select(item, from) {
    state.sel = state.sel === item.id && from === 'list' ? null : item.id;
    redraw();
    if (!state.sel) return;
    if (mobile.matches) openBar(item, state.line);
    const el = list.querySelector(`[data-id="${item.id}"]`);
    if (el && from !== 'list' && !mobile.matches) el.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
    flyToPin(item.p);
  }
  function flyToPin(p) {
    const zoom = Math.max(map.getZoom(), 15);
    // On a phone the pin goes in the strip of map between the search bar and the bar sheet.
    const offset = L.point(0, mobile.matches ? map.getSize().y / 2 - Math.max(100, (66 + barDialog.offsetTop) / 2) : 0);
    map.flyTo(map.unproject(map.project(p, zoom).add(offset), zoom), zoom, { duration: reduced ? 0 : .8 });
  }

  const toast = window.Cheer.toast;

  // ── adding and fixing ──
  const sent = () => Social.refreshSent();
  function addBar(name = '') {
    const go = () => window.MappyBarForm.add({ api: API, map: state.line, name, onSent: sent });
    if (Social.needUser(go, 'Sign in to add a bar, so you get the credit for it.')) go();
  }
  function fixBar(item, map) {
    const rows = map === 'qz' ? item.nights.map(n => n.row) : item.row ? [item.row] : [];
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
    if (act === 'mine-off') return setMine(false);
    if (act === 'anywhere') return setWithin(0);
    if (act === 'any-drink') return setDrink('');
    const li = e.target.closest('.card'); if (!li || e.target.closest('a')) return;
    if (li.dataset.reviewed) return openReviewed(mineRows[li.dataset.reviewed]);
    const item = byId(li.dataset.id);
    if (!barClick(e, item, state.line)) select(item, 'list');
  });
  // Presses inside an open bar, in its card or its sheet. True when one was dealt with.
  function barClick(e, item, line) {
    if (Social.cardClick(e, item, line)) return true;
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'cal') addToCalendar(item);
    else if (act === 'fix') fixBar(item, line);
    else if (act === 'share') {
      const url = `${location.href.split(/[?#]/)[0]}?map=${line}&bar=${encodeURIComponent(item.n)}`;
      if (navigator.share) navigator.share({ title: item.n, url }).catch(() => {});
      else navigator.clipboard?.writeText(url).then(() => toast('Link copied'), () => toast('Could not copy the link'));
    } else return false;
    return true;
  }
  barBody.addEventListener('click', e => { if (bar && !e.target.closest('a,[data-close]')) barClick(e, bar.item, bar.line); });
  barBody.addEventListener('input', e => { if (bar) Social.cardInput(e, bar.item, bar.line); });
  list.addEventListener('input', e => { const li = e.target.closest('.card'); if (li) Social.cardInput(e, byId(li.dataset.id), state.line); });
  list.addEventListener('keydown', e => {
    if (e.key !== 'Enter' || !e.target.classList.contains('card')) return;
    if (e.target.dataset.reviewed) openReviewed(mineRows[e.target.dataset.reviewed]); else select(byId(e.target.dataset.id), 'list');
  });
  list.addEventListener('error', e => { if (e.target.tagName === 'IMG') e.target.remove(); }, true);   // dead photo links

  // ── controls ──────────────────────────────────────────────────────────────
  $('#days').innerHTML = Array.from({ length: 7 }, (_, i) => (today + i) % 7)
    .map((d, i) => `<button data-day="${d}" class="${i ? '' : 'on'}">${i ? DAY[d].slice(0, 3) : 'Today'}</button>`).join('');
  const pick = (group, btn) => group.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === btn));
  $('#days').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; state.day = +b.dataset.day; pick(e.currentTarget, b); hostOptions(); refilter(); });

  // Phones: the time and the teams stay folded behind their pills, so the filters are one row.
  function unfold(name, on = !document.body.classList.contains(`${name}-open`)) {
    for (const k of ['when', 'team']) {
      const open = k === name && on;
      document.body.classList.toggle(`${k}-open`, open);
      $(`#${k}Btn`).setAttribute('aria-expanded', open);
    }
    setSnap(snap);
  }
  $('#whenBtn').addEventListener('click', () => unfold('when'));
  $('#teamBtn').addEventListener('click', () => unfold('team'));
  const paintTeam = () => { const b = $('#teamBtn'); b.hidden = !def.teams; b.textContent = state.team || 'Team'; b.classList.toggle('on', !!state.team); };

  function drawChips() {
    paintTeam();
    const chips = [...def.chips, ...(Social.available ? LISTS : [])];
    const within = state.me ? `<select id="within" class="${state.within ? 'on' : ''}" aria-label="Distance from you">${WITHIN.map(([v, label]) => `<option value="${v}"${v === state.within ? ' selected' : ''}>${label}</option>`).join('')}<option value="off">Location off</option></select>` : '';
    $('#filters').innerHTML = (def.drinks ? `<button id="drinkBtn" class="${state.drink ? 'on' : ''}" aria-haspopup="dialog">${esc(state.drink) || 'Find a drink'}</button>` : '') + within
      + chips.map(([d, label]) => `<button data-d="${d}" class="${d === state.chip ? 'on' : ''}">${label}</button>`).join('')
      + (def.hosts ? '<select id="host" aria-label="Quizzo host"></select>' : '');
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
    if (state.mine) { state.part = b.dataset.part; list.scrollTop = 0; render(); return fit(mineRows.map(x => x.p), 14); }
    if (b.id === 'drinkBtn') return openDrinks();
    const choose = () => { state.chip = state.chip === b.dataset.d ? '' : b.dataset.d; drawChips(); refilter(); };
    if (isList(b.dataset.d) && !Social.needUser(choose, 'Sign in to see your lists and your friends.')) return;
    choose();
  });
  $('#filters').addEventListener('change', e => {
    if (e.target.id === 'host') { state.host = e.target.value; refilter(); }
    if (e.target.id === 'within') { if (e.target.value === 'off') leave(); else setWithin(+e.target.value); }
  });
  $('#teams').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    state.team = state.team === b.dataset.team ? '' : b.dataset.team;
    pick(e.currentTarget, state.team ? b : null); paintTeam(); unfold('team', false); refilter();
    if (state.team) fit(items().filter(matches).map(x => x.p), 14);
  });

  // ── where you are ─────────────────────────────────────────────────────────
  // Nothing about it is stored or sent anywhere: distances are worked out on this device.
  const WITHIN = [[0, 'Any distance'], [.25, 'Within ¼ mi'], [.5, 'Within ½ mi'], [1, 'Within 1 mi'], [2, 'Within 2 mi']];
  const FAR = 25;                                           // miles. Past this the map stays on Philadelphia
  const nearBtn = $('#nearBtn');
  let meMarker = null, ring = null;
  const paintNear = () => { nearBtn.setAttribute('aria-pressed', !!state.me); nearBtn.title = state.me ? 'Back to where you are' : 'Show bars near me'; };
  const relist = () => { state.limit = PAGE; list.scrollTop = 0; if (!state.mine) { drawChips(); drawHist(); } redraw(); };
  function setWithin(limit) {
    state.within = limit;
    ring?.remove(); ring = null;
    if (state.within) ring = L.circle(state.me, { radius: state.within * 1609.34, className: 'near-ring', interactive: false }).addTo(map);
    relist(); showNear();
  }
  function showNear() {                                     // you, with the ring or the five nearest bars around you
    if (ring) { const b = ring.getBounds(); return fit([b.getNorthWest(), b.getSouthEast()], 17); }
    const spots = (state.mine ? mineRows : items().filter(matches)).map(b => b.p).sort((a, b) => miles(state.me, a) - miles(state.me, b));
    if (spots.length && miles(state.me, spots[0]) > FAR) return toast(`The nearest bar is ${Math.round(miles(state.me, spots[0]))} mi from you`);
    fit([state.me, ...spots.slice(0, 5)], 16);
  }
  function leave() {
    state.me = null; state.within = 0;
    meMarker?.remove(); ring?.remove(); meMarker = ring = null;
    paintNear(); relist();
  }
  function locate() {
    if (!navigator.geolocation) return toast('This browser cannot share your location');
    if (nearBtn.classList.contains('busy')) return;
    nearBtn.classList.add('busy');
    navigator.geolocation.getCurrentPosition(p => {
      nearBtn.classList.remove('busy');
      state.me = [p.coords.latitude, p.coords.longitude];
      meMarker?.remove();
      meMarker = L.marker(state.me, { icon: L.divIcon({ className: '', html: '<i class="me"></i>', iconSize: [16, 16] }), interactive: false, keyboard: false, zIndexOffset: 3000 }).addTo(map);
      paintNear(); setWithin(state.within);
    }, err => {
      nearBtn.classList.remove('busy');
      toast(err.code === 1 ? 'Location is blocked. Allow it for this site in your browser settings.' : 'Could not find you. Try again.');
    }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 });
  }
  nearBtn.addEventListener('click', locate);                // pressing it again finds you again and brings the map back
  paintNear();

  // ── finding a drink ───────────────────────────────────────────────────────
  const drinkDialog = $('#drinks'), drinkQ = $('#drinkQ');
  function paintDrinks() {
    const q = Drinks.fold(drinkQ.value), all = items(), lists = all.map(b => b.d);
    const groups = Drinks.menu(lists).map(g => ({ ...g, drinks: g.drinks.filter(d => !q || d.names.some(n => n.includes(q))) })).filter(g => g.drinks.length);
    const named = groups.some(g => g.drinks.some(d => d.names.includes(q)));
    const loose = q.length > 2 && !named ? lists.filter(l => Drinks.find(l, q).length).length : 0;
    const row = (value, label, n) => `<button data-drink="${esc(value)}" class="${value === state.drink ? 'on' : ''}">${esc(label)}${n ? `<b>${n}</b>` : ''}</button>`;
    const typed = drinkQ.value.trim();
    $('#drink-list').innerHTML = (state.drink && !q ? `<div class="chips">${row('', 'Any drink')}</div>` : '')
      + (loose ? `<div class="chips">${row(typed, `Menus with “${typed}”`, loose)}</div>` : '')
      + groups.map(g => `<h3>${g.group}</h3><div class="chips">${g.drinks.map(d => row(d.label, d.label, d.bars)).join('')}</div>`).join('')
      + (!loose && !groups.length ? `<p class="soft">No bar lists ${esc(typed)} yet.</p>` : '')
      + `<p class="soft">The number is how many bars list it. We have menus for ${lists.filter(l => l.length).length} of ${all.length} happy hours, and some prices may be the regular ones.</p>`;
  }
  function openDrinks() { drinkQ.value = ''; paintDrinks(); drinkDialog.showModal(); drinkDialog.scrollTop = 0; if (!mobile.matches) drinkQ.focus(); }
  function setDrink(name) {
    state.drink = name; relist();
    const hits = name ? items().filter(matches) : [];
    if (hits.length) fit(hits.map(b => b.p), 15);
  }
  drinkQ.addEventListener('input', paintDrinks);
  $('#drink-form').addEventListener('submit', e => { e.preventDefault(); $('#drink-list button:not([data-drink=""])')?.click(); });
  $('#drink-list').addEventListener('click', e => { const b = e.target.closest('[data-drink]'); if (b) { drinkDialog.close(); setDrink(b.dataset.drink); } });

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
    const hits = state.mine ? [] : items().filter(matches);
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
    if (state.mine) { state.mine = false; document.body.classList.remove('only-mine'); $('#mineBtn').setAttribute('aria-pressed', false); mineLayer.remove(); }
    unfold('when', false);
    Object.values(layers).forEach(l => l.remove());
    state.line = key; def = DEFS[key];
    Object.assign(state, { chip: '', team: '', host: '', drink: '', sel: null, limit: PAGE, q: '' });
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
    if (b.dataset.line === state.line) { if (state.mine) setMine(false); }
    else { history.replaceState(null, '', location.pathname + '#' + b.dataset.line); show(b.dataset.line); }
  }));

  async function findVenue(v, first) {                      // the bar on whichever map has it, trying `first` first
    for (const key of new Set([...first, 'hh', 'sp', 'pl', 'qz'])) {
      try { await ensure(key); } catch { continue; }
      const item = data[key].items.find(x => Social.near(v, x));
      if (item) return { key, item };
    }
    return null;
  }
  async function showVenue(v) {                             // from the friends feed and the collection
    const hit = await findVenue(v, [state.line]);
    if (!hit) return toast('That bar is not on a map right now');
    if (hit.key !== state.line) await show(hit.key); else if (state.mine) setMine(false);
    state.chip = ''; drawChips();
    setTimeout(() => select(hit.item, 'link'), 60);
  }

  // ── bottom sheet (phones) ────────────────────────────────────────────────
  const sheet = $('#sheet'), grip = $('#grip'), ribbon = $('#ribbon');
  // peek (the controls and the top of one card), half, full. Measured, because the controls fold.
  const offsets = () => { const h = sheet.offsetHeight, peek = h - list.offsetTop - 74; return [peek, Math.min(peek, h * .42), 0]; };
  let snap = 0, y0 = null, base = 0, moved = 0;
  function setSnap(i) { snap = i; if (mobile.matches) sheet.style.transform = `translateY(${offsets()[i]}px)`; }
  const down = e => { if (!mobile.matches || (e.currentTarget !== grip && e.target.closest('button'))) return; y0 = e.clientY; base = offsets()[snap]; moved = 0; sheet.classList.add('drag'); e.currentTarget.setPointerCapture(e.pointerId); };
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
    else { document.body.appendChild(ribbon); sheet.style.transform = ''; barDialog.close(); }
    map.invalidateSize();
  }
  mobile.addEventListener('change', () => { place(); if (data[state.line]) redraw(); });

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
    const n = Social.user ? Social.reviewed().length : 0;
    $('#mineBtn').hidden = !Social.available;
    $('#mineBtn').innerHTML = `Reviewed${n ? ` <b>${n}</b>` : ''}`;
    if (state.mine && !Social.user) return setMine(false);
    if (!data[state.line]) return;
    if (wasOpen !== Social.available) { wasOpen = Social.available; if (!state.mine) drawChips(); }
    if (isList(state.chip) && !state.mine) drawHist();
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
