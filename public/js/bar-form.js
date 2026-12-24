// Add a bar, or fix one (2026-12-24). One dialog for the app and the current site; everything it sends
// waits for approval on the admin page. Needs mh-escape.js, cheer.js and app/data.js.
//
//   MappyBarForm.add({ api, map: 'qz', name? , onSent })
//   MappyBarForm.edit({ api, map: 'qz', item: { n, p, a }, rows: [raw feed rows], now: { hours, address, website, ... }, onSent })
//
// `rows` are the feed's own records (one per quizzo night), so an edit names the exact record. Happy hour and
// sports bars have no editable record; those go to the admin as suggestions, with `now` as the old values.
(function () {
  const esc = window.mhEsc;
  const MAPS = { hh: 'Happy hour', qz: 'Quizzo', pl: 'Pool table', sp: 'Sports bar' };
  const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const PAY = ['Per Game', 'Per Hour', 'Free'];
  const text = v => String(v ?? '').trim();

  // "7:00 PM" <-> "19:00", which is what a time box holds.
  const toBox = v => { const m = /^(\d{1,2}):?(\d\d)?\s*([ap])m?$/i.exec(text(v)); return m ? `${String(+m[1] % 12 + (/p/i.test(m[3]) ? 12 : 0)).padStart(2, '0')}:${m[2] || '00'}` : /^\d\d:\d\d$/.test(text(v)) ? text(v) : ''; };

  const input = (name, label, value = '', more = '') => `<label class="mk-label">${label}<input name="${name}" value="${esc(text(value))}" maxlength="200" ${more}></label>`;
  const area = (name, label, value = '', hint = '') => `<label class="mk-label">${label}<textarea name="${name}" maxlength="500" placeholder="${esc(hint)}">${esc(text(value))}</textarea></label>`;
  const pick = (name, label, options, value) => {
    const now = options.find(o => o.toLowerCase() === text(value).toLowerCase()) || '';
    const odd = text(value) && !now ? `<option selected>${esc(text(value))}</option>` : '';   // keep a value we do not list
    return `<label class="mk-label">${label}<select name="${name}"><option value="">Pick one</option>${odd}${options.map(o => `<option${o === now ? ' selected' : ''}>${o}</option>`).join('')}</select></label>`;
  };
  const num = 'type="number" min="0" step="any" inputmode="decimal"';

  // The questions for each map. `v` holds current values when fixing a bar.
  const FIELDS = {
    qz: v => `<div class="mk-two">${pick('WEEKDAY', 'Day', DAYS, v.WEEKDAY)}${input('TIME', 'Starts at', toBox(v.TIME), 'type="time"')}</div>
      ${input('HOST', 'Host', v.HOST, 'placeholder="Who runs it, if you know"')}
      <details class="mk-fold"${v.PRIZE_1_TYPE || v.PRIZE_1_AMOUNT || v.PRIZE_2_TYPE || v.PRIZE_2_AMOUNT ? ' open' : ''}><summary>Prizes, if you know them</summary><div class="mk-two">${input('PRIZE_1_TYPE', '1st prize', v.PRIZE_1_TYPE, 'placeholder="Gift card, cash"')}${input('PRIZE_1_AMOUNT', 'Worth ($)', v.PRIZE_1_AMOUNT, num)}
      ${input('PRIZE_2_TYPE', '2nd prize', v.PRIZE_2_TYPE)}${input('PRIZE_2_AMOUNT', 'Worth ($)', v.PRIZE_2_AMOUNT, num)}</div></details>`,
    pl: v => `<div class="mk-two">${input('Number_of_Tables', 'Tables', v.Number_of_Tables, 'type="number" min="0" max="200" inputmode="numeric"')}${pick('Payment_Model', 'You pay', PAY, /hour/i.test(v.Payment_Model) ? 'Per Hour' : v.Payment_Model)}
      ${input('Cost_Per_Game', 'Per game ($)', v.Cost_Per_Game, num)}${input('Cost_Per_Hour', 'Per hour ($)', v.Cost_Per_Hour, num)}</div>`,
    hh: v => area('hours', 'Happy hour days and times', v.hours, 'Mon to Fri, 4 to 6 PM') + area('deals', 'Deals', v.deals, '$5 drafts, half off apps') + input('website', 'Menu or website', v.website, 'type="url" placeholder="https://"'),
    sp: v => input('teams', 'Teams they show', v.teams, 'placeholder="Eagles, Arsenal"') + area('hours', 'Hours', v.hours) + input('website', 'Website', v.website, 'type="url" placeholder="https://"'),
  };

  function openDialog() {
    document.getElementById('mk-form')?.remove();
    const d = document.createElement('dialog');
    d.id = 'mk-form'; d.className = 'mk'; d.setAttribute('aria-labelledby', 'mk-form-title');
    document.body.append(d);
    d.addEventListener('click', e => { if (e.target.closest('[data-shut]')) d.close(); });
    d.addEventListener('close', () => d.remove());
    d.showModal();
    return d;
  }
  const head = title => `<div class="mk-head"><h2 id="mk-form-title">${title}</h2><button type="button" class="mk-x" data-shut>Close</button></div>`;
  const values = form => Object.fromEntries([...new FormData(form)].map(([k, v]) => [k, text(v)]));

  async function send(api, path, body) {
    const res = await window.authedFetch(api + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(res.status === 401 ? 'Sign in again, then press Send.' : data.error || 'That did not send. Try again.');
  }

  // Send, then swap the form for the thank-you. What they typed stays put if it fails.
  function onSubmit(d, form, work, done) {
    form.addEventListener('input', () => { form.querySelector('.mk-error').textContent = ''; });
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const btn = form.querySelector('[type=submit]'), err = form.querySelector('.mk-error');
      if (btn.disabled) return;
      const half = [...form.elements].find(el => el.validity?.badInput);   // a half-typed time or number reads as empty
      if (half) { err.textContent = `Finish or clear the "${text(half.closest('label').firstChild.textContent)}" box.`; return half.focus(); }
      err.textContent = ''; btn.disabled = true; btn.textContent = 'Sending';
      try { await work(values(form)); } catch (problem) {
        btn.disabled = false; btn.textContent = 'Send';
        err.textContent = problem.message;
        return window.Cheer.nope(btn);
      }
      thanks(d, done);
    });
  }
  function thanks(d, { name, isNew, points, again, onSent }) {
    d.innerHTML = `<div class="mk-done" role="status"><svg class="mk-tick" viewBox="0 0 76 76" aria-hidden="true"><circle cx="38" cy="38" r="36"/><path d="M23 39l11 11 20-23"/></svg>
      <h2 id="mk-form-title">${isNew ? 'You put a bar forward' : 'Thanks for the fix'}</h2>
      <p class="mk-soft">${isNew ? esc(name) : `Your fix for ${esc(name)}`} is waiting for a quick check. You get ${points} points when it is approved.</p>
      <ol class="mk-steps"><li class="on">Sent</li><li>We check it</li><li>On the map</li></ol>
      <div class="mk-row">${again ? '<button type="button" class="mk-btn" data-again>Add another</button>' : ''}<button type="button" class="mk-btn go" data-shut>Done</button></div></div>`;
    d.querySelector('[data-again]')?.addEventListener('click', () => { d.close(); again(); });
    d.querySelector('[data-shut]').focus();
    setTimeout(() => window.Cheer.pop(d.querySelector('.mk-tick')), 260);
    onSent?.();
  }

  // ── add ──
  function add({ api, map = 'hh', name = '', onSent }) {
    const d = openDialog();
    let found = null, timer, turn = 0;                       // found: the bar picked from the search
    d.innerHTML = `${head('Add a bar')}
      <form novalidate><div class="mk-pick" role="group" aria-label="What is it for?">${Object.entries(MAPS).map(([k, label]) => `<button type="button" data-map="${k}" aria-pressed="${k === map}">${label}</button>`).join('')}</div>
      ${input('name', 'Bar name', name, 'autocomplete="off" placeholder="Start typing"')}<ul class="mk-hits"></ul>
      ${input('address', 'Address', '', 'autocomplete="off" placeholder="1310 Drury St, Philadelphia"')}
      <div data-fields>${FIELDS[map]({})}</div>${area('notes', 'Anything else? (optional)')}
      <div class="mk-error" role="alert"></div><button type="submit" class="mk-btn go wide">Send</button></form>`;
    const form = d.querySelector('form'), hits = d.querySelector('.mk-hits');

    d.querySelector('.mk-pick').addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      map = b.dataset.map;
      d.querySelectorAll('.mk-pick button').forEach(x => x.setAttribute('aria-pressed', x === b));
      d.querySelector('[data-fields]').innerHTML = FIELDS[map]({});
    });
    form.elements.name.addEventListener('input', e => {
      found = null; hits.innerHTML = '';
      clearTimeout(timer);
      const q = text(e.target.value), mine = ++turn;
      if (q.length < 3) return;
      timer = setTimeout(async () => {                       // a failed search only means typing the address
        const rows = await fetch(`${api}/api/search-bars?q=${encodeURIComponent(q)}`).then(r => (r.ok ? r.json() : []), () => []);
        if (mine !== turn) return;
        hits.innerHTML = rows.slice(0, 5).map((r, i) => `<li><button type="button" data-hit="${i}">${esc(r.Name)}<small>${esc(r.Address)}</small></button></li>`).join('');
        hits.onclick = ev => {
          const b = ev.target.closest('[data-hit]'); if (!b) return;
          const r = rows[+b.dataset.hit];
          turn++; hits.innerHTML = '';
          form.elements.name.value = text(r.Name); form.elements.address.value = text(r.Address);
          found = { address: text(r.Address), lat: parseFloat(r.Latitude), lng: parseFloat(r.Longitude), alias: text(r['Yelp Alias']), hood: text(r.Neighborhood) };
          form.querySelector('[data-fields] input, [data-fields] select, [data-fields] textarea').focus();
        };
      }, 250);
    });
    form.elements.address.addEventListener('input', () => { if (found && found.address !== text(form.elements.address.value)) found = null; });

    // Where it is: from the picked bar, or looked up from the address. No pin is fine; the admin page says so.
    async function place({ street, city, state, zip }) {
      if (found && Number.isFinite(found.lat) && Number.isFinite(found.lng)) return found;
      // Looked up without the unit, which the address lookup does not know.
      const door = (street.split(/,\s*/).find(part => /^\d/.test(part)) || street).replace(/\s+(?:unit|suite|ste|apt|floor|fl|#)\.?\s*[\w-]+$/i, '');
      const near = `${door}, ${city}, ${state} ${zip}`.trim();
      const at = await fetch(`${api}/api/geocode?address=${encodeURIComponent(near)}`).then(r => (r.ok ? r.json() : {}), () => ({}));
      return { lat: at.lat ?? undefined, lng: at.lng ?? undefined, hood: '', alias: '' };
    }
    const done = { name: '', isNew: true, points: 10, onSent };
    onSubmit(d, form, async v => {
      if (!v.name) throw new Error('What is the bar called?');
      if (!v.address) throw new Error('Add the address so we can place it on the map.');
      if (map === 'qz' && (!v.WEEKDAY || !v.TIME)) throw new Error('Which day, and what time does it start?');
      const where = window.MappyData.addressParts(v.address), { street, city, state, zip } = where, at = await place(where);
      if (map === 'qz') {
        await send(api, '/submit-bar', { businessName: v.name, fullAddress: v.address, streetAddress: street, city, state, zip, neighborhood: at.hood, lat: at.lat, lng: at.lng,
          weekday: v.WEEKDAY, time: v.TIME, host: v.HOST, firstPrize: v.PRIZE_1_TYPE, firstPrizeAmount: v.PRIZE_1_AMOUNT, secondPrize: v.PRIZE_2_TYPE, secondPrizeAmount: v.PRIZE_2_AMOUNT, notes: v.notes });
      } else if (map === 'pl') {
        await send(api, '/submit-pool-bar', { name: v.name, yelpAlias: at.alias, streetAddress: street, city, state, zip, neighborhood: at.hood, Latitude: at.lat, Longitude: at.lng,
          numTables: v.Number_of_Tables, paymentModel: v.Payment_Model, costPerGame: v.Cost_Per_Game, costPerHour: v.Cost_Per_Hour, notes: v.notes });
      } else {
        const { name: _, notes, ...rest } = v;
        await send(api, '/submit-suggestion', { map, kind: 'new', name: v.name, lat: at.lat, lng: at.lng, changes: { ...rest, neighborhood: at.hood }, notes });
      }
      done.name = v.name;
    }, done);
    done.again = () => add({ api, map, onSent });
    if (matchMedia('(hover: hover)').matches || name) form.elements.name.focus();
  }

  // ── fix ──
  function edit({ api, map, item, rows = [], now = {}, onSent }) {
    const d = openDialog();
    let row = rows[0] || {};
    function draw() {
      const basics = map === 'qz' ? input('BUSINESS', 'Bar name', row.BUSINESS ?? item.n) + FIELDS.qz(row) + input('ADDRESS_STREET', 'Street address', row.ADDRESS_STREET)
        : map === 'pl' ? input('Name', 'Bar name', row.Name ?? item.n) + FIELDS.pl(row) + input('Address', 'Address', row.Address)
          : input('name', 'Bar name', item.n) + FIELDS[map](now) + input('address', 'Address', now.address);
      const nights = rows.length > 1 && map === 'qz' ? `<label class="mk-label">Which night?<select data-night>${rows.map((r, i) => `<option value="${i}"${r === row ? ' selected' : ''}>${esc(text(r.WEEKDAY).toLowerCase().replace(/^./, c => c.toUpperCase()))} at ${esc(r.TIME)}</option>`).join('')}</select></label>` : '';
      d.innerHTML = `${head(`Fix ${esc(item.n)}`)}<p class="mk-soft">Change what is wrong and leave the rest.</p>
        <form novalidate>${nights}${basics}${area('notes', 'Closed, or something else wrong?', '', 'Tell us here')}
        <div class="mk-error" role="alert"></div><button type="submit" class="mk-btn go wide">Send</button></form>`;
      const form = d.querySelector('form'), start = values(form);
      form.addEventListener('input', e => { if (e.target.name) e.target.classList.toggle('mk-changed', text(e.target.value) !== start[e.target.name]); });
      form.querySelector('[data-night]')?.addEventListener('change', e => { row = rows[+e.target.value]; draw(); });
      onSubmit(d, form, async v => {
        const { notes, ...rest } = v;
        const changes = Object.fromEntries(Object.entries(rest).filter(([k, x]) => x !== start[k]));
        const blank = Object.keys(changes).filter(k => !changes[k]);
        blank.forEach(k => delete changes[k]);               // an emptied box cannot be sent as a change, so say it in words
        const labels = blank.map(k => text(form.elements[k].closest('label').firstChild.textContent));
        const note = [notes, labels.length ? `Should be blank: ${labels.join(', ')}` : ''].filter(Boolean).join('. ');
        if (!Object.keys(changes).length && !note) throw new Error('Nothing has changed yet. Edit a box or leave a note.');
        if (map === 'qz' || map === 'pl') {
          const key = map === 'qz' ? 'originalBusiness' : 'originalName', name = (map === 'qz' ? row.BUSINESS : row.Name) ?? item.n;
          await send(api, map === 'qz' ? '/submit-edit' : '/submit-pool-bar-edit', { [key]: name, originalId: row._id, changes, notes: note });
        } else {
          const was = Object.fromEntries(Object.keys(changes).map(k => [k, start[k]]));
          await send(api, '/submit-suggestion', { map, kind: 'edit', name: item.n, lat: item.p?.[0], lng: item.p?.[1], changes, was, notes: note });
        }
      }, { name: item.n, isNew: false, points: 4, onSent });
    }
    draw();
  }

  window.MappyBarForm = { add, edit };
})();
