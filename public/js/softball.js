// API_BASE is defined inline in softball.html

// Opponent names and game labels are typed in by an admin and land in innerHTML below, so
// escape them there. (Plain textContent assignments don't need it.) mh-escape.js is not
// loaded on this page, so this is a local copy.
const sbEsc = s => s == null ? '' : String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let isAdmin  = false;
let seasonData = null;
let gamesData  = [];

// Per-tab sort state (independent so sorting one table doesn't reorder another).
const seasonSort  = { col: 'WAR',  dir: 'desc' };
const sort2025    = { col: 'WAR',  dir: 'desc' };
const compareSort = { col: 'dWar', dir: 'desc' };

const fmt3 = v => (+v).toFixed(3);

const SEASON_COLS = [
  { key: 'name', label: 'Player', numeric: false },
  { key: 'G',    label: 'G',   numeric: true },
  { key: 'AB',   label: 'AB',  numeric: true },
  { key: 'H',    label: 'H',   numeric: true },
  { key: '2B',   label: '2B',  numeric: true },
  { key: '3B',   label: '3B',  numeric: true },
  { key: 'HR',   label: 'HR',  numeric: true },
  { key: 'RBI',  label: 'RBI', numeric: true },
  { key: 'R',    label: 'R',   numeric: true },
  { key: 'TB',   label: 'TB',  numeric: true },
  { key: 'AVG',  label: 'AVG', numeric: true, fmt: fmt3 },
  { key: 'SLG',  label: 'SLG', numeric: true, fmt: fmt3 },
  { key: 'OPS',  label: 'OPS', numeric: true, fmt: fmt3 },
  { key: 'RC',   label: 'RC',  numeric: true, fmt: v => v.toFixed(2) },
  { key: 'WAR',  label: 'WAR', numeric: true, war: true },
];

// 2025 → 2026 comparison. Δ columns = 2026 − 2025 (green = improved).
const COMPARE_COLS = [
  { key: 'name',  label: 'Player' },
  { key: 'avg25', label: "AVG '25", fmt: fmt3 },
  { key: 'avg26', label: "AVG '26", fmt: fmt3 },
  { key: 'dAvg',  label: 'Δ',  delta: true, dp: 3 },
  { key: 'ops25', label: "OPS '25", fmt: fmt3 },
  { key: 'ops26', label: "OPS '26", fmt: fmt3 },
  { key: 'dOps',  label: 'Δ',  delta: true, dp: 3 },
  { key: 'hr25',  label: "HR '25" },
  { key: 'hr26',  label: "HR '26" },
  { key: 'rbi25', label: "RBI '25" },
  { key: 'rbi26', label: "RBI '26" },
  { key: 'war25', label: "WAR '25", war: true },
  { key: 'war26', label: "WAR '26", war: true },
  { key: 'dWar',  label: 'Δ',  delta: true, dp: 2 },
];

const GAME_COLS = [
  { key: 'name', label: 'Player' },
  { key: 'AB',   label: 'AB'  },
  { key: 'H',    label: 'H'   },
  { key: '2B',   label: '2B'  },
  { key: '3B',   label: '3B'  },
  { key: 'HR',   label: 'HR'  },
  { key: 'RBI',  label: 'RBI' },
  { key: 'R',    label: 'R'   },
  { key: 'TB',   label: 'TB'  },
  { key: 'AVG',  label: 'AVG', fmt: v => (v != null ? (+v).toFixed(3) : '.000') },
  { key: 'SLG',  label: 'SLG', fmt: v => (v != null ? (+v).toFixed(3) : '.000') },
  { key: 'OPS',  label: 'OPS', fmt: v => (v != null ? (+v).toFixed(3) : '.000') },
];

const STAT_TIPS = {
  TB:  { title: 'Total Bases',            formula: '1B + (2 × 2B) + (3 × 3B) + (4 × HR)' },
  AVG: { title: 'Batting Average',        formula: 'H ÷ AB' },
  SLG: { title: 'Slugging Percentage',    formula: 'TB ÷ AB',         note: 'Measures raw power — total bases earned per at-bat.' },
  OPS: { title: 'On-base Plus Slugging',  formula: 'AVG + SLG',       note: 'Overall offensive value combining average and power.' },
  RC:  { title: 'Runs Created',           formula: 'H × (TB ÷ AB)',   note: 'Estimates how many runs a batter contributes to the team.' },
  WAR: { title: 'Wins Above Replacement', formula: '(RC − Replacement RC) ÷ 12',
         note: 'Replacement RC = avg RC rate of the bottom-5 eligible batters (≥ 6 AB). A WAR &gt; 0 means you add wins over a replacement-level player.' },
};

