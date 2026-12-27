// Account side of the app: lists, reviews, friends, contributions. Talks to /api/social
// (lib/social.js). If the server does not have it yet, everything here switches itself off.
(function () {
  const esc = window.mhEsc;
  const $ = s => document.querySelector(s);
  // The two things a rating can be about: the bar itself (amber), or the one part of it a map is for (each its own color).
  // Each has a name, an icon and a color, set by .cat-* in app.css, so nobody rates the wrong one.
  const CAT = { overall: 'The bar', hh: 'Happy hour', qz: 'Quizzo', pl: 'Pool', sp: 'Sports' };
  const ASK = {
    overall: ['Rate the bar itself', 'Drinks, food, service and the room', 'What is this place like? (optional)', 'bar rating'],
    hh: ['Rate the happy hour', 'The deals, the choice and the hours', 'How are the deals? (optional)', 'happy hour rating'],
    qz: ['Rate the quizzo', 'The host, the questions, the crowd and the prizes', 'How was the quizzo? (optional)', 'quizzo rating'],
    pl: ['Rate the pool', 'The tables, the cues, the price and the wait', 'How are the tables? (optional)', 'pool rating'],
    sp: ['Rate it for watching a game', 'The screens, the sound and the crowd', 'What is game day like? (optional)', 'sports rating'],
  };
  const KINDS = [['star', 'Star', 'starred'], ['save', 'Save', 'saved'], ['wishlist', 'Wishlist', 'wishlisted']];
  const A = window.MappyAccount, H = window.MappyHoods, Cheer = window.Cheer;   // who, what they collected, and the rewards
  // The stars are one masked strip filled from the left, so a half is exactly half.
  const stars = n => `<span class="stars" style="--fill:${n * 20}%" role="img" aria-label="${n} of 5 stars"></span>`;
  const HALVES = [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5];
  const picker = n => `<div class="stars-pick"><span class="pick"><span class="stars" style="--fill:${n * 20}%"></span>
    <span class="halves" role="group" aria-label="Your rating">${HALVES.map(h => `<button data-rate="${h}" aria-label="${h} ${h === 1 ? 'star' : 'stars'}" aria-pressed="${h === n}"></button>`).join('')}</span></span>
    <b>${n ? `${n} of 5` : 'Tap to rate'}</b></div>`;
  const some = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
  const ago = d => new Date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

  let hooks = {}, tab = 'you', board = null, pending = null, armed = false, openHood = '', allHoods = false, sent = null;
  const S = { get available() { return A.available; }, get user() { return A.user; }, get me() { return A.me; } };
  let friendIndex = A.index([]);
  const reviews = new Map(), stale = new Set(), drafts = new Map(), rating = new Map();   // rating: bar -> which category its form is on
  const { call, matchAll } = A;
  const match = (idx, item) => matchAll(idx, item)[0];
  const report = err => hooks.toast?.(err.message);

  A.on('change', () => {
    friendIndex = A.index([...A.activity.marks, ...A.activity.reviews]);
    reviews.forEach((_, id) => stale.add(id));               // shown until the fresh copy arrives
    paintButton(); paintCollect();
    hooks.onChange?.();
    if ($('#panel').open) paintPanel();
  });
  const WORDS = { star: ['Starred', 'Star removed'], save: ['Saved', 'No longer saved'], wishlist: ['On your wishlist', 'Off your wishlist'] };
  // Where this bar is open right now: its sheet on a phone, its card in the list otherwise.
  const cardOf = item => $('#bar[open]')?.querySelector(`[data-id="${item.id}"]`) || $('#list').querySelector(`.card[data-id="${item.id}"]`);
  A.on('mark', ({ item, kind, on, undone }) => {
    hooks.onChange?.();
    paintCollect();
    const btn = cardOf(item)?.querySelector(`[data-mark="${kind}"]`);
    if (undone) return Cheer.nope(btn);                      // the 'fail' message says why
    Cheer.pop(btn, on);
    const where = on && H.lineFor(item);
    hooks.toast?.(where ? `${WORDS[kind][0]}. ${where}` : WORDS[kind][on ? 0 : 1]);
  });
  A.on('gain', Cheer.gain);
  A.on('fail', msg => hooks.toast?.(msg));

  // The running total over the list. It ticks up as you collect.
  function paintCollect() {
    const el = $('#collect'); if (!el) return;
    el.hidden = !A.available;
    const p = A.me && A.progress();
    if (!p) { el.innerHTML = `<span class="long">${A.user ? 'Your collection' : 'Start your collection'}</span><span class="short">Collect</span>`; return; }
    if (!el.querySelector('b')) el.innerHTML = '<b>0</b> <span class="of"></span><span class="long"> collected</span>';
    Cheer.count(el.querySelector('b'), p.have);
    el.querySelector('.of').textContent = `of ${p.total}`;
    el.setAttribute('aria-label', `${p.have} of ${p.total} bars collected`);
  }

  // ── what the map and cards ask ──
  S.has = (item, list) => (list === 'friends' ? !!match(friendIndex, item) : !!A.markOf(item)?.[list]);
  S.badges = (item, line) => {
    if (!S.available) return { score: '', tags: '' };
    const v = match(A.summary, item), cell = v && (v.ratings[line] || v.ratings.overall);
    const own = A.markOf(item);
    const friends = [...new Set(matchAll(friendIndex, item).map(x => x.friend.display_name))];
    const rated = S.ratings(item).map(r => `<span class="cat cat-${r.category}">${CAT[r.category]} ${+r.rating}</span>`);
    const tags = [
      ...KINDS.filter(([k]) => own?.[k]).map(([, , word]) => word[0].toUpperCase() + word.slice(1)),
      ...(friends.length ? [`${esc(friends.slice(0, 2).join(' and '))}${friends.length > 2 ? ` and ${friends.length - 2} more` : ''} on this`] : []),
    ];
    return {
      score: cell ? `<span class="score cat-${v.ratings[line] ? line : 'overall'}"><b>★ ${cell.avg}</b> (${cell.n})</span>` : '',
      tags: tags.length || rated.length ? `<div class="mine">${rated.join('')}${tags.map(t => `<span>${t}</span>`).join('')}</div>` : '',
    };
  };

  // ── what this person has rated ──
  const byPart = (a, b) => Object.keys(CAT).indexOf(a.category) - Object.keys(CAT).indexOf(b.category);
  S.CAT = CAT;
  S.ratings = item => A.reviewsOf(item).sort(byPart);
  // The pin of a rated bar: one number per part, each in its part's color with its icon.
  S.pinHtml = ratings => ratings.map(r => `<b class="cat cat-${r.category}">${+r.rating}</b>`).join('');
  // Every bar this person rated on any map, latest first: [{ n, p, slug, reviews }].
  S.reviewed = () => {
    const bars = [];
    for (const r of [...(A.me?.reviews || [])].sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at))) {
      let b = bars.find(x => A.near(r, x));
      if (!b) bars.push(b = { n: r.name, p: [r.lat, r.lng], slug: r.slug, reviews: [] });
      b.reviews.push(r);
    }
    bars.forEach(b => b.reviews.sort(byPart));
    return bars;
  };
  S.reviewedCard = (bar, i, away) => `<li class="card in" data-reviewed="${i}" tabindex="0"><h2>${esc(bar.n)}${away ? `<small>${away}</small>` : ''}</h2>${bar.reviews.map(r => `<div class="said cat-${r.category}">
    <span class="cat cat-${r.category}">${CAT[r.category]}</span>${stars(+r.rating)}<small>${ago(r.updated_at)}</small>${r.text ? `<p>${esc(r.text)}</p>` : ''}</div>`).join('')}</li>`;
  S.ratePart = (item, category) => rating.set(item.id, category);

  S.marksHtml = item => {
    if (!S.available) return '';
    const own = A.markOf(item);
    return `<div class="marks">${KINDS.map(([k, label]) => `<button data-mark="${k}" aria-pressed="${!!own?.[k]}">${label}</button>`).join('')}</div>`;
  };

  function draftFor(item, line) {
    const category = rating.get(item.id) || line, key = `${item.id}|${category}`;   // one draft per category, so switching never mixes two reviews
    if (!drafts.has(key)) {
      const old = A.reviewOf(item, category);
      drafts.set(key, { category, rating: old?.rating || 0, text: old?.text || '', old: !!old });
    }
    return drafts.get(key);
  }

  S.reviewsHtml = item => {
    if (!S.available) return '';
    const venue = match(A.summary, item);
    const got = venue && reviews.get(venue.venue_id);
    if (venue && (!got || stale.has(venue.venue_id))) loadReviews(venue.venue_id);
    const list = !venue ? '' : !got ? '<p class="soft">Loading reviews</p>' : got.reviews.map(r => `<article class="review cat-${r.category}">
        <header><span>${esc(r.author.display_name)} <small>@${esc(r.author.handle)}${r.friend ? ', friend' : ''}</small></span><small>${ago(r.updated_at)}</small></header>
        <span class="cat cat-${r.category}">${CAT[r.category]}</span> ${stars(+r.rating)}${r.text ? `<p>${esc(r.text)}</p>` : ''}
        ${r.mine ? `<button data-delete-review="${esc(r.id)}">Delete my review</button>` : ''}</article>`).join('');
    return `<div class="reviews"><h3>Reviews</h3>${list || '<p class="soft">No reviews yet. Yours would be the first.</p>'}</div>`;
  };

  // The rating box: say which part first, then the stars. The words only appear once there is a rating.
  S.rateHtml = (item, line) => {
    if (!S.available) return '';
    const d = draftFor(item, line), c = d.category, [title, about, hint, noun] = ASK[c];
    const part = k => {
      const had = A.reviewOf(item, k);
      return `<button data-part="${k}" class="cat-${k}" aria-pressed="${k === c}"><span class="cat cat-${k}">${CAT[k]}</span><small>${had ? `You gave it ${+had.rating}` : 'Not rated yet'}</small></button>`;
    };
    return `<section class="rate cat-${c}" aria-label="Your rating"><div class="parts" role="group" aria-label="What are you rating?">${[...new Set(['overall', line])].map(part).join('')}</div>
      <h3>${title}</h3><p class="soft">${about}</p>${picker(d.rating)}
      ${S.user && d.rating ? `<textarea data-draft="text" maxlength="500" rows="3" placeholder="${hint}" aria-label="Your review">${esc(d.text)}</textarea>
        <button class="btn wide" data-post>${d.old ? 'Update' : 'Post'} ${noun}</button>
        <p class="soft">Public, as ${esc(S.me?.profile.display_name || '')} @${esc(S.me?.profile.handle || '')}</p>` : ''}</section>`;
  };

  const loading = new Set();
  async function loadReviews(id) {
    if (loading.has(id)) return;
    loading.add(id);
    try { reviews.set(id, await call('GET', `/venues/${encodeURIComponent(id)}/reviews`)); }
    catch (err) { if (!reviews.has(id)) reviews.set(id, { reviews: [], friend_marks: [] }); report(err); }
    loading.delete(id); stale.delete(id);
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

  // Clicks inside a card. Returns true when this module dealt with it.
  S.cardClick = (e, item, line) => {
    const el = e.target.closest('[data-mark],[data-rate],[data-part],[data-post],[data-delete-review]');
    if (!el) return !!e.target.closest('.reviews,.rate');    // typing and picking must not fold the card
    if (el.dataset.mark) { const kind = el.dataset.mark; if (needUser(() => A.toggle(item, kind, true), 'Sign in to start your collection.')) A.toggle(item, kind); }
    else if (el.dataset.part) { rating.set(item.id, el.dataset.part); hooks.onChange?.(); }
    else if (el.dataset.rate) {
      const n = +el.dataset.rate, part = draftFor(item, line).category;
      const rate = () => {
        rating.set(item.id, part);                           // signing in clears the drafts
        draftFor(item, line).rating = n; hooks.onChange?.();
        const pick = cardOf(item)?.querySelector('.pick');
        Cheer.fill(pick?.querySelector('.stars'), n * 20);
        Cheer.pop(pick);
        cardOf(item)?.querySelector('[data-post]')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      };
      if (needUser(rate, 'Sign in to rate this bar.')) rate();
    }
    else if (el.hasAttribute('data-post')) post(item, line);
    else if (el.dataset.deleteReview) {
      A.deleteReview(el.dataset.deleteReview).then(() => { drafts.clear(); hooks.onChange?.(); hooks.toast?.('Review deleted'); }).catch(report);
    }
    return true;
  };
  S.cardInput = (e, item, line) => {
    const key = e.target.dataset.draft;
    if (key) draftFor(item, line)[key] = e.target.value;
  };

  async function post(item, line) {
    const d = draftFor(item, line);
    if (!d.rating) { Cheer.nope(cardOf(item)?.querySelector('.pick')); return hooks.toast?.('Pick a star rating first'); }
    if (d.busy) return;
    d.busy = true;
    try {
      const wasOld = d.old;
      await A.saveReview(item, d);
      drafts.delete(`${item.id}|${d.category}`);
      hooks.onChange?.();
      Cheer.pop(cardOf(item)?.querySelector('.pick'));
      const where = H.lineFor(item);
      hooks.toast?.(`${CAT[d.category]} ${wasOld ? 'rating updated' : 'rated'}${where ? `. ${where}` : ''}`);
    } catch (err) { Cheer.nope(cardOf(item)?.querySelector('[data-post]')); report(err); }
    d.busy = false;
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

  const links = '<p class="soft"><a href="index.html" data-site-choice>Full site</a> &nbsp; <a href="draw.html">Draw Philly</a> &nbsp; <a href="softball.html">Softball</a> &nbsp; <a href="bki.html">BKI</a></p>';

  function youTab() {
    if (!S.user || !S.me) {
      return `<p class="soft">Keep a list of favorite bars, rate them and see what your friends think.</p>
        ${S.available ? '<button class="btn primary wide" data-open-signin>Sign in or create an account</button>' : '<p class="soft">Accounts are not switched on yet.</p>'}
        ${links}`;
    }
    const { profile: p, contributions: c, badges } = S.me;
    return `<div class="stats">${[['Bars added', c.added], ['Fixes', c.edits], ['Reviews', c.reviews], ['Points', c.points]]
      .map(([label, n]) => `<div><b>${+n}</b><span>${label}</span></div>`).join('')}</div>
      <p class="soft">${c.pending ? `${+c.pending} of your changes are waiting for approval. ` : ''}An approved new bar is worth 10 points, an approved fix 4, and a reviewed bar 2 (up to 40 bars).</p>
      <button class="btn primary wide" data-add-bar>Add a bar</button>
      <p class="soft">To fix one, open it on the map and press Fix info.</p>${sentList()}
      <h3 class="section">Badges</h3>${badges.map(b => `<div class="badge${b.earned ? ' earned' : ''}"><b>${esc(b.label)}</b><em>${+b.have} of ${+b.need}</em><small>${esc(b.hint)}</small><i style="--w:${Math.round(100 * b.have / b.need)}%"></i></div>`).join('')}
      <h3 class="section">Profile</h3>
      <label class="field">Name others see<input data-profile="display_name" value="${esc(p.display_name)}" maxlength="40"></label>
      <label class="field">Handle<input data-profile="handle" value="${esc(p.handle)}" maxlength="20" autocapitalize="none" spellcheck="false"></label>
      <button class="btn small" data-save-profile style="margin-top:10px">Save name and handle</button>
      <label class="check"><input type="checkbox" data-setting="share_with_friends" ${p.share_with_friends ? 'checked' : ''}> Friends can see my lists and reviews in their feed</label>
      <label class="check"><input type="checkbox" data-setting="show_on_leaderboard" ${p.show_on_leaderboard ? 'checked' : ''}> Show my name and points on the leaderboard</label>
      <div class="row"><button class="btn small" data-signout>Sign out</button><button class="btn small" data-wipe>${armed ? 'Press again to delete' : 'Delete my lists and reviews'}</button></div>${links}`;
  }

  // What this person sent in and where it stands.
  function sentList() {
    if (!sent) { loadSent(); return ''; }
    const word = { pending: 'Waiting', processing: 'Waiting', approved: 'Approved', rejected: 'Not used' };
    return sent.length ? `<h3 class="section">Sent in</h3>${sent.slice(0, 5).map(s => `<div class="person"><span class="grow">${esc(s.name)}<small>${/new|suggested-bar/.test(s.kind) ? 'New bar' : 'Fix'}, ${ago(s.submittedAt)}</small></span><b>${word[s.status] || 'Waiting'}</b></div>`).join('')}` : '';
  }
  async function loadSent() {
    sent = [];
    try {
      const res = await window.authedFetch(`${hooks.api}/api/my-submissions`);
      if (res.ok) sent = (await res.json()).submissions;
      if (sent.length && tab === 'you' && $('#panel').open) paintPanel();
    } catch { /* the rest of the panel still works */ }
  }

  function collectionTab() {
    if (!A.available) return '<p class="soft">Accounts are not switched on yet.</p>';
    if (!A.user) return '<p class="soft">Star, save, wishlist or review bars to collect them, and work up from Novice to Expert in each neighborhood.</p><button class="btn primary wide" data-open-signin>Sign in to start</button>';
    A.loadBars().catch(report);
    return H.html({ openHood, all: allHoods });
  }

  function friendsTab() {
    if (!S.user || !S.me) return '<p class="soft">Sign in to add friends.</p><button class="btn primary wide" data-open-signin>Sign in</button>';
    const { profile: p, requests, friends } = S.me;
    const person = (f, buttons) => `<div class="person"><span class="grow">${esc(f.display_name)}<small>@${esc(f.handle)}</small></span>${buttons}</div>`;
    const feed = [...A.activity.marks.map(m => ({ ...m, what: KINDS.filter(([k]) => m[k]).map(k => k[2]).join(', ') })),
      ...A.activity.reviews.map(r => ({ ...r, what: `gave ${some(+r.rating, 'star')} to` }))]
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
    $('#panel-title').textContent = tab === 'you' ? S.me?.profile.display_name || 'You' : tab === 'friends' ? 'Friends' : tab === 'collection' ? 'Your collection' : 'Leaderboard';
    $('#panel-tabs').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
    $('#panel-body').innerHTML = tab === 'you' ? youTab() : tab === 'friends' ? friendsTab() : tab === 'collection' ? collectionTab() : boardTab();
  }

  S.openPanel = (which, hood = '') => { tab = which; openHood = hood; armed = false; board = null; sent = null; paintPanel(); openDialog($('#panel')); if (hood) $('#panel-body details[open]')?.scrollIntoView({ block: 'nearest' }); };
  S.refreshSent = () => { sent = null; if ($('#panel').open) paintPanel(); };

  const act = async (fn, done) => {
    try { await fn(); board = null; await A.refresh(); paintPanel(); if (done) hooks.toast?.(done); } catch (err) { report(err); }
  };

  S.init = async options => {
    hooks = options;
    $('#account').addEventListener('click', () => S.openPanel('you'));
    $('#collect').addEventListener('click', () => S.openPanel('collection'));
    document.querySelectorAll('dialog').forEach(d => d.addEventListener('click', e => {
      if (e.target === d || e.target.closest('[data-close]')) d.close();
    }));
    $('#authModal').addEventListener('close', () => $('#authModal').classList.remove('show'));
    $('#panel-tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { tab = b.dataset.tab; paintPanel(); } });
    $('#panel-body').addEventListener('change', e => {
      const key = e.target.dataset.setting;
      if (key) act(() => call('PUT', '/me', { [key]: e.target.checked }), 'Saved');
    });
    $('#panel-body').addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      const d = b.dataset;
      if (d.bar) { const [slug, lat, lng] = d.bar.split('|'); $('#panel').close(); hooks.showVenue({ slug, lat: +lat, lng: +lng }); }
      else if (b.hasAttribute('data-all-hoods')) { allHoods = true; paintPanel(); }
      else if (b.hasAttribute('data-set-home')) H.askHome();
      else if (b.hasAttribute('data-add-bar')) { $('#panel').close(); hooks.addBar(); }
      else if (b.hasAttribute('data-open-signin')) { $('#panel').close(); needUser(); }
      else if (b.hasAttribute('data-signout')) { window.signOutUser?.(); $('#panel').close(); }
      else if (b.hasAttribute('data-save-profile')) {
        const body = Object.fromEntries([...$('#panel-body').querySelectorAll('[data-profile]')].map(i => [i.dataset.profile, i.value.trim()]));
        act(() => call('PUT', '/me', body), 'Saved');
      } else if (b.hasAttribute('data-wipe')) {
        if (!armed) { armed = true; return paintPanel(); }
        armed = false;
        act(async () => {
          await call('DELETE', '/me');
          A.user = null; A.me = null; drafts.clear();        // asking for /me again would create a new profile
          await window.signOutUser?.();
          await A.refreshSummary(); $('#panel').close();
        }, 'Deleted');
      } else if (b.hasAttribute('data-add-friend')) {
        const to = $('#friend-to').value.trim();
        if (to) act(() => call('POST', '/friends', { to }), 'Done');
      } else if (d.accept) act(() => call('POST', `/friends/${encodeURIComponent(d.accept)}/accept`), 'You are friends now');
      else if (d.remove) act(() => call('DELETE', `/friends/${encodeURIComponent(d.remove)}`));
      else if (d.show !== undefined) { $('#panel').close(); hooks.showVenue(S.feed[+d.show]); }
    });

    A.on('user', ({ user, changed }) => {
      if (changed) { drafts.clear(); rating.clear(); sent = null; openHood = ''; allHoods = false; }
      if (!user) pending = null;
      paintButton(); paintCollect();
      if (user && $('#authModal').open) $('#authModal').close();
    });
    A.on('ready', user => {
      const then = user && pending; pending = null;
      then?.();
      // Ask where home is once, after whatever they signed in to do has had its moment.
      if (user && A.me?.profile.home_hood === null) setTimeout(() => { if (!document.querySelector('dialog[open]') && A.me?.profile.home_hood === null) H.askHome(); }, then ? 2600 : 900);
    });

    paintButton();
    await A.start(options);
  };
  S.slugify = A.slugify;
  S.near = A.near;

  window.MappySocial = S;
})();
