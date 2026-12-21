# Philly Mappy Hour

At its core: **the site is a read-only view over one MongoDB database (`mappy_hour`), and
`server.js` is the only door the browser has to it.** The static frontend in `public/` never
touches Mongo; it calls the Express API. The one other thing that writes to that same
database is the Python Happy Hour pipeline in `Happy Hour/`, which runs on Louie's laptop.
Everything below protects those two write paths and the two places a push goes live.

Personal project, not client work. Live at `https://www.philly-mappy-hour.com`; API at
`https://philly-happy-hour-map-production.up.railway.app` (Railway). Louie is the only developer.

## Read first
- [SCOPE.md](SCOPE.md): objectives and phases. The "current focus" text is stale: Phases 2
  (auth) and 3 (location services) are done, and the happy-hour data pipeline is the active work.
- [Happy Hour/README.md](Happy%20Hour/README.md): the two-pass pipeline, the LLM backend switch,
  the Mongo collections it writes.
- `server.js`: every route, the admin/Firebase auth middleware, the softball and Draw Philly blocks.
- `public/js/basemap-tiles.js`: the only place map tile URLs live.

## Where things run
| What | Where | How it goes live |
|---|---|---|
| `public/` (HTML, JS, CSS, GeoJSON) | Firebase Hosting, project `mappy-hour-39fb6` | GitHub Action on **push to `main`** (`.github/workflows/firebase-hosting-merge.yml`) |
| `server.js` (API + also serves `public/` via `express.static`) | Railway | Auto-deploys from `main` |
| `Happy Hour/*.py` | Louie's laptop only | Never deployed; writes straight to Atlas |

So **a push or merge to `main` changes the live site.** There is no build step, no bundler and
no test suite (`npm test` is a stub). Frontend scripts in `public/js/` are plain browser scripts,
except `auth.js` and the inline `<script type="module">` blocks, which are ES modules.

## Layout
| Path | What |
|---|---|
| `server.js` | Express + Mongoose. All routes, admin auth, Firebase token check, softball, Draw Philly. |
| `lib/drawing-validation.js` | Server gatekeeper for Draw Philly submissions. |
| `public/js/drawing-geometry.js` | UMD module shared by the Draw page and the server: one definition of a valid outline. |
| `public/assets/draw-config.json` | Draw Philly limits and the list of "vibe" areas. |
| `public/js/basemap-tiles.js` | `MappyBasemap.create(map, 'dark' or 'light')`. Every map calls this. |
| `public/js/happy-hour-map.js` | Happy Hour map: day filter, hour slider, drawer. |
| `public/softball.html`, `js/softball*.js` | Softball tracker. `softball-2025.js` and `softball-standings.js` are static snapshots. |
| `Happy Hour/` | Python pipeline: `pass1_llm.py` (find link + times), `pass2_extract.py` (items + prices), `normalize_times.py`, `llm_client.py`, `fetcher.py`, `db.py`. |
| `migrate.js`, `worldcup-migration.js` | One-off Mongo seed/patch scripts. See Hard rule 3. |
| `agents/` | 11 generic persona prompts. Tracked, but **not active**: Claude only loads `.claude/agents/`. Ignore unless asked. |
| `Quizzo/`, `Pool Bars/`, `Sips/`, `Restaurant Week/`, `General Map/`, `Csv/` | Older Python map generators and source data. Not served. |

## Commands you can run here
- `node --check <file.js>`: syntax check. Runs automatically after any JS edit (PostToolUse
  hook, which also handles ES-module files and `.py`/`.json`). It is the fastest honest check
  this repo has, so run it before saying work is done.
- Preview the static site: `preview_start` with `static-public` (`.claude/launch.json`, serves
  `public/` on :8080). On `localhost` the pages call a local API that is not running, so you
  will see "Failed to fetch"; layout and client logic are still checkable. For data flows, use a
  mock API (the Draw page was tested that way) or a read-only GET against the Railway API.
- Pipeline checks, from `Happy Hour/`, offline, no DB needed:
  `$env:PYTHONIOENCODING='utf-8'; python pass1_llm.py --self-test` (same for `pass2_extract.py`
  and `normalize_times.py`). The env var is needed because bar names carry emoji and a Windows
  console raises `UnicodeEncodeError` without it.
- `python pass1_llm.py --stats` reads the DB (status breakdown). `--check-llm` confirms Ollama works.
- Funnel check against production: `GET /api/happy-hours?debug=1` returns `counts`
  (hhFound, afterSourceFilter, joined, inBbox) plus `unjoinedSample`.