let _statTooltip = null;

// ─── Init ─────────────────────────────────────────────────────────────────────

async function init() {
  document.getElementById('tab-bar').addEventListener('click', e => {
    const tab = e.target.closest('.tab[data-panel]');
    if (tab) switchTab(tab.dataset.panel);
  });

  await checkAuth();
  renderSeason2025();                              // static historical data
  await Promise.all([loadSeason(), loadGames()]);
  renderCompare();  // render even if 2026 didn't load (shows 2025 with — for 2026)
}

async function checkAuth() {
  try {
    const res = await fetch(`${API_BASE}/admin/check-auth`, { credentials: 'include' });
    isAdmin = res.ok;
  } catch {
    isAdmin = false;
  }
}

// Called by the Firebase auth module in softball.html when sign-in state changes.
window.setSoftballAdmin = (val) => {
  const next = !!val;
  if (next === isAdmin) return;
  isAdmin = next;
  const active   = document.querySelector('.tab.active');
  const activeKey = active ? active.dataset.panel : 'season';
  buildGameTabs(gamesData);  // rebuild so edit affordances reflect the new state
  const stillThere = document.querySelector(`[data-panel="${activeKey}"]`);
  switchTab(stillThere ? activeKey : 'season');
};

// ─── Tab switching ────────────────────────────────────────────────────────────

function switchTab(panelKey) {
  const targetId = `panel-${panelKey}`;
  document.querySelectorAll('.tab').forEach(t =>
    t.classList.toggle('active', t.dataset.panel === panelKey)
  );
  document.querySelectorAll('.panel').forEach(p =>
    p.classList.toggle('active', p.id === targetId)
  );
}

// ─── Generic stats table (Season, 2025, Comparison all share this) ─────────────

function sortRows(rows, st) {
  const { col, dir } = st;
  return rows.sort((a, b) => {
    let av = a[col], bv = b[col];
    if (col === 'name') {
      av = av || ''; bv = bv || '';
      return dir === 'asc' ? av.localeCompare(bv) : bv.localeCompare(av);
    }
    av = (av == null || isNaN(av)) ? -Infinity : av;
    bv = (bv == null || isNaN(bv)) ? -Infinity : bv;
    return dir === 'asc' ? av - bv : bv - av;
  });
}

function cellHTML(p, col) {
  const val = p[col.key];
  let display = '—', cls = '';
  if (col.delta) {
    if (val == null || isNaN(val)) { display = '—'; }
    else {
      const dp = col.dp != null ? col.dp : 3;
      const sign = val > 1e-9 ? '+' : (val < -1e-9 ? '−' : '');
      display = sign + Math.abs(val).toFixed(dp);
      cls = val > 1e-9 ? 'delta-pos' : (val < -1e-9 ? 'delta-neg' : 'delta-zero');
    }
  } else if (col.war) {
    display = val != null ? val.toFixed(2) : '—';
    if      (val == null) cls = 'war-null';
    else if (val > 0)     cls = 'war-positive';
    else if (val < 0)     cls = 'war-negative';
    else                  cls = 'war-zero';
  } else if (col.fmt) {
    display = val != null ? col.fmt(val) : '—';
  } else {
    display = (val != null && val !== '') ? val : '—';
  }
  return `<td class="${cls}">${display}</td>`;
}

