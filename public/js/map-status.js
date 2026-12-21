/* ============================================================
   MAPPY HOUR — MAP STATUS (loading / error / empty / result count)

   Why this exists (site review 2026-12-17, finding #19): when the API was cold or down every
   map showed a blank tile layer with no message, and a filter that matched nothing looked the
   same. Visitors read that as "this site has no bars". This gives every map the four
   standard dashboard states plus a live "Showing 37 of 152 bars" line:

     loading  : spinner card (adds a "server may be waking up" note after 8 s)
     error    : "Couldn't load" card with Try again
     empty    : "No bars match these filters" card with Clear filters
     counts   : desktop list header, the mobile List button, and a screen-reader live region

   It builds its own elements and never touches map logic. A plain browser script (not a
   module); load it before the map scripts.

   Usage (see new-quizzo-map.js):
     var status = MappyStatus.create({
       noun: 'bars', mapColumnId: 'map-column', listHeadingSelector: '#bar-table-container h3',
       listBtnId: 'quizzo-list-btn', filterBarSelector: '#filters',
       resetButtonIds: ['quizzo-mobile-filter-reset', 'reset-filters-button'] });
     status.loading();  ...  status.update({ shown: 37, total: 152 });  ...  status.error();
   ============================================================ */
(function () {
  'use strict';

  var SLOW_MS = 8000;

  function make(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;   // textContent: nothing from the DB is ever parsed as HTML
    return e;
  }

  // fetch() resolves on a 500; this turns it into a rejection so the caller's .catch runs.
  function checkedJson(response) {
    if (!response.ok) throw new Error('HTTP ' + response.status);
    return response.json();
  }

  // Human summary of the filters the user can see switched on, read from the filter bar
  // itself ("Mon · 7 - 8 PM · Fishtown") so it can never disagree with what is on screen.
  function activeSummary(filterBarSelector) {
    var bar = document.querySelector(filterBarSelector);
    if (!bar) return '';
    var parts = [];
    bar.querySelectorAll('.filter-active').forEach(function (btn) {
      var lab = btn.querySelector('.filter-label');
      var t = ((lab ? lab.textContent : btn.textContent) || '').replace(/\s+/g, ' ').trim();
      if (t && !/^reset/i.test(t)) parts.push(t);
    });
    return parts.join(' · ');
  }

  function create(cfg) {
    var noun = cfg.noun || 'bars';
    var col = document.getElementById(cfg.mapColumnId);

    // "Clear filters": click the page's own Reset buttons so this never duplicates filter
    // logic. List the phone-sheet reset FIRST (it clears the sheet's own selections, which
    // would otherwise come back on the next Apply), then the desktop reset (which applies).
    var onClear = cfg.onClear || (cfg.resetButtonIds && function () {
      cfg.resetButtonIds.forEach(function (id) { var b = document.getElementById(id); if (b) b.click(); });
    });

    // ── Centered card: loading / error / empty. Only the card takes clicks, so the map
    //    underneath stays draggable around it. ──
    var overlay = make('div', 'mappy-status-overlay');
    overlay.hidden = true;
    var card = make('div', 'mappy-status-card');
    overlay.appendChild(card);
    // ── Slim hint banner (non-blocking), used when the map itself is the call to action. ──
    var hint = make('div', 'mappy-status-hint');
    hint.hidden = true;
    hint.setAttribute('role', 'status');
    if (col) { col.appendChild(overlay); col.appendChild(hint); }

    // ── Count line in the desktop list header. ──
    var countEl = make('div', 'mappy-count');
    countEl.setAttribute('role', 'status');
    countEl.setAttribute('aria-live', 'polite');
    var heading = cfg.listHeadingSelector && document.querySelector(cfg.listHeadingSelector);
    if (heading && heading.parentNode) heading.parentNode.insertBefore(countEl, heading.nextSibling);

    // ── Count on the mobile List button ("List · 37"). ──
    var listCount = null;
    var listBtn = cfg.listBtnId && document.getElementById(cfg.listBtnId);
    if (listBtn) { listCount = make('span', 'mappy-list-count'); listBtn.appendChild(listCount); }

    var slowTimer = null;
    function clearSlow() { if (slowTimer) { clearTimeout(slowTimer); slowTimer = null; } }

    function showCard(kind, title, body, buttonLabel, onButton) {
      card.className = 'mappy-status-card mappy-status-' + kind;
      card.setAttribute('role', kind === 'error' ? 'alert' : 'status');
      card.innerHTML = '';
      if (kind === 'loading') card.appendChild(make('div', 'mappy-spinner'));
      card.appendChild(make('div', 'mappy-status-title', title));
      var bodyEl = null;
      if (body) { bodyEl = make('div', 'mappy-status-body', body); card.appendChild(bodyEl); }
      if (buttonLabel) {
        var b = make('button', 'mappy-status-btn', buttonLabel);
        b.type = 'button';
        b.addEventListener('click', onButton);
        card.appendChild(b);
      }
      overlay.hidden = false;
      return bodyEl;
    }
    function hideCard() { overlay.hidden = true; }

    return {
      loading: function () {
        clearSlow();
        hint.hidden = true;
        countEl.textContent = '';
        var bodyEl = showCard('loading', 'Loading ' + noun + '…', '');
        slowTimer = setTimeout(function () {
          // Railway cold starts can take a while; say so instead of looking frozen.
          if (!overlay.hidden && card.classList.contains('mappy-status-loading')) {
            var b = bodyEl || make('div', 'mappy-status-body');
            b.textContent = 'Still working. The server may be waking up.';
            if (!b.parentNode) card.appendChild(b);
          }
        }, SLOW_MS);
      },

      error: function (message) {
        clearSlow();
        hint.hidden = true;
        countEl.textContent = '';
        if (listCount) listCount.textContent = '';
        showCard('error', 'Couldn\u2019t load ' + noun,
          message || 'Check your connection and try again.',
          'Try again', cfg.onRetry || function () { window.location.reload(); });
      },

      // info: { shown, total, summary?, line?, hint? }
      //   line: replaces the default "Showing X of Y" wording.
      //   hint: shown instead of the empty card when the map itself is the call to action.
      update: function (info) {
        clearSlow();
        var shown = info.shown, total = info.total;
        var summary = info.summary != null ? info.summary : (cfg.filterBarSelector ? activeSummary(cfg.filterBarSelector) : '');

        var line = total ? ('Showing ' + shown + ' of ' + total + ' ' + noun + (summary ? ' \u00b7 ' + summary : '')) : '';
        if (info.line != null) line = info.line;      // caller-written wording (e.g. "152 citywide")
        countEl.textContent = line;
        // No "List · 0" while the map is only waiting for the user to pick something.
        if (listCount) listCount.textContent = (total && !info.hint) ? ' \u00b7 ' + shown : '';

        if (!total) {
          hint.hidden = true;
          showCard('empty', 'No ' + noun + ' to show yet', 'Check back soon.');
        } else if (info.hint) {
          hideCard();
          hint.textContent = info.hint;
          hint.hidden = false;
        } else if (shown === 0) {
          hint.hidden = true;
          showCard('empty', 'No ' + noun + ' match these filters', summary ? summary : '',
            onClear ? 'Clear filters' : '', onClear);
        } else {
          hint.hidden = true;
          hideCard();
        }
      },
    };
  }

  window.MappyStatus = { create: create, json: checkedJson, activeSummary: activeSummary };
})();