## Hard rules (never weaken these)
1. **Credentials never go in code.** `.env` and `serviceAccountKey.json` are git-ignored and must
   stay untracked. The `MONGODB_URI` in `.env` is **stale**; the valid one lives in Railway, so
   don't try to run `server.js` locally against it. Never print or read back a secret and don't
   ask Louie to paste one into chat. If you find a literal secret, stop, don't echo it, fix it.
   (A Firebase *web* `apiKey: "AIza..."` in client code is public by design, not a leak.)
2. **Never use the Anthropic API for the pipeline.** `llm_client.py` defaults to local Ollama
   (free). `LLM_PROVIDER=anthropic` costs tokens and happens only if Louie explicitly asks.
3. **Anything that writes to live Mongo gets a dry run first and Louie's yes.** That is
   `pass1_llm.py`, `pass2_extract.py`, `normalize_times.py` (all have `--dry-run`),
   `worldcup-migration.js` (`--dry-run`), and **`migrate.js`, which does `deleteMany({})` on the
   Quizzo collection and re-seeds it.** Never drop `--dry-run` yourself; ask.
4. **Never commit or push unless asked.** `gh` is not installed on this machine, so after pushing
   a branch hand Louie the GitHub compare URL plus a ready PR title and description.
5. **Admin and write routes stay gated.** Admin access is an `ADMIN_EMAILS` account (default
   `lou3@lourodriguez.com`) through `adminAuth`. The softball `PUT` is admin-only. Don't make a
   write endpoint public without asking. A new write route gets its own rate limiter: the shared
   `rateLimit()` keys on `req.ip` with no `trust proxy`, which behind Railway likely counts all
   visitors as one. (Draw routes key on the last `X-Forwarded-For` entry. Copy that.)
6. **Happy-hour times: `hh_windows` is the source of truth.** A bar has a list of
   `{days, start, end}` windows. `hh_days`/`hh_start`/`hh_end` are legacy single-window shims.
   `normalizeHHTime()` in `server.js` and `normalize_times.py` are mirrors: change both together
   and keep their self-tests passing.
7. **One validator for drawings.** `drawing-geometry.js` is shared by client and server. Don't fork
   the "is this outline valid" logic into either side.
8. **Tiles go through `MappyBasemap`, never a hardcoded URL in a page.** CARTO went key-only and
   broke every map once. Esri gray has real tiles only to zoom 16, so zoom 17 to 19 comes from
   OpenStreetMap (community servers; swap `DETAIL_URL` for a keyed provider if traffic grows).
9. **No JS cache-busting exists.** After editing a script, hard-reload when verifying, and
   remember returning users can run a stale copy until they refresh.

## Conventions
- Settings and tunables at the top of a script, logic below. Dated comments naming the case that
  caused a rule.
- Python: `argparse`, a `--dry-run` and a `--self-test` for anything that writes or parses.
- Verify in the browser pane before claiming a UI change works; don't ask Louie to check by hand.
- Text Louie will send as himself (emails, awards, messages): plain language, **no em dashes**.
- Temp files go in the session scratchpad, not the repo. Don't commit `__pycache__`, `.env`,
  `serviceAccountKey.json`, `firebase-debug.log`, or Office lock files (`~$*`).

## Known open items
- The `Deploy to Firebase Hosting on PR` check fails on PRs (preview channel); the merge deploy works.
- Apex `philly-mappy-hour.com` has A records to GitHub Pages and presents a `*.github.io`
  certificate; `www.` points at Firebase and is fine. DNS is Louie's call.
- `migrate.js` also exists under `public/js/`, which means Firebase serves it publicly. It holds no
  secret (it reads `MONGODB_URI` from env) but it doesn't belong in a served folder.

## Agents in this repo (.claude/agents)
- `mappy-data-auditor`: read-only. Traces why bars are missing from the Happy Hour map by comparing
  the pipeline's DB stats with the production `?debug=1` funnel, and names the stage that loses them.
- `mappy-deploy-reviewer`: read-only. Before a push or merge to `main`, lists what goes live on
  Firebase and Railway, checks for secrets, deploy-order problems and stale-cache traps.

Personal agents also apply: `schema-scout` (field and column lookups), `test-runner` (self-tests,
`node --check`), `doc-writer` (README and SCOPE updates). `etl-safety-reviewer` applies to a new or
changed script that writes to Mongo, before its first non-dry run.

## Skills in this repo (.claude/skills)
- `/happy-hour-sweep`: runbook for a pipeline run, in order, with the check after each step.
- `/map-page-change`: how to change or add a page in `public/` safely, from edit to verification.
