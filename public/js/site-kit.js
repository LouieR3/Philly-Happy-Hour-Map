// Collecting, rating and fixing bars on the current site (2026-12-24). The work is done by the modules the
// app uses too; this file only puts them into the popups, the add and edit buttons and the corner counter.
//
//   MappySite.strip('qz', { n, p: [lat, lng] }, { rows, now })   the buttons at the bottom of a popup
//   MappySite.add('qz')                                          the add form
//   MappySite.fix('qz', rows)                                    pick a bar by name, then the fix form
//
// Load before the map scripts. Map codes: hh happy hour, qz quizzo, pl pool, sp sports.
(function () {
  const A = window.MappyAccount, H = window.MappyHoods, Cheer = window.Cheer, Form = window.MappyBarForm, esc = window.mhEsc;
  if (!A || !H || !Cheer || !Form) return;                   // the maps check for MappySite and carry on without it
  const API = location.hostname === 'localhost' ? 'http://localhost:3000' : 'https://philly-happy-hour-map-production.up.railway.app';
  const KINDS = [['star', 'Star'], ['save', 'Save'], ['wishlist', 'Wishlist']];
  const WORDS = { star: ['Starred', 'Star removed'], save: ['Saved', 'No longer saved'], wishlist: ['On your wishlist', 'Off your wishlist'] };
  const CAT = { overall: 'Overall', hh: 'Happy hour', qz: 'Quizzo', pl: 'Pool', sp: 'Sports' };
  window.L?.Popup.mergeOptions({ autoPanPaddingTopLeft: [10, 66] });   // the popups are taller now; keep them clear of the search box
  const S = {}, bars = new Map();                            // bars: what each open strip belongs to
  let pending = null;

  const toast = Cheer.toast, sent = () => {};
  const venueOf = item => A.matchAll(A.summary, item)[0];

  // Ask for sign-in, then carry out what the person was doing.
  function need(then, why) {
    if (A.user) return then();
    pending = then;
    toast(why);
    window.openAuthModal?.();
  }
  document.getElementById('authModal')?.addEventListener('hidden.bs.modal', () => { if (!window.currentUser) pending = null; });

  // ── the strip in a popup ──
  function inner({ map, item }) {
    const own = A.markOf(item), mine = A.reviewOf(item, map) || A.reviewOf(item, 'overall'), v = venueOf(item), cell = v && (v.ratings[map] || v.ratings.overall);
    const rate = mine ? `You gave ★ ${+mine.rating}` : cell ? `Rate it (★ ${cell.avg})` : 'Rate it';
    return `${A.available ? `<div>${KINDS.map(([k, label]) => `<button type="button" data-do="${k}" aria-pressed="${!!own?.[k]}">${label}</button>`).join('')}</div>` : ''}
      <div>${A.available ? `<button type="button" data-do="review">${rate}</button>` : ''}<button type="button" data-do="fix">Fix info</button></div>`;
  }
  S.strip = (map, item, { rows = [], now = {} } = {}) => {
    const id = `${map}|${A.slugify(item.n)}|${item.p}`;
    bars.set(id, { map, item, rows, now });
    return `<div class="mk-acts" data-strip="${esc(id)}">${inner(bars.get(id))}</div>`;
  };
  function paintStrips() {
    document.querySelectorAll('.mk-acts').forEach(el => {
      const b = bars.get(el.dataset.strip), at = el.contains(document.activeElement) && document.activeElement.dataset.do;
      if (!b) return;
      el.innerHTML = inner(b);
      if (at) el.querySelector(`[data-do="${at}"]`)?.focus({ preventScroll: true });
    });
  }
  const button = (item, act) => [...document.querySelectorAll('.mk-acts')].find(el => bars.get(el.dataset.strip)?.item === item)?.querySelector(`[data-do="${act}"]`);

  document.addEventListener('click', e => {
    const btn = e.target.closest?.('.mk-acts [data-do]'), b = btn && bars.get(btn.closest('.mk-acts').dataset.strip);
    if (!b) return;
    const act = btn.dataset.do;
    if (act === 'review') need(() => review(b), 'Sign in to rate this bar.');
    else if (act === 'fix') need(() => Form.edit({ api: API, ...b, onSent: sent }), 'Sign in to fix a bar, so you get the credit for it.');
    else if (A.user) A.toggle(b.item, act);
    else need(() => A.toggle(b.item, act, true), 'Sign in to start your collection.');
  });

  // ── add, and fix by name ──
  S.add = map => need(() => Form.add({ api: API, map, onSent: sent }), 'Sign in to add a bar, so you get the credit for it.');
  S.fix = (map, rows) => need(() => {
    const [name, street] = map === 'qz' ? ['BUSINESS', 'ADDRESS_STREET'] : ['Name', 'Address'], groups = new Map();
    for (const r of rows || []) {
      const key = `${r[name]}|${r[street]}`;
      if (r[name]) (groups.get(key) || groups.set(key, []).get(key)).push(r);
    }
    const all = [...groups.values()].sort((a, b) => a[0][name].localeCompare(b[0][name]));
    const d = dialog('mk-which', 'Which bar needs a fix?', '<label class="mk-label">Bar name<input autocomplete="off" placeholder="Start typing"></label><ul class="mk-hits"></ul>');
    const box = d.querySelector('input'), list = d.querySelector('.mk-hits');
    let hits = [];
    const draw = () => {
      const q = box.value.trim().toLowerCase();
      hits = q ? all.filter(g => g[0][name].toLowerCase().includes(q)).slice(0, 6) : [];
      list.innerHTML = hits.map((g, i) => `<li><button type="button" data-hit="${i}">${esc(g[0][name])}<small>${esc(g[0][street])}</small></button></li>`).join('')
        || (q ? '<li class="mk-soft">No bar by that name on this map. You can add it instead.</li>' : '');
    };
    box.addEventListener('input', draw);
    list.addEventListener('click', e => {
      const g = hits[e.target.closest('[data-hit]')?.dataset.hit]; if (!g) return;
      d.close();
      Form.edit({ api: API, map, rows: g, item: { n: g[0][name], p: [parseFloat(g[0].Latitude), parseFloat(g[0].Longitude)] }, onSent: sent });
    });
    box.focus();
  }, 'Sign in to fix a bar, so you get the credit for it.');

  function dialog(id, title, body) {
    document.getElementById(id)?.remove();
    const d = document.createElement('dialog');
    d.id = id; d.className = 'mk'; d.setAttribute('aria-labelledby', `${id}-title`);
    d.innerHTML = `<div class="mk-head"><h2 id="${id}-title">${title}</h2><button type="button" class="mk-x" data-shut>Close</button></div><div data-body>${body}</div>`;
    d.addEventListener('click', e => { if (e.target.closest('[data-shut]')) d.close(); });
    d.addEventListener('close', () => d.remove());
    document.body.append(d);
    d.showModal();
    return d;
  }

  // ── rate and review ──
  function review({ map, item }) {
    const d = dialog('mk-review', esc(item.n), ''), body = d.querySelector('[data-body]'), drafts = {};
    let cat = map, others = null, busy = false;
    const strip = n => `<span class="mk-stars" style="--fill:${n * 20}%"></span>`;
    const draft = () => (drafts[cat] ||= (old => ({ rating: +old?.rating || 0, text: old?.text || '', id: old?.id }))(A.reviewOf(item, cat)));
    const list = () => (!others ? '' : others.map(r => `<article class="mk-said"><b>${esc(r.author.display_name)}</b> ${strip(+r.rating)}<small>${CAT[r.category]}</small>${r.text ? `<p>${esc(r.text)}</p>` : ''}</article>`).join('') || '<p class="mk-soft">No reviews yet. Yours would be the first.</p>');
    function draw() {
      const now = draft(), p = A.me?.profile;
      body.innerHTML = `<div class="mk-rate"><span class="mk-pickstar">${strip(now.rating)}<span role="group" aria-label="Your rating">${Array.from({ length: 10 }, (_, i) => (i + 1) / 2)
          .map(n => `<button type="button" data-rate="${n}" aria-label="${n} ${n === 1 ? 'star' : 'stars'}" aria-pressed="${n === now.rating}"></button>`).join('')}</span></span><b>${now.rating ? `${now.rating} of 5` : 'Tap to rate'}</b></div>
        <label class="mk-label">What you are rating<select>${[map, 'overall'].map(c => `<option value="${c}"${c === cat ? ' selected' : ''}>${CAT[c]}</option>`).join('')}</select></label>
        <label class="mk-label">What should people know? (optional)<textarea maxlength="500">${esc(now.text)}</textarea></label>
        ${p ? `<p class="mk-soft">Posts publicly as ${esc(p.display_name)} @${esc(p.handle)}.</p>` : ''}
        <div class="mk-error" role="alert"></div>
        <div class="mk-row">${now.id ? '<button type="button" class="mk-btn" data-delete>Delete</button>' : ''}<button type="button" class="mk-btn go" data-post>${now.id ? 'Update review' : 'Post review'}</button></div>${list()}`;
    }
    const say = t => { const el = body.querySelector('.mk-error'); if (el) el.textContent = t; };
    body.addEventListener('input', e => { if (e.target.matches('textarea')) draft().text = e.target.value; });
    body.addEventListener('change', e => { if (e.target.matches('select')) { cat = e.target.value; draw(); } });
    body.addEventListener('click', async e => {
      const b = e.target.closest('button'); if (!b || busy) return;
      if (b.dataset.rate) {
        draft().rating = +b.dataset.rate; draw();
        body.querySelector(`[data-rate="${b.dataset.rate}"]`).focus();
        Cheer.fill(body.querySelector('.mk-stars'), +b.dataset.rate * 20);
        return Cheer.pop(body.querySelector('.mk-pickstar'));
      }
      const now = draft();
      if (b.hasAttribute('data-post') && !now.rating) { say('Pick a star rating first.'); return Cheer.nope(body.querySelector('.mk-pickstar')); }
      busy = true;
      try {
        if (b.hasAttribute('data-delete')) { await A.deleteReview(now.id); d.close(); toast('Review deleted'); } else {
          await A.saveReview(item, { category: cat, rating: now.rating, text: now.text });
          d.close();
          const where = H.lineFor(item);
          toast(`${now.id ? 'Review updated' : 'Review posted'}${where ? `. ${where}` : ''}`);
          Cheer.pop(button(item, 'review'));
        }
      } catch (err) { say(err.message); Cheer.nope(b); }
      busy = false;
    });
    draw();
    const v = venueOf(item);
    if (!v) { others = []; return draw(); }
    A.call('GET', `/venues/${encodeURIComponent(v.venue_id)}/reviews`).then(r => {
      others = r.reviews;
      if (d.open && !busy) body.insertAdjacentHTML('beforeend', list());   // added below, so typing is never interrupted
    }).catch(() => {});
  }

  // ── the counter in the corner, and the collection it opens ──
  const pill = document.createElement('button');
  pill.type = 'button'; pill.id = 'mk-pill'; pill.hidden = true;
  document.body.append(pill);
  function paintPill() {
    pill.hidden = !A.available;
    const p = A.me && A.progress();
    if (!p) { pill.textContent = A.user ? 'Your collection' : 'Start your collection'; return; }
    if (!pill.querySelector('b')) pill.innerHTML = '<b>0</b> <span></span>';
    Cheer.count(pill.querySelector('b'), p.have);
    pill.querySelector('span').textContent = `of ${p.total} collected`;
  }
  let allHoods = false;
  function paintCollection() {
    const body = document.querySelector('#mk-collection [data-body]'); if (!body) return;
    const open = body.querySelector('details[open]')?.dataset.hood || '';
    body.innerHTML = A.user ? H.html({ openHood: open, all: allHoods }) + '<button type="button" class="mk-btn wide" data-add>Add a bar</button>'
      : '<p class="mk-soft">Star, save, wishlist or review bars to collect them, and work up from Novice to Expert in each neighborhood.</p><button type="button" class="mk-btn go wide" data-signin>Sign in to start</button>';
  }
  S.collection = () => {
    const d = dialog('mk-collection', 'Your collection', '');
    d.addEventListener('click', e => {
      const b = e.target.closest('[data-body] button'); if (!b) return;
      if (b.dataset.bar) location.href = `app.html?venue=${encodeURIComponent(b.dataset.bar)}`;   // the app can show any bar from any map
      else if (b.hasAttribute('data-all-hoods')) { allHoods = true; paintCollection(); }
      else if (b.hasAttribute('data-set-home')) H.askHome();
      else if (b.hasAttribute('data-add')) { d.close(); S.add('hh'); }
      else if (b.hasAttribute('data-signin')) { d.close(); need(() => S.collection(), 'Sign in to start your collection.'); }
    });
    paintCollection();
    if (A.user) A.loadBars().catch(err => toast(err.message));
  };
  pill.addEventListener('click', S.collection);

  // ── what the account module reports ──
  A.on('change', () => { paintStrips(); paintPill(); paintCollection(); });
  A.on('mark', ({ item, kind, on, undone }) => {
    paintStrips(); paintPill();
    if (undone) return Cheer.nope(button(item, kind));       // the 'fail' message says why
    Cheer.pop(button(item, kind), on);
    const where = on && H.lineFor(item);
    toast(where ? `${WORDS[kind][0]}. ${where}` : WORDS[kind][on ? 0 : 1]);
  });
  A.on('gain', Cheer.gain);
  A.on('fail', msg => toast(msg));
  A.on('user', () => { paintStrips(); paintPill(); });
  A.on('ready', user => {
    const then = user && pending; pending = null;
    then?.();
    const busy = () => document.querySelector('dialog[open], .modal.show');
    if (user && A.me?.profile.home_hood === null) setTimeout(() => { if (!busy() && A.me?.profile.home_hood === null) H.askHome(); }, then ? 2600 : 900);
  });

  // The App switch at the top: the home address opens whichever one was picked last.
  document.addEventListener('click', e => {
    if (e.target.closest?.('[data-app-choice]')) try { localStorage.setItem('mh-view', 'app'); sessionStorage.removeItem('mh-full-site'); } catch { /* private window */ }
  });

  window.MappySite = S;
  A.start({ api: API });
})();