function renderStatsTable(panelEl, players, cols, st, emptyMsg) {
  if (!panelEl) return;
  if (!players || !players.length) {
    panelEl.innerHTML = `<div class="empty-state"><i class="fa-solid fa-baseball"></i><p>${emptyMsg || 'No data.'}</p></div>`;
    return;
  }
  const sorted = sortRows([...players], st);
  const headerCells = cols.map(col => {
    const cls = col.key === st.col ? (st.dir === 'asc' ? 'sort-asc' : 'sort-desc') : '';
    const infoIcon = STAT_TIPS[col.key]
      ? ` <i class="fa-solid fa-circle-info stat-info" data-stat="${col.key}" onmouseenter="showStatTip(this)" onmouseleave="hideStatTip()" onclick="event.stopPropagation()"></i>`
      : '';
    return `<th class="${cls}" data-col="${col.key}">${col.label}${infoIcon}</th>`;
  }).join('');
  const rows = sorted.map(p => `<tr>${cols.map(c => cellHTML(p, c)).join('')}</tr>`).join('');
  panelEl.innerHTML = `
    <div class="stats-table-wrap">
      <table>
        <thead><tr>${headerCells}</tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
  panelEl.querySelectorAll('th[data-col]').forEach(th => {
    th.addEventListener('click', () => {
      const k = th.dataset.col;
      if (st.col === k) {
        st.dir = st.dir === 'asc' ? 'desc' : 'asc';
      } else {
        st.col = k;
        st.dir = k === 'name' ? 'asc' : 'desc';
      }
      renderStatsTable(panelEl, players, cols, st, emptyMsg);
    });
  });
}

// ─── 2026 Season ───────────────────────────────────────────────────────────────

async function loadSeason() {
  try {
    const res = await fetch(`${API_BASE}/api/softball/season`);
    if (!res.ok) throw new Error();
    seasonData = await res.json();
    renderSeasonBanner(seasonData);
    renderSeasonTable(seasonData.players);
    renderCompare();
  } catch {
    document.getElementById('panel-season').innerHTML =
      `<div class="empty-state"><i class="fa-solid fa-circle-exclamation"></i><p>Could not load season data.</p></div>`;
  }
}

function renderSeasonBanner({ record, run_diff }) {
  document.getElementById('season-record').textContent = `${record.W}-${record.L}-${record.T}`;
  const rdEl = document.getElementById('season-rundiff');
  const sign = run_diff > 0 ? '+' : '';
  rdEl.textContent = run_diff !== 0 ? `Run Diff: ${sign}${run_diff}` : '';
  rdEl.className   = 'run-diff' + (run_diff > 0 ? ' positive' : run_diff < 0 ? ' negative' : '');
}

function renderSeasonTable(players) {
  renderStatsTable(
    document.getElementById('panel-season'), players, SEASON_COLS, seasonSort,
    'No games recorded yet. Enter stats on a game tab to get started.'
  );
}

// ─── 2025 Season (static) ───────────────────────────────────────────────────────

function renderSeason2025() {
  renderStatsTable(
    document.getElementById('panel-season2025'), window.SEASON_2025 || [], SEASON_COLS, sort2025,
    'No 2025 data available.'
  );
}

// ─── 2025 → 2026 comparison ─────────────────────────────────────────────────────

function buildCompareRows() {
  const d25 = window.SEASON_2025 || [];
  const d26 = (seasonData && seasonData.players) || [];
  const by25 = Object.fromEntries(d25.map(p => [p.name, p]));
  const by26 = Object.fromEntries(d26.map(p => [p.name, p]));
  const names = [...new Set([...d25.map(p => p.name), ...d26.map(p => p.name)])];
  const get  = (o, k) => (o ? o[k] : null);
  const diff = (a, b) => (a != null && b != null) ? (b - a) : null;  // 2026 − 2025
  return names.map(name => {
    const a = by25[name], b = by26[name];
    return {
      name,
      avg25: get(a, 'AVG'), avg26: get(b, 'AVG'), dAvg: diff(get(a, 'AVG'), get(b, 'AVG')),
      ops25: get(a, 'OPS'), ops26: get(b, 'OPS'), dOps: diff(get(a, 'OPS'), get(b, 'OPS')),
      hr25:  get(a, 'HR'),  hr26:  get(b, 'HR'),
      rbi25: get(a, 'RBI'), rbi26: get(b, 'RBI'),
      war25: get(a, 'WAR'), war26: get(b, 'WAR'), dWar: diff(get(a, 'WAR'), get(b, 'WAR')),
    };
  });
}

function renderCompare() {
  const panel = document.getElementById('panel-compare');
  if (!panel) return;
  panel.innerHTML = `
    <div class="compare-caption">
      Year-over-year, players in either season. <span class="swatch up">+ green</span> = improved in 2026,
      <span class="swatch down">− red</span> = down. &ldquo;—&rdquo; means no data that season. Δ = 2026 − 2025.
    </div>
    <div id="compare-table"></div>`;
  renderStatsTable(
    document.getElementById('compare-table'), buildCompareRows(), COMPARE_COLS, compareSort,
    'No comparison data yet.'
  );
}

function showStatTip(el) {
  const info = STAT_TIPS[el.dataset.stat];
  if (!info) return;
  if (!_statTooltip) {
    _statTooltip = document.createElement('div');
    _statTooltip.id = 'stat-tooltip';
    document.body.appendChild(_statTooltip);
  }
  _statTooltip.innerHTML = `
    <div class="stip-title">${info.title}</div>
    <div class="stip-formula">${info.formula}</div>
    ${info.note ? `<div class="stip-note">${info.note}</div>` : ''}`;
  _statTooltip.style.display = 'block';
  const rect = el.getBoundingClientRect();
  const tw = _statTooltip.offsetWidth;
  const th = _statTooltip.offsetHeight;
  let left = rect.left + rect.width / 2 - tw / 2;
  let top  = rect.top - th - 10;
  left = Math.max(8, Math.min(left, window.innerWidth - tw - 8));
  if (top < 8) top = rect.bottom + 10;
  _statTooltip.style.left = left + 'px';
  _statTooltip.style.top  = top  + 'px';
}

function hideStatTip() {
  if (_statTooltip) _statTooltip.style.display = 'none';
}

// ─── Games ────────────────────────────────────────────────────────────────────

async function loadGames() {
  try {
    const res = await fetch(`${API_BASE}/api/softball/games`);
    if (!res.ok) throw new Error();
    gamesData = await res.json();
    buildGameTabs(gamesData);
  } catch (err) {
    console.error('Failed to load games:', err);
  }
}

// Tab/header text for a game — uses the optional `label` override (e.g. "Playoff
// Round 1") when set, otherwise falls back to "Game N".
function gameLabel(game) {
  return game.label || `Game ${game.game_number}`;
}

function buildGameTabs(games) {
  const tabBar  = document.getElementById('tab-bar');
  const content = document.getElementById('content');

  document.querySelectorAll('.game-tab, .game-panel').forEach(el => el.remove());

  games.forEach(game => {
    const isResolved = game.result && (
      (game.players && game.players.length > 0) ||
      game.result === 'WF' || game.result === 'RO'
    );

    // Tab
    const tab = document.createElement('div');
    tab.className = 'tab game-tab';
    tab.dataset.panel = `game-${game._id}`;
    if (isResolved) {
      tab.innerHTML = `<span style="font-size:0.75rem;margin-right:3px;" class="result-${game.result}">${game.result}</span> ${sbEsc(gameLabel(game))}`;
} else {
      tab.textContent = gameLabel(game);
    }
    tabBar.appendChild(tab);

    // Panel — only the admin sees the entry form; everyone else sees read-only views.
    const panel = document.createElement('div');
    panel.id = `panel-game-${game._id}`;
    panel.className = 'panel game-panel';
    if (isResolved) {
      panel.innerHTML = buildBoxScoreHTML(game);
    } else if (isAdmin) {
      panel.innerHTML = buildStatsFormHTML(game);
    } else {
      panel.innerHTML = buildUpcomingHTML(game);
    }
    content.appendChild(panel);
    if (!isResolved && isAdmin) initFormPanel(game._id);
  });
}

// Opponent's current league standing (from softball-standings.js), shown on the
// tabs for games we still have to play. Returns '' if we have no record for them.
function opponentStandingHTML(opponent) {
  var S = window.OPPONENT_STANDINGS;
  var r = S && S.teams && S.teams[opponent];
  if (!r) return '';
  var rec = r.w + '–' + r.l + (r.t ? '–' + r.t : '');
  return '<div class="opp-standing"><i class="fa-solid fa-ranking-star"></i> ' +
    'League record <strong>' + rec + '</strong> · #' + r.rank + ' of ' + (S.totalTeams || 26) +
    ' <span class="opp-standing-asof">(' + (S.asOf || '') + ')</span></div>';
}

// Read-only placeholder for games without stats (shown to non-admins).
function buildUpcomingHTML(game) {
  const dateStr = game.date
    ? new Date(game.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    : '';
  return `
    <div class="game-header">
      <div>
        <div class="game-matchup" style="font-size:1.1rem;">${sbEsc(gameLabel(game))} &mdash; ${sbEsc(game.opponent)}</div>
        <div class="game-meta">${dateStr}</div>
        ${opponentStandingHTML(game.opponent)}
      </div>
      <span class="status-upcoming">No Stats Yet</span>
    </div>
    <div class="empty-state" style="padding:48px 20px;">
      <i class="fa-solid fa-baseball"></i>
      <p>Stats haven't been entered for this game yet.</p>
    </div>`;
}

// ─── Box score view ───────────────────────────────────────────────────────────

function buildBoxScoreHTML(game) {
  const dateStr = game.date
    ? new Date(game.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    : '';

  if (game.result === 'WF' || game.result === 'RO') {
    const isWF    = game.result === 'WF';
    const title   = isWF ? 'Win by Forfeit' : 'Rain Out';
    const note    = isWF ? 'Pennoni wins 7–0 by forfeit. No player stats recorded.' : 'Game not played due to weather. No stats recorded.';
    const icon    = isWF ? 'fa-trophy' : 'fa-cloud-rain';
    const clearBtn = isAdmin
      ? `<button class="btn-clear-stats" onclick="clearStats('${game._id}')"><i class="fa-solid fa-xmark"></i> Clear</button>`
      : '';
    return `
      <div class="game-header">
        <div>
          <div class="game-matchup" style="font-size:1.1rem;">
            <span class="result-${game.result}">${title}</span>
            <span style="font-size:0.9rem;color:var(--sb-muted);">&nbsp;vs ${sbEsc(game.opponent)}</span>
          </div>
          <div class="game-meta">${dateStr}${dateStr ? ' · ' : ''}${sbEsc(gameLabel(game))}</div>
        </div>
        <div style="display:flex;gap:8px;align-items:center;">${clearBtn}</div>
      </div>
      <div class="empty-state" style="padding:40px 20px;">
        <i class="fa-solid ${icon}"></i>
        <p>${note}</p>
      </div>`;
  }

  const resultWord = { W: 'Win', L: 'Loss', T: 'Tie' }[game.result] || '';

  const headerCells = GAME_COLS.map(c => `<th>${c.label}</th>`).join('');
  const rows = (game.players || []).map(p => {
    const cells = GAME_COLS.map(col => {
      const val = p[col.key];
      const display = col.fmt ? col.fmt(val) : (val != null ? val : '—');
      return `<td>${display}</td>`;
    }).join('');
    return `<tr>${cells}</tr>`;
  }).join('');

  const t = (game.players || []).reduce((acc, p) => {
    ['AB','H','2B','3B','HR','RBI','R','TB'].forEach(c => { acc[c] = (acc[c] || 0) + (p[c] || 0); });
    return acc;
  }, {});
  if (t.AB > 0) { t.AVG = t.H / t.AB; t.SLG = t.TB / t.AB; t.OPS = t.AVG + t.SLG; }
  const totalsRow = GAME_COLS.map(col => {
    if (col.key === 'name') return `<td><strong>Totals</strong></td>`;
    const val = t[col.key];
    return `<td>${col.fmt ? col.fmt(val || 0) : (val != null ? val : '—')}</td>`;
  }).join('');

  const editBtn  = isAdmin
    ? `<button class="btn-edit-stats" onclick="showStatsForm('${game._id}')"><i class="fa-solid fa-pen-to-square"></i> Edit Stats</button>`
    : '';
  const clearBtn = isAdmin
    ? `<button class="btn-clear-stats" onclick="clearStats('${game._id}')"><i class="fa-solid fa-xmark"></i> Clear</button>`
    : '';

  return `
    <div class="game-header">
      <div>
        <div class="game-matchup">
          Pennoni
          <span class="score result-${game.result}">${game.our_score}</span>
          &ndash;
          <span class="score">${game.opponent_score}</span>
          ${sbEsc(game.opponent)}
          <span class="result-${game.result}" style="font-size:0.9rem">&nbsp;(${resultWord})</span>
        </div>
        <div class="game-meta">${dateStr}${dateStr ? ' · ' : ''}Game ${game.game_number}</div>
      </div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
        ${editBtn}${clearBtn}
      </div>
    </div>
    <div class="stats-table-wrap">
      <table>
        <thead><tr>${headerCells}</tr></thead>
        <tbody>${rows}</tbody>
        <tfoot><tr class="totals-row">${totalsRow}</tr></tfoot>
      </table>
    </div>`;
}

// ─── Stats entry form ─────────────────────────────────────────────────────────

function buildStatsFormHTML(game) {
  const dateStr = game.date
    ? new Date(game.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    : '';
  const hasExisting = game.players && game.players.length > 0;
  const playerRows  = hasExisting
    ? game.players.map(p => playerInputRowHTML(p)).join('')
    : [0, 1, 2].map(() => playerInputRowHTML()).join('');
  const prevGame = gamesData.find(g => g.game_number === game.game_number - 1);
  const copyBtn = prevGame
    ? `<button class="btn-load-prev" onclick="loadPreviousRoster('${game._id}')"><i class="fa-solid fa-rotate-left"></i> Copy Last Roster</button>`
    : '';

  return `
    <div class="game-header">
      <div>
        <div class="game-matchup" style="font-size:1.1rem;">
          ${sbEsc(gameLabel(game))} &mdash; ${sbEsc(game.opponent)}
        </div>
        <div class="game-meta">${dateStr}</div>
        ${opponentStandingHTML(game.opponent)}
      </div>
      <span class="status-upcoming">No Stats Yet</span>
    </div>
    <div class="form-card">
      <div class="section-label">Score &amp; Result</div>
      <div class="form-row">
        <div class="form-group">
          <label>Our Score</label>
          <input type="number" id="sg-our-${game._id}" min="0"
            value="${game.our_score != null ? game.our_score : ''}" placeholder="0" />
        </div>
        <div class="form-group">
          <label>Opp. Score</label>
          <input type="number" id="sg-opp-${game._id}" min="0"
            value="${game.opponent_score != null ? game.opponent_score : ''}" placeholder="0" />
        </div>
        <div class="form-group">
          <label>Result</label>
          <select id="sg-result-${game._id}" onchange="handleResultChange('${game._id}')">
            <option value="">—</option>
            <option value="W"  ${game.result === 'W'  ? 'selected' : ''}>Win</option>
            <option value="L"  ${game.result === 'L'  ? 'selected' : ''}>Loss</option>
            <option value="T"  ${game.result === 'T'  ? 'selected' : ''}>Tie</option>
            <option value="WF" ${game.result === 'WF' ? 'selected' : ''}>Win by Forfeit</option>
            <option value="RO" ${game.result === 'RO' ? 'selected' : ''}>Rain Out</option>
          </select>
        </div>
      </div>

      <div id="sg-special-note-${game._id}" class="special-result-note" style="display:none;"></div>

      <div id="sg-player-section-${game._id}">
        <div class="section-label">Player Stats</div>
        <div class="player-table-wrap">
          <table class="player-table">
            <thead>
              <tr>
                <th style="width:20px;"></th>
                <th style="min-width:140px">Player</th>
                <th>AB</th><th>H</th><th>2B</th><th>3B</th><th>HR</th><th>RBI</th><th>R</th>
                <th></th>
              </tr>
            </thead>
            <tbody id="sg-rows-${game._id}">${playerRows}</tbody>
            <tfoot id="sg-tfoot-${game._id}">
              <tr class="totals-row">
                <td></td><td><strong>Totals</strong></td>
                <td>—</td><td>—</td><td>—</td><td>—</td><td>—</td><td>—</td><td>—</td>
                <td></td>
              </tr>
            </tfoot>
          </table>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:20px;">
          <button class="btn-add-player" style="margin-bottom:0;" onclick="addGamePlayerRow('${game._id}')">+ Add Player</button>
          ${copyBtn}
        </div>
      </div>
      <button class="btn-submit" onclick="submitStats('${game._id}')">Save Stats</button>
      <div class="form-status" id="sg-status-${game._id}"></div>
    </div>`;
}

function playerInputRowHTML(p = {}) {
  const v = (val) => val != null && val !== '' ? val : '';
  return `<tr draggable="true">
    <td class="drag-handle"><i class="fa-solid fa-grip-vertical"></i></td>
    <td><input type="text"   placeholder="Name" class="pr-name" value="${(p.name || '').replace(/"/g, '&quot;')}" /></td>
    <td><input type="number" placeholder="0" min="0" class="pr-ab"  value="${v(p.AB)}"    /></td>
    <td><input type="number" placeholder="0" min="0" class="pr-h"   value="${v(p.H)}"     /></td>
    <td><input type="number" placeholder="0" min="0" class="pr-2b"  value="${v(p['2B'])}" /></td>
    <td><input type="number" placeholder="0" min="0" class="pr-3b"  value="${v(p['3B'])}" /></td>
    <td><input type="number" placeholder="0" min="0" class="pr-hr"  value="${v(p.HR)}"    /></td>
    <td><input type="number" placeholder="0" min="0" class="pr-rbi" value="${v(p.RBI)}"   /></td>
    <td><input type="number" placeholder="0" min="0" class="pr-r"   value="${v(p.R)}"     /></td>
    <td><button class="remove-row-btn" onclick="this.closest('tr').remove()" title="Remove">×</button></td>
  </tr>`;
}

function addGamePlayerRow(gameId) {
  const tbody = document.getElementById(`sg-rows-${gameId}`);
  if (tbody) {
    tbody.insertAdjacentHTML('beforeend', playerInputRowHTML());
    updateFormTotals(gameId);
  }
}

function handleResultChange(gameId) {
  const result      = document.getElementById(`sg-result-${gameId}`)?.value;
  const playerSec   = document.getElementById(`sg-player-section-${gameId}`);
  const noteEl      = document.getElementById(`sg-special-note-${gameId}`);
  const ourInput    = document.getElementById(`sg-our-${gameId}`);
  const oppInput    = document.getElementById(`sg-opp-${gameId}`);

  if (result === 'WF') {
    if (ourInput) ourInput.value = 7;
    if (oppInput) oppInput.value = 0;
    if (playerSec) playerSec.style.display = 'none';
    if (noteEl) { noteEl.textContent = 'Win by Forfeit — score recorded as 7–0, no player stats.'; noteEl.style.display = 'block'; }
  } else if (result === 'RO') {
    if (ourInput) ourInput.value = '';
    if (oppInput) oppInput.value = '';
    if (playerSec) playerSec.style.display = 'none';
    if (noteEl) { noteEl.textContent = 'Rain Out — game not played, no stats recorded.'; noteEl.style.display = 'block'; }
  } else {
    if (playerSec) playerSec.style.display = '';
    if (noteEl) { noteEl.textContent = ''; noteEl.style.display = 'none'; }
    updateFormTotals(gameId);
  }
}

function initDragDrop(tbody) {
  if (!tbody) return;
  let dragRow = null;

  tbody.addEventListener('dragstart', e => {
    dragRow = e.target.closest('tr');
    if (!dragRow) return;
    e.dataTransfer.effectAllowed = 'move';
    setTimeout(() => { if (dragRow) dragRow.classList.add('dragging'); }, 0);
  });

  tbody.addEventListener('dragend', () => {
    if (dragRow) dragRow.classList.remove('dragging');
    tbody.querySelectorAll('tr').forEach(r => r.classList.remove('drag-over'));
    dragRow = null;
  });

  tbody.addEventListener('dragover', e => {
    e.preventDefault();
    const tr = e.target.closest('tr');
    if (!tr || tr === dragRow) return;
    tbody.querySelectorAll('tr').forEach(r => r.classList.remove('drag-over'));
    tr.classList.add('drag-over');
  });

  tbody.addEventListener('drop', e => {
    e.preventDefault();
    const targetTr = e.target.closest('tr');
    if (!targetTr || targetTr === dragRow || !dragRow) return;
    const rows = [...tbody.querySelectorAll('tr')];
    const fromIdx = rows.indexOf(dragRow);
    const toIdx   = rows.indexOf(targetTr);
    if (fromIdx < toIdx) {
      tbody.insertBefore(dragRow, targetTr.nextSibling);
    } else {
      tbody.insertBefore(dragRow, targetTr);
    }
    tbody.querySelectorAll('tr').forEach(r => r.classList.remove('drag-over'));
  });
}

function updateFormTotals(gameId) {
  const tbody = document.getElementById(`sg-rows-${gameId}`);
  const tfoot = document.getElementById(`sg-tfoot-${gameId}`);
  if (!tbody || !tfoot) return;
  let AB = 0, H = 0, d2 = 0, d3 = 0, HR = 0, RBI = 0, R = 0;
  for (const row of tbody.querySelectorAll('tr')) {
    AB  += parseInt(row.querySelector('.pr-ab')?.value)  || 0;
    H   += parseInt(row.querySelector('.pr-h')?.value)   || 0;
    d2  += parseInt(row.querySelector('.pr-2b')?.value)  || 0;
    d3  += parseInt(row.querySelector('.pr-3b')?.value)  || 0;
    HR  += parseInt(row.querySelector('.pr-hr')?.value)  || 0;
    RBI += parseInt(row.querySelector('.pr-rbi')?.value) || 0;
    R   += parseInt(row.querySelector('.pr-r')?.value)   || 0;
  }
  tfoot.innerHTML = `<tr class="totals-row">
    <td></td><td><strong>Totals</strong></td>
    <td>${AB}</td><td>${H}</td><td>${d2}</td><td>${d3}</td><td>${HR}</td><td>${RBI}</td><td>${R}</td>
    <td></td>
  </tr>`;
}

function initFormTotals(gameId) {
  const tbody = document.getElementById(`sg-rows-${gameId}`);
  if (!tbody) return;
  tbody.addEventListener('input', () => updateFormTotals(gameId));
  tbody.addEventListener('click', e => {
    if (e.target.closest('.remove-row-btn')) {
      setTimeout(() => updateFormTotals(gameId), 0);
    }
  });
  updateFormTotals(gameId);
}

function initFormPanel(gameId) {
  initDragDrop(document.getElementById(`sg-rows-${gameId}`));
  initFormTotals(gameId);
}

function loadPreviousRoster(gameId) {
  const game = gamesData.find(g => g._id === gameId);
  if (!game) return;
  const prev = gamesData.find(g => g.game_number === game.game_number - 1);
  if (!prev?.players?.length) {
    alert('No roster found from the previous game.');
    return;
  }
  const tbody = document.getElementById(`sg-rows-${gameId}`);
  if (!tbody) return;
  tbody.innerHTML = prev.players.map(p => playerInputRowHTML({ name: p.name })).join('');
  updateFormTotals(gameId);
}

function showStatsForm(gameId) {
  const game = gamesData.find(g => g._id === gameId);
  if (!game) return;
  const panel = document.getElementById(`panel-game-${gameId}`);
  if (panel) {
    panel.innerHTML = buildStatsFormHTML(game);
    initFormPanel(gameId);
    if (game.result === 'WF' || game.result === 'RO') handleResultChange(gameId);
  }
}

async function submitStats(gameId) {
  const statusEl = document.getElementById(`sg-status-${gameId}`);
  if (statusEl) { statusEl.textContent = ''; statusEl.className = 'form-status'; }

  const our_score = document.getElementById(`sg-our-${gameId}`)?.value;
  const opp_score = document.getElementById(`sg-opp-${gameId}`)?.value;
  const result    = document.getElementById(`sg-result-${gameId}`)?.value;

  if (!result) {
    if (statusEl) { statusEl.className = 'form-status error'; statusEl.textContent = 'Select a result.'; }
    return;
  }

  const isSpecial = result === 'WF' || result === 'RO';
  const players = [];

  if (!isSpecial) {
    for (const row of document.querySelectorAll(`#sg-rows-${gameId} tr`)) {
      const name = row.querySelector('.pr-name')?.value.trim();
      if (!name) continue;
      players.push({
        name,
        AB:    parseInt(row.querySelector('.pr-ab')?.value)  || 0,
        H:     parseInt(row.querySelector('.pr-h')?.value)   || 0,
        '2B':  parseInt(row.querySelector('.pr-2b')?.value)  || 0,
        '3B':  parseInt(row.querySelector('.pr-3b')?.value)  || 0,
        HR:    parseInt(row.querySelector('.pr-hr')?.value)  || 0,
        RBI:   parseInt(row.querySelector('.pr-rbi')?.value) || 0,
        R:     parseInt(row.querySelector('.pr-r')?.value)   || 0,
      });
    }
    if (!players.length) {
      if (statusEl) { statusEl.className = 'form-status error'; statusEl.textContent = 'Add at least one player.'; }
      return;
    }
  }

  const btn = document.querySelector(`#panel-game-${gameId} .btn-submit`);
  if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }

  try {
    const res = await fetch(`${API_BASE}/api/softball/games/${gameId}`, {
      method: 'PUT',
      credentials: 'include',  // send the admin session cookie — required by the gated route
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        our_score:      result === 'WF' ? 7 : (result === 'RO' ? null : our_score),
        opponent_score: result === 'WF' ? 0 : (result === 'RO' ? null : opp_score),
        result,
        players,
      }),
    });

    if (res.status === 401 || res.status === 403) throw new Error('Not authorized — sign in as the editor account.');
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Save failed');

    // Update local cache and swap to box score view
    const idx = gamesData.findIndex(g => g._id === gameId);
    if (idx !== -1) gamesData[idx] = data;

    const panel = document.getElementById(`panel-game-${gameId}`);
    if (panel) panel.innerHTML = buildBoxScoreHTML(data);

    const tab = document.querySelector(`[data-panel="game-${gameId}"]`);
    if (tab) tab.innerHTML = `<span style="font-size:0.75rem;margin-right:3px;" class="result-${data.result}">${data.result}</span> ${sbEsc(gameLabel(data))}`;

    await loadSeason();
  } catch (err) {
    if (statusEl) { statusEl.className = 'form-status error'; statusEl.textContent = err.message || 'Failed to save.'; }
    if (btn) { btn.disabled = false; btn.textContent = 'Save Stats'; }
  }
}

async function clearStats(gameId) {
  if (!confirm('Clear all stats for this game?')) return;
  try {
    const res = await fetch(`${API_BASE}/api/softball/games/${gameId}`, {
      method: 'PUT',
      credentials: 'include',  // send the admin session cookie — required by the gated route
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ our_score: null, opponent_score: null, result: null, players: [] }),
    });
    if (res.status === 401 || res.status === 403) { alert('Not authorized — sign in as the editor account.'); return; }
    if (!res.ok) throw new Error();
    const data = await res.json();

    const idx = gamesData.findIndex(g => g._id === gameId);
    if (idx !== -1) gamesData[idx] = data;

    const panel = document.getElementById(`panel-game-${gameId}`);
    if (panel) {
      panel.innerHTML = buildStatsFormHTML(data);
      initFormPanel(gameId);
    }

    const tab = document.querySelector(`[data-panel="game-${gameId}"]`);
    if (tab) tab.textContent = gameLabel(data);

    await loadSeason();
  } catch {
    alert('Failed to clear stats.');
  }
}

// ─── Start ────────────────────────────────────────────────────────────────────
init();
