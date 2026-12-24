// Account side of the app: lists, reviews, friends, contributions. Talks to /api/social
// (lib/social.js). If the server does not have it yet, everything here switches itself off.
(function () {
  const esc = window.mhEsc;
  const $ = s => document.querySelector(s);
  const CAT = { overall: 'Overall', hh: 'Happy hour', qz: 'Quizzo', pl: 'Pool', sp: 'Sports' };
  const KINDS = [['star', 'Star', 'starred'], ['save', 'Save', 'saved'], ['wishlist', 'Wishlist', 'wishlisted']];
  const slugify = name => String(name).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/^the\s+/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const metres = (lat1, lng1, lat2, lng2) => {
    const k = Math.PI / 180;
    return Math.hypot((lng2 - lng1) * k * Math.cos(lat1 * k), (lat2 - lat1) * k) * 6371000;
  };
  const stars = n => '★★★★★'.slice(0, n) + '☆☆☆☆☆'.slice(0, 5 - n);
  const some = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
  const ago = d => new Date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

  let api = '', hooks = {}, tab = 'you', board = null, pending = null, armed = false;
  const S = { available: false, user: null, me: null };
  let summary = index([]), mine = index([]), friendIndex = index([]), activity = { marks: [], reviews: [] };
  const reviews = new Map(), drafts = new Map();

  // Venues come back from the server with a slug and a point; bars on the map are matched the same way.
  function index(rows) {
    const map = new Map();
    for (const r of rows) (map.get(r.slug) || map.set(r.slug, []).get(r.slug)).push(r);
    return map;
  }
  const matchAll = (idx, item) => (idx.get(item.slug ||= slugify(item.n)) || []).filter(v => metres(v.lat, v.lng, item.p[0], item.p[1]) <= 200);
  const match = (idx, item) => matchAll(idx, item)[0];
  const bar = item => ({ name: item.n, lat: item.p[0], lng: item.p[1] });

  async function call(method, path, body) {
    const send = window.authedFetch || fetch;
    const res = await send(`${api}/api/social${path}`, {
      method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'That did not work. Try again.');
    return data;
  }

  async function refreshSummary() {
    summary = index((await call('GET', '/summary')).venues);
  }
  let turn = 0;                                             // a slow answer must not undo a later sign-out
  async function refresh() {
    if (!S.available) return;
    const mineNow = ++turn;
    const got = S.user ? await Promise.all([call('GET', '/me'), call('GET', '/friends/activity')]) : [null, { marks: [], reviews: [] }];
    if (mineNow !== turn) return;
    [S.me, activity] = got;
    mine = index(S.me?.marks || []);
    friendIndex = index([...activity.marks, ...activity.reviews]);
    reviews.clear();
    paintButton();
    hooks.onChange?.();
    if ($('#panel').open) paintPanel();
  }
  const report = err => hooks.toast?.(err.message);

  // ── what the map and cards ask ──
  S.has = (item, list) => (list === 'friends' ? !!match(friendIndex, item) : !!match(mine, item)?.[list]);
  S.badges = (item, line) => {
    if (!S.available) return { score: '', tags: '' };
    const v = match(summary, item), cell = v && (v.ratings[line] || v.ratings.overall);
    const own = match(mine, item);
    const friends = [...new Set(matchAll(friendIndex, item).map(x => x.friend.display_name))];
    const tags = [
      ...KINDS.filter(([k]) => own?.[k]).map(([, , word]) => word[0].toUpperCase() + word.slice(1)),
      ...(friends.length ? [`${esc(friends.slice(0, 2).join(' and '))}${friends.length > 2 ? ` and ${friends.length - 2} more` : ''} on this`] : []),
    ];
    return {
      score: cell ? `<span class="score"><b>★ ${cell.avg}</b> (${cell.n})</span>` : '',
      tags: tags.length ? `<div class="mine">${tags.map(t => `<span>${t}</span>`).join('')}</div>` : '',
    };
  };

  S.marksHtml = item => {
    if (!S.available) return '';
    const own = match(mine, item);
    return `<div class="marks">${KINDS.map(([k, label]) => `<button data-mark="${k}" aria-pressed="${!!own?.[k]}">${label}</button>`).join('')}</div>`;
  };

  function draftFor(item, line) {
    if (!drafts.has(item.id)) {
      const old = (S.me?.reviews || []).find(r => r.category === line && S.near(r, item));
      drafts.set(item.id, { category: line, rating: old?.rating || 0, text: old?.text || '' });
    }
    return drafts.get(item.id);
  }

  S.reviewsHtml = (item, line) => {
    if (!S.available) return '';
    const venue = match(summary, item);
    const got = venue && reviews.get(venue.venue_id);
    if (venue && !got) loadReviews(venue.venue_id);
    const list = !venue ? '' : !got ? '<p class="soft">Loading reviews</p>' : got.reviews.map(r => `<article class="review">
        <header><span>${esc(r.author.display_name)} <small>@${esc(r.author.handle)}${r.friend ? ', friend' : ''}</small></span><small>${CAT[r.category]}, ${ago(r.updated_at)}</small></header>
        <span aria-label="${+r.rating} of 5 stars">${stars(+r.rating)}</span>${r.text ? `<p>${esc(r.text)}</p>` : ''}
        ${r.mine ? `<button data-delete-review="${esc(r.id)}">Delete my review</button>` : ''}</article>`).join('');
    let form = '<p class="soft"><a href="#" data-signin role="button">Sign in</a> to rate this bar.</p>';
    if (S.user) {
      const d = draftFor(item, line);
      form = `<div class="review-form">
        <div class="stars-pick" role="group" aria-label="Your rating">${[1, 2, 3, 4, 5].map(n => `<button data-rate="${n}" class="${n <= d.rating ? 'on' : ''}" aria-label="${n} stars" aria-pressed="${n === d.rating}">★</button>`).join('')}</div>
        <select data-draft="category" aria-label="What you are rating">${[...new Set(['overall', line])].map(c => `<option value="${c}"${c === d.category ? ' selected' : ''}>${CAT[c]}</option>`).join('')}</select>
        <textarea data-draft="text" maxlength="500" placeholder="What should people know? (optional)" aria-label="Your review">${esc(d.text)}</textarea>
        <p class="soft">Posts publicly as ${esc(S.me?.profile.display_name || '')} @${esc(S.me?.profile.handle || '')}. Change the name under your account.</p>
        <button class="btn primary small" data-post>Post review</button></div>`;
    }
    return `<div class="reviews"><h3>Reviews</h3>${list}${venue ? '' : '<p class="soft">No reviews yet. Yours would be the first.</p>'}${form}</div>`;
  };

  const loading = new Set();
  async function loadReviews(id) {
    if (loading.has(id)) return;
    loading.add(id);
    try { reviews.set(id, await call('GET', `/venues/${encodeURIComponent(id)}/reviews`)); }
    catch (err) { reviews.set(id, { reviews: [], friend_marks: [] }); report(err); }
    loading.delete(id);
    hooks.onChange?.();
  }

  // Ask for sign-in, then carry out what the person was doing.
  function needUser(then, why) {
    if (S.user) return true;
    pending = then || null;
    $('#auth-why').textContent = why || 'Sign in to keep lists, write reviews and add friends.';
    openDialog($('#authModal'));
    $('#authModal').classList.add('show');
    return false;
  }
  S.needUser = needUser;

  async function toggle(item, kind) {
    const on = !match(mine, item)?.[kind];
    try {
      await call('PUT', '/marks', { ...bar(item), [kind]: on });
      await refresh();
      hooks.toast?.(on ? `Added to your ${kind === 'save' ? 'saved bars' : kind === 'star' ? 'stars' : 'wishlist'}` : 'Removed');
    } catch (err) { report(err); }
  }

  // Clicks inside a card. Returns true when this module dealt with it.
  S.cardClick = (e, item, line) => {
    const el = e.target.closest('[data-mark],[data-rate],[data-post],[data-delete-review],[data-signin]');
    if (!el) return !!e.target.closest('.reviews');          // typing and picking must not fold the card
    if (el.dataset.mark) { if (needUser(() => toggle(item, el.dataset.mark))) toggle(item, el.dataset.mark); }
    else if (el.hasAttribute('data-signin')) { e.preventDefault(); needUser(); }
    else if (el.dataset.rate) { draftFor(item, line).rating = +el.dataset.rate; hooks.onChange?.(); }
    else if (el.hasAttribute('data-post')) post(item, line);
    else if (el.dataset.deleteReview) {
      call('DELETE', `/reviews/${encodeURIComponent(el.dataset.deleteReview)}`)
        .then(async () => { drafts.delete(item.id); await refreshSummary(); await refresh(); }).catch(report);
    }
    return true;
  };
  S.cardInput = (e, item, line) => {
    const key = e.target.dataset.draft;
    if (key) draftFor(item, line)[key] = e.target.value;
  };

  async function post(item, line) {
    const d = draftFor(item, line);
    if (!d.rating) return hooks.toast?.('Pick a star rating first');
    try {
      await call('PUT', '/reviews', { ...bar(item), ...d });
      await refreshSummary();
      await refresh();
      hooks.toast?.('Review posted');
    } catch (err) { report(err); }
  }

  // ── the account panel ──
  const openDialog = d => { if (!d.open) d.showModal(); };
  function paintButton() {
    const b = $('#account');
    const name = S.me?.profile.display_name || S.user?.displayName || '';
    b.classList.toggle('in', !!S.user);
    const photo = S.user && /^https:\/\//.test(S.user.photoURL || '') ? S.user.photoURL : '';
    b.innerHTML = !S.user ? 'Sign in' : photo ? `<img src="${esc(photo)}" alt="">` : esc((name || 'Me').slice(0, 1).toUpperCase());
    b.setAttribute('aria-label', S.user ? `Your account, ${name}` : 'Sign in and settings');
  }

  const themeRow = () => `<label class="check"><input type="checkbox" data-theme-toggle ${document.body.dataset.theme === 'elline' ? 'checked' : ''}> Daylight colors</label>`;
  const links = '<p class="soft"><a href="index.html">Classic site</a> &nbsp; <a href="draw.html">Draw Philly</a> &nbsp; <a href="softball.html">Softball</a> &nbsp; <a href="bki.html">BKI</a></p>';

  function youTab() {
    if (!S.user || !S.me) {
      return `<p class="soft">Keep a list of favorite bars, rate them and see what your friends think.</p>
        ${S.available ? '<button class="btn primary wide" data-open-signin>Sign in or create an account</button>' : '<p class="soft">Accounts are not switched on yet.</p>'}
        ${themeRow()}${links}`;
    }
    const { profile: p, contributions: c, badges } = S.me;
    return `<div class="stats">${[['Bars added', c.added], ['Fixes', c.edits], ['Reviews', c.reviews], ['Points', c.points]]
      .map(([label, n]) => `<div><b>${+n}</b><span>${label}</span></div>`).join('')}</div>
      <p class="soft">${c.pending ? `${+c.pending} of your changes are waiting for approval. ` : ''}An approved new bar is worth 10 points, an approved fix 4, and a reviewed bar 2 (up to 40 bars).</p>
      <a class="btn wide" href="index.html">Add a bar or fix one</a>
      <h3 class="section">Badges</h3>${badges.map(b => `<div class="badge${b.earned ? ' earned' : ''}"><b>${esc(b.label)}</b><em>${+b.have} of ${+b.need}</em><small>${esc(b.hint)}</small><i style="--w:${Math.round(100 * b.have / b.need)}%"></i></div>`).join('')}
      <h3 class="section">Profile</h3>
      <label class="field">Name others see<input data-profile="display_name" value="${esc(p.display_name)}" maxlength="40"></label>
      <label class="field">Handle<input data-profile="handle" value="${esc(p.handle)}" maxlength="20" autocapitalize="none" spellcheck="false"></label>
      <button class="btn small" data-save-profile style="margin-top:10px">Save name and handle</button>
      <label class="check"><input type="checkbox" data-setting="share_with_friends" ${p.share_with_friends ? 'checked' : ''}> Friends can see my lists and reviews in their feed</label>
      <label class="check"><input type="checkbox" data-setting="show_on_leaderboard" ${p.show_on_leaderboard ? 'checked' : ''}> Show my name and points on the leaderboard</label>
      ${themeRow()}
      <div class="row"><button class="btn small" data-signout>Sign out</button><button class="btn small" data-wipe>${armed ? 'Press again to delete' : 'Delete my lists and reviews'}</button></div>${links}`;
  }

  function friendsTab() {
    if (!S.user || !S.me) return '<p class="soft">Sign in to add friends.</p><button class="btn primary wide" data-open-signin>Sign in</button>';
    const { profile: p, requests, friends } = S.me;
    const person = (f, buttons) => `<div class="person"><span class="grow">${esc(f.display_name)}<small>@${esc(f.handle)}</small></span>${buttons}</div>`;
    const feed = [...activity.marks.map(m => ({ ...m, what: KINDS.filter(([k]) => m[k]).map(k => k[2]).join(', ') })),
      ...activity.reviews.map(r => ({ ...r, what: `gave ${+r.rating} stars to` }))]
      .sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at)).slice(0, 40);
    S.feed = feed;
    return `<p class="soft">Your code is <span class="code">${esc(p.friend_code)}</span>. Share it, or your handle @${esc(p.handle)}.</p>
      <div class="row"><input id="friend-to" placeholder="Their handle or code" autocapitalize="none" spellcheck="false" aria-label="Their handle or code"><button class="btn primary small" data-add-friend>Add friend</button></div>
      ${requests.incoming.length ? `<h3 class="section">Asking to be your friend</h3>${requests.incoming.map(f => person(f, `<button class="btn primary small" data-accept="${esc(f.id)}">Accept</button><button class="btn small" data-remove="${esc(f.id)}">No</button>`)).join('')}` : ''}
      ${requests.outgoing.length ? `<h3 class="section">Waiting on them</h3>${requests.outgoing.map(f => person(f, `<button class="btn small" data-remove="${esc(f.id)}">Cancel</button>`)).join('')}` : ''}
      <h3 class="section">Lately</h3>${feed.length ? feed.map((x, i) => `<div class="person"><span class="grow">${esc(x.friend.display_name)} ${esc(x.what)} <b>${esc(x.name)}</b>${x.text ? `<small>${esc(x.text)}</small>` : ''}</span><button class="btn small" data-show="${i}">Show</button></div>`).join('') : '<p class="soft">Nothing yet. Bars your friends star, save or review show up here.</p>'}
      <h3 class="section">Friends</h3>${friends.length ? friends.map(f => person(f, `<button class="btn small" data-remove="${esc(f.id)}">Remove</button>`)).join('') : '<p class="soft">No friends added yet.</p>'}`;
  }

  function boardTab() {
    if (!S.available) return '<p class="soft">Accounts are not switched on yet.</p>';
    if (!board) { call('GET', '/leaderboard').then(d => { board = d.people; paintPanel(); }).catch(err => { board = []; report(err); paintPanel(); }); return '<p class="soft">Loading</p>'; }
    const join = S.me && !S.me.profile.show_on_leaderboard ? '<p class="soft">You are not listed. Turn it on under You.</p>' : '';
    return `<p class="soft">The people keeping the map right.</p>${join}${board.length ? board.map((x, i) => `<div class="person"><b class="rank">${i + 1}</b><span class="grow">${esc(x.display_name)}<small>${+x.added} added, ${some(+x.edits, 'fix', 'fixes')}, ${some(+x.reviews, 'review')}</small></span><b>${+x.points}</b></div>`).join('') : '<p class="soft">Nobody is listed yet. Be the first.</p>'}`;
  }

  function paintPanel() {
    $('#panel-title').textContent = tab === 'you' ? S.me?.profile.display_name || 'You' : tab === 'friends' ? 'Friends' : 'Leaderboard';
    $('#panel-tabs').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
    $('#panel-body').innerHTML = tab === 'you' ? youTab() : tab === 'friends' ? friendsTab() : boardTab();
  }

  const act = async (fn, done) => {
    try { await fn(); board = null; await refresh(); paintPanel(); if (done) hooks.toast?.(done); } catch (err) { report(err); }
  };

  S.init = async options => {
    ({ api, ...hooks } = options);
    $('#account').addEventListener('click', () => { tab = 'you'; armed = false; board = null; paintPanel(); openDialog($('#panel')); });
    document.querySelectorAll('dialog').forEach(d => d.addEventListener('click', e => {
      if (e.target === d || e.target.closest('[data-close]')) d.close();
    }));
    $('#authModal').addEventListener('close', () => $('#authModal').classList.remove('show'));
    $('#panel-tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { tab = b.dataset.tab; paintPanel(); } });
    $('#panel-body').addEventListener('change', e => {
      if (e.target.matches('[data-theme-toggle]')) return hooks.setTheme(e.target.checked ? 'elline' : 'lastcall');
      const key = e.target.dataset.setting;
      if (key) act(() => call('PUT', '/me', { [key]: e.target.checked }), 'Saved');
    });
    $('#panel-body').addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      const d = b.dataset;
      if (b.hasAttribute('data-open-signin')) { $('#panel').close(); needUser(); }
      else if (b.hasAttribute('data-signout')) { window.signOutUser?.(); $('#panel').close(); }
      else if (b.hasAttribute('data-save-profile')) {
        const body = Object.fromEntries([...$('#panel-body').querySelectorAll('[data-profile]')].map(i => [i.dataset.profile, i.value.trim()]));
        act(() => call('PUT', '/me', body), 'Saved');
      } else if (b.hasAttribute('data-wipe')) {
        if (!armed) { armed = true; return paintPanel(); }
        armed = false;
        act(async () => {
          await call('DELETE', '/me');
          S.user = null; S.me = null; drafts.clear();        // asking for /me again would create a new profile
          await window.signOutUser?.();
          await refreshSummary(); $('#panel').close();
        }, 'Deleted');
      } else if (b.hasAttribute('data-add-friend')) {
        const to = $('#friend-to').value.trim();
        if (to) act(() => call('POST', '/friends', { to }), 'Done');
      } else if (d.accept) act(() => call('POST', `/friends/${encodeURIComponent(d.accept)}/accept`), 'You are friends now');
      else if (d.remove) act(() => call('DELETE', `/friends/${encodeURIComponent(d.remove)}`));
      else if (d.show !== undefined) { $('#panel').close(); hooks.showVenue(S.feed[+d.show]); }
    });

    document.addEventListener('auth-changed', e => {
      if ((e.detail.user?.uid || null) !== (S.user?.uid || null)) { drafts.clear(); S.me = null; }
      S.user = e.detail.user || null;
      paintButton();
      if (S.user && $('#authModal').open) $('#authModal').close();
      const then = S.user && pending; pending = null;
      refresh().then(() => then && then()).catch(report);
    });

    paintButton();
    try { await refreshSummary(); S.available = true; } catch { S.available = false; }
    if (S.available && S.user) await refresh().catch(report);
    hooks.onChange?.();
  };
  S.slugify = slugify;
  S.near = (v, item) => slugify(item.n) === v.slug && metres(v.lat, v.lng, item.p[0], item.p[1]) <= 200;

  window.MappySocial = S;
})();
