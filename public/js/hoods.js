// Collecting by neighborhood (2026-12-24): the list with levels, the "where is home?" question, and the
// shaded outlines on a Leaflet map. Shared by the app and the current site.
// Needs collection.js, mappy-account.js, app/data.js (the outlines) and mh-escape.js.
(function () {
  const A = window.MappyAccount, C = window.MappyCollection, esc = window.mhEsc;
  const H = {};
  const bars = n => `${n} ${n === 1 ? 'bar' : 'bars'}`;

  // "3 more for Classic", in words, for one neighborhood.
  H.nextStep = h => {
    if (h.complete) return 'Every bar collected';
    if (h.next && h.have) return `${h.next.need - h.have} more for ${h.next.label}`;
    return h.level ? `${h.n - h.have} more for every bar` : `${h.have} of ${h.n}`;
  };
  // The line shown after a mark: "Old City: 4 of 15, 4 more for Classic".
  H.lineFor = item => {
    const h = A.hoodOf(item);
    if (!h) return '';
    return h.name === C.OUTSIDE ? `${h.have} collected outside Philly` : `${h.name}: ${h.have} of ${h.n}${h.next && h.have ? `, ${H.nextStep(h)}` : ''}`;
  };

  function row(h, home, open) {
    const ticks = C.levelsFor(h.n).slice(1).map(l => `<u style="left:${100 * l.need / h.n}%"></u>`).join('');
    const word = h.name === C.OUTSIDE ? '' : h.complete ? 'Complete' : h.level?.label || '';
    return `<details class="mk-hood${h.name === home ? ' home' : ''}" data-hood="${esc(h.name)}"${open ? ' open' : ''}>
      <summary><span class="mk-top"><span>${esc(h.name)}${h.name === home ? ' (home)' : ''}</span><em>${word}</em></span>
        <span class="mk-bar"><i style="--w:${100 * h.have / h.n}%"></i>${h.name === C.OUTSIDE ? '' : ticks}</span>
        <small>${h.have} of ${h.n}${h.name === C.OUTSIDE || (!h.have && !h.complete) ? '' : `. ${H.nextStep(h)}`}</small></summary>
      <ul>${A.barsIn(h.name).map(b => `<li><button data-bar="${esc(b.slug)}|${+b.lat}|${+b.lng}" class="${b.got ? 'got' : ''}">${b.got ? '✓ ' : ''}${esc(b.name)}</button></li>`).join('')}</ul></details>`;
  }

  // `openHood` is unfolded; the first 6 neighborhoods somebody has started show, the rest are behind a button.
  H.html = ({ openHood = '', all = false } = {}) => {
    const p = A.progress();
    if (!p) return '<p class="mk-soft">Loading your collection</p>';
    const home = A.me?.profile.home_hood || '', rows = C.order(p.hoods, home);
    const started = rows.filter(h => h.have || h.name === home || h.name === openHood);
    const shown = all ? rows : started.length ? started : rows.slice(0, 5);
    return `<div class="mk-total"><b>${p.have}</b> of ${p.total} bars collected</div>
      <p class="mk-soft">Star, save, wishlist or review a bar to collect it. Only you can see this.</p>
      ${home && !rows.some(h => h.name === home) ? `<p class="mk-soft">No bars on the map in ${esc(home)} yet. Know one? Add it.</p>` : ''}
      ${shown.map(h => row(h, home, h.name === openHood)).join('')}
      <div class="mk-row">${shown.length < rows.length ? `<button class="mk-btn" data-all-hoods>All ${rows.length} areas</button>` : ''}
        ${A.me ? `<button class="mk-btn" data-set-home>${home ? 'Change home' : 'Pick your home neighborhood'}</button>` : ''}</div>`;
  };

  // ── "where is home?" Asked once after signing in; Skip is remembered too. ──
  H.askHome = async () => {
    const find = await window.MappyData.hoodFinder();
    if (!find.names.length || !A.me || document.getElementById('mk-home')) return;
    const d = document.createElement('dialog');
    d.id = 'mk-home'; d.className = 'mk'; d.setAttribute('aria-labelledby', 'mk-home-title');
    const now = A.me.profile.home_hood || '';
    d.innerHTML = `<div class="mk-head"><h2 id="mk-home-title">What is your home neighborhood?</h2></div>
      <p class="mk-soft">We put it first in your collection, and you can work up from Novice to Expert. Nobody else sees it.</p>
      <label class="mk-label">Neighborhood<select><option value="">Pick one</option>${find.names.map(n => `<option${n === now ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
      <button class="mk-btn wide" data-locate>Use my location</button>
      <div class="mk-error" role="alert"></div>
      <div class="mk-row"><button class="mk-btn" data-skip>${now ? 'No home' : 'Skip'}</button><button class="mk-btn go" data-save>Save</button></div>`;
    document.body.append(d);
    const select = d.querySelector('select'), say = t => { d.querySelector('.mk-error').textContent = t; };
    const save = async name => {
      try { await A.setHome(name); } catch (err) { return say(err.message); }
      d.close();
      if (name) window.Cheer.toast(`${name} is home`);
    };
    d.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.hasAttribute('data-skip')) save('');
      else if (b.hasAttribute('data-save')) (select.value ? save(select.value) : say('Pick a neighborhood, or press Skip.'));
      else if (b.hasAttribute('data-locate')) {              // worked out here; the location is never sent anywhere
        if (!navigator.geolocation) return say('Location is not available here.');
        say('Finding you');
        navigator.geolocation.getCurrentPosition(p => {
          const name = find([p.coords.latitude, p.coords.longitude]);
          if (name) select.value = name;
          say(name ? `Looks like ${name}. Press Save if that is right.` : 'That is outside the city outlines. Pick one, or press Skip.');
        }, () => say('Could not get your location. Pick from the list.'));
      }
    });
    d.addEventListener('close', () => d.remove());
    d.showModal();
  };

  // ── the outlines ──
  // Returns { toggle(on), paint(), focus(name) }. onPick(name) runs when an outline is tapped.
  H.layer = (map, onPick) => {
    let group = null, on = false;
    const shapes = new Map();
    async function build() {
      const find = await window.MappyData.hoodFinder();
      if (group) return;
      group = L.layerGroup();
      for (const [name, ring] of find.areas) {
        const shape = L.polygon(ring.map(([lng, lat]) => [lat, lng]), { className: 'mk-shape', weight: 1.5 });
        shape.bindTooltip('', { sticky: true, className: 'mk-tip' }).on('click', () => onPick(name));
        (shapes.get(name) || shapes.set(name, []).get(name)).push(shape);
        group.addLayer(shape);
      }
    }
    function paint() {
      if (!on || !group) return;
      const p = A.progress(), rows = new Map((p?.hoods || []).map(h => [h.name, h])), home = A.me?.profile.home_hood;
      for (const [name, list] of shapes) {
        const h = rows.get(name);
        const level = !h ? 'empty' : h.complete ? 'expert' : h.level?.key || (h.have ? 'novice' : 'none');
        const words = `<b>${esc(name)}</b>${name === home ? ' (home)' : ''}<br>${h ? `${h.have} of ${bars(h.n)}${h.level ? `, ${h.level.label}` : ''}` : 'No bars on the map yet'}`;
        for (const s of list) {
          s.setTooltipContent(words);
          const el = s.getElement();
          if (el) { el.dataset.level = level; el.classList.toggle('home', name === home); }
        }
      }
    }
    return {
      paint,
      async toggle(want = !on) {
        on = want;
        if (on) { await Promise.all([build(), A.loadBars().catch(() => {})]); if (on) { group.addTo(map); paint(); } } else group?.remove();
        return on;
      },
      focus(name) {
        const list = shapes.get(name);
        if (list) map.fitBounds(L.featureGroup(list).getBounds(), { maxZoom: 15, padding: [30, 30] });
      },
    };
  };

  window.MappyHoods = H;
})();
