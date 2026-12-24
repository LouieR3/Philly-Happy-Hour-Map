# Happy Hour pipeline (v1.0)

Two-pass system that finds each bar's happy-hour menu, extracts the items and
prices, and normalizes every drink to a comparable type
("Sam Adams Lager" → **Lager**, "Lime Margarita" → **Margarita**).

It reuses the labeled corpus already in `../Sips/Sips ML Test Data/`
(`cocktails.txt`, `wines.txt`, `beers.txt`) plus a beer-style lexicon.

---

## 1.0 scope & current focus

This maps to SCOPE Phases 5–6. The goal of **1.0** is: *for as many Philly bars
as possible, know whether they have a happy hour, when it is, where the source
is, and what's on it as structured, normalized, priced items.* That's the data
foundation the map and (later) the scoring/Phase 7–8 analytics sit on.

| In scope for 1.0 | Deferred (post-1.0) |
|---|---|
| Discover HH menu **link/PDF** per bar (pass 1) | Playwright/JS-rendered menus (pass 1 is `requests`+BS4 only) |
| Parse HH **day/time window** (best-effort) | Instagram link-in-bio / image-only menus (OCR) |
| Extract **item + price** from HTML/PDF text (pass 2) | Regular (non-HH) menu prices + savings % (Phase 7) |
| **Normalize** drink → category + canonical type (pass 2) | HH Value Score / rankings (Phase 8) |
| Confidence + `needs_review` flag for admin moderation | LLM extraction for the hardest formats (hook noted below) |
| Store in Mongo (`happy_hours`, `happy_hour_items`) | Map layer + filters UI (serving layer — see "Next") |

**Pipeline = two passes** (run pass 1, then pass 2):

```
bars ──pass1──> happy_hours ──pass2──> happy_hour_items
       (find link/pdf,        (extract item+price,
        times, raw text)       normalize type)
```

---

## Files

| File | Role |
|---|---|
| `fetcher.py` | **Playwright** renderer for JS-heavy sites (returns rendered text + links + screenshot). |
| `pass1_llm.py` | **Accurate pass 1 (recommended).** Render homepage → the LLM picks the HH link (or "none") → render it → the LLM extracts structured days/times. Stores confidence + provenance; reads few-shot `examples_pass1.jsonl`. |
| `llm_client.py` | Provider-agnostic LLM call. **Defaults to a local Ollama model — free, private, no Anthropic tokens.** Switch with `LLM_PROVIDER` (`ollama` \| `openai` \| `anthropic`). |
| `pass1_discover.py` | Heuristic pass 1 (requests + keywords). No LLM/Playwright needed; lower accuracy — kept as a fallback. |
| `pass2_extract.py` | **Pass 2.** For each found bar: cut the page down to its happy-hour section → local model extracts typed deals → validate → replace the bar's items in `happy_hour_items`. Local model by default (`--no-llm` = rule-based, everything flagged for review). |
| `hh_section.py` | Finds the happy-hour **section** inside page text. A mention only counts if a schedule and a deal sit next to it, so nav links and tab labels (Dizengoff) are ignored. Stops at the next regular-menu heading or the footer. |
| `pdf_text.py` | Reads menu PDFs as **rows** (`LOADED NACHOS \| 14`) from text positions, skipping rotated margin text. Pass 2 re-reads PDF sources with this. |
| `hh_deals.py` | Deal types, validation (every name and number must appear in the section), drink-type alignment, and the rule-based parser. |
| `llm_extract.py` | The model prompt and JSON schema for deals. Receives only the scoped section. |
| `drink_normalizer.py` | The stdlib type system for drink normalization (corpus + `difflib`; optional scikit-learn). |
| `db.py` | Mongo connection (`mappy_hour`), reads `MONGODB_URI` from env or `../.env`. |
| `bakeoff.py`, `bakeoff_models.json` | **Model bake-off.** Draw a fixed sample, label it by hand, run candidate models on identical inputs, score them. Read-only on Mongo. See the Bake-off section. |
| `review.py` | **Review dashboard.** Local page to check drafts, model results and database values side by side, fix them in place, and turn the fixes into typed lessons (`bakeoff/lessons.md`) and gold answers. |
| `hh_knowledge.md`, `examples_pass1.jsonl`, `examples_pass2.jsonl` | Reading rules and few-shot examples. `examples_pass1.jsonl` is loaded automatically by `pass1_llm.py`; `examples_pass2.jsonl` is not wired in yet. |

### LLM backend (local by default — no Anthropic cost)
`pass1_llm.py` calls whatever `llm_client.py` is pointed at. The default is a
**local Ollama model**, so it's free and nothing leaves your machine:

```bash
# one-time: install Ollama from https://ollama.com, then pull a model
ollama pull llama3.1:8b         # ~4.9GB; the pipeline default (set in llm_client.DEFAULT_OLLAMA_MODEL). Alts: qwen2.5, llama3.2:3b (faster/smaller)
python pass1_llm.py --check-llm # sends one tiny structured prompt to confirm it works
```

Override per shell if you ever want a different backend (still no Anthropic cost for the first two):
```bash
$env:OLLAMA_MODEL="qwen2.5"                     # different local model
$env:LLM_PROVIDER="openai"; $env:OPENAI_BASE_URL="https://api.groq.com/openai/v1"  # free Groq tier, etc.
$env:LLM_PROVIDER="anthropic"                   # opt-in, COSTS TOKENS
```

> Trade-off: a local 7–8B model is less accurate than Claude at the messiest pages.
> That's fine for the accuracy-first loop below — human review catches misses and the
> `examples_pass1.jsonl` few-shots improve the next run. Start with `--limit`/`--neighborhood`.

### Recommended workflow (accuracy first, then scale)
1. Install Ollama + `ollama pull llama3.1:8b`; `pip install -r requirements.txt && python -m playwright install chromium`; set `MONGODB_URI`.
2. **Small batch:** `python pass1_llm.py --limit 30` → review the results (esp. `needs_review`/`uncertain`) in the admin queue. Scope to one neighborhood with `--neighborhood Rittenhouse` (point-in-polygon against `philadelphia-neighborhoods.geojson`; the cap applies *after* the filter, so `--limit 30 --neighborhood Rittenhouse` = up to 30 Rittenhouse bars).
3. **Correct + teach:** append each human correction as a line in `examples_pass1.jsonl` — those become few-shot examples that improve the next run (the learning loop).
4. Once pass 1 is reliable on the batch, ship the **day/time map** (no menu items needed), then run pass 2 for items on the same neighborhood (below), and widen the batch.

### Pass 2: deals from the happy-hour section only
Pass 1 stores the whole page as `menu_text`. Pass 2 never reads all of it: `hh_section.isolate()`
keeps only the happy-hour part, so a regular menu's $40 tequila can't become a "happy-hour item".

```powershell
python pass2_extract.py --self-test                                  # offline, no DB, no model
python pass2_extract.py --bar "Fado" --dry-run --show-scope          # what the model would be given, plus its deals
python pass2_extract.py --neighborhood Rittenhouse --limit 30 --dry-run
python pass2_extract.py --neighborhood Rittenhouse --limit 30        # write (needs Louie's yes)
python pass2_extract.py --stats                                      # coverage: bars with items, deal types, % "other"
```

- **Four deal types:** `fixed_price` ("$7 Well Drinks"), `dollars_off` ("$1 off all drafts"),
  `percent_off` (half price = 50), `bogo`. Only `fixed_price` fills `hh_price`; the others fill `amount`.
- **No scope, no extraction.** A bar whose page only mentions "happy hour" in a nav link or tab gets
  `items_status: "no_section"`. Its old items are kept until you pass `--purge-unscoped`.
- **Nothing invented.** Each deal's name and number must appear in the section text or it is dropped
  (counted in the run summary). Prices outside sane ranges and drinks over $30 are flagged `needs_review`.
- **Safe replace.** New items are written first, then the bar's older items are removed. A model error
  leaves the old items alone and records `items_status: "error"`.
- **Replace guard (`items_status: "held"`).** The old items are also kept, and nothing is written for that bar,
  when the new run found **no deals**, kept **under half** of the bar's earlier pass-2 items (bars with at least 5),
  or **copied the prompt's own examples** (the model returned "Merlot" for a bar that has no Merlot). The reason is in
  `items_hold_reason` and in the run output (`[HELD (...): N old item(s) kept; the model proposed M, none written]`),
  and a dry run decides exactly as a real run does. Old whole-page junk (items with no `batch`) is still replaced by
  a smaller clean set, just never by nothing. `--force-replace` skips the guard: read the dry run first.
- **Clean-up after the model (`hh_deals.refine`).** Rules for mistakes the model repeats: a priced heading it listed
  as an item ("SUSHI $15" over eight rolls) is dropped, well drinks and house liquor are `spirit`, and a "beer" that is
  plainly a margarita or a G&T becomes a cocktail. The prompt version is printed at the start of a run
  (`llm_extract.PROMPT_VERSION`).
- **Local model:** Ollama by default. Context is set with `OLLAMA_NUM_CTX` (default 8192); the stock
  Ollama window is small enough to silently drop the instructions from a long prompt.

### Bake-off: which model should read happy hours (`bakeoff.py`)
Picks the model with numbers instead of a hunch. Every candidate gets the **identical stored inputs**, the
**production prompts** (`pass1_llm.py`, `llm_extract.py`) and the **production validator** (`hh_deals.py`), and is
graded against answers you checked by hand. It never writes to Mongo (`sample` only reads).

```powershell
$env:PYTHONIOENCODING='utf-8'
python bakeoff.py --self-test            # offline checks of the scoring math (stub models, temp folder)
python bakeoff.py sample --fetch         # 1. draw ~50 bars across found/uncertain/no_happy_hour/error, freeze their pages. Needs MONGODB_URI (Railway value)
python bakeoff.py label                  # 2. local page at http://127.0.0.1:8765 : check each bar against the real site
python bakeoff.py run --dry-run          # 3. calls, tokens and cost per model. Calls nothing.
python bakeoff.py run --models local-8b  # 4. real run (resumable: finished calls are cached; --refresh to redo)
python bakeoff.py score                  # 5. reports/YYYY-MM-DD/bakeoff/summary.md, results.csv, diffs_<model>.md
```

- **Three jobs are scored:** *source* (does the bar have a happy hour, and which link: homepage + links in),
  *windows* (days and hours from the page text), *deals* (item, price, type from the isolated section).
- **Headline number is strict deal F1:** a deal counts only if its name, type AND price are right. A wrong price
  is worse than a missing deal for a search-by-price product, so loose F1 is shown but not the headline.
- **Also answers "how many bars really have one?"** The summary's ceiling table estimates it per database group
  from your labels (with a 95% range). Labeling bars in `no_happy_hour` is what tightens it.
- **Fair by construction:** a bar whose captured page never showed the happy hour (untick "text shows it") is left
  out of reading scores, since that is a fetch problem, not a model problem. Unchecked labels count for nothing.
  The DB prefill in the labeler was written by the current model, so verify every line instead of accepting it.
- **Models live in `bakeoff_models.json`:** local Ollama models and any OpenAI-compatible endpoint (Gemini,
  OpenAI, Groq...). It holds the *names* of key env vars (`GEMINI_API_KEY`, `OPENAI_API_KEY`), never keys. A model
  with no key or no pulled weights is skipped with the reason. There is deliberately no Anthropic option. Hosted
  prices are `null` where I could not confirm them: fill in `price_in`/`price_out` (USD per 1M tokens) from the vendor.
- **Cost control:** `run --dry-run` first. Hosted runs cost real money; a re-run costs nothing because calls are cached.
- **Files:** `bakeoff/gold.jsonl` (your labels, commit it) and the git-ignored `sample.jsonl`, `cache/`, `runs/`.

### Review dashboard: fix an answer and say why (`review.py`)

At its core: **the correction is the gold answer, and the difference between the answer and the correction is the lesson.**
`python review.py` opens `http://127.0.0.1:8770/` (local only, no model, no Mongo). Each bar has tabs for the answers
you can review: the **Claude draft** (`bakeoff/teacher_draft.jsonl`), each **model run** (`bakeoff/runs/<model>.json`)
and **Database now**, with the page text beside them and a one-line comparison of all of them at the top.

- **Fix in place:** the verdict, the link, every window and every deal are editable with separate fields (day buttons
  and time pickers for windows; name, type, value, category and a drink-type box with suggestions for deals).
  X removes a row (you pick why it didn't belong), `+ add a missed deal` adds one, and `Paste several deals` turns a
  pasted list into rows (`name | type | value | category | drink type`, or just `Stateside 7`). Dots show same / edited
  / removed / added.
- **Error types are worked out from the edit:** a changed price is `wrong_price`, a changed category `wrong_category`,
  a deleted row `extra_*`, a new row `missed_deal`, a wrong verdict `false_positive` or `false_negative`, and so on.
- **Teach it:** each bar has a notes box and a "rule for next time" box. Tick "I checked this against the real site"
  to also save your corrected version to `gold.jsonl`, the file `bakeoff.py score` grades models against.
- **`bakeoff/lessons.md` is rewritten after every save** (scoreboard of what was right as written, error counts,
  before -> after lines, your rules). Read it, then fold the rules into `hh_knowledge.md` and the few-shot examples.
- **Files written:** `bakeoff/review.jsonl` and `lessons.md` (commit them; they are the learning data) and `gold.jsonl`
  only for verified bars. Don't run it at the same time as `bakeoff.py label`: both write `gold.jsonl`.
- **Check without a browser:** `python review.py --self-test`. `python review.py --lessons` rebuilds the lessons file.

## Mongo collections written

```jsonc
// happy_hours  (one per bar)
{ bar_name, yelp_alias, website, source_type: "html"|"pdf",
  source_url, hh_times_raw,
  hh_windows: [ { days: ["mon","tue"], start: "16:00", end: "18:00" }, ... ],  // FULL schedule (multi-window)
  hh_days, hh_days_list, hh_start, hh_end,   // legacy single-window = primary window
  menu_text, status: "found"|"uncertain"|"no_happy_hour"|"error", confidence, needs_review }

// happy_hour_items  (one per extracted deal)
{ bar_name, source_url, raw_item, normalized_item, category,
  deal_type: "fixed_price"|"dollars_off"|"percent_off"|"bogo",
  hh_price,            // fixed_price only, else null
  amount,              // dollars (dollars_off) or percent (percent_off), else null
  applies_to: "item"|"category", note,   // e.g. "glass 10 / bottle 40", "Tuesday only"
  time_window, confidence, needs_review, review_reason,
  scope: "anchored"|"dedicated_whole", extracted_by: "llm:<model>"|"heuristic", batch, extracted_at }
// happy_hours also gains: items_status (ok|empty|no_section|error|held), items_count, items_scope,
//   items_needs_review, items_extracted_at, items_batch, items_hold_reason (only when held)
```

## Run

```bash
pip install -r requirements.txt
export MONGODB_URI="mongodb+srv://…/quizzo_bars?…"   # valid creds (Railway/.env)

# verify the ML with no DB/network needed:
python drink_normalizer.py --self-test
python pass2_extract.py --self-test

# real run (start small):
python pass1_discover.py --limit 25 --dry-run     # preview discovery
python pass1_discover.py --limit 25               # write happy_hours
python pass2_extract.py --neighborhood Rittenhouse --limit 30 --dry-run   # preview deals
python pass2_extract.py --neighborhood Rittenhouse --limit 30             # write happy_hour_items
```

## How normalization works

1. **Clean** the raw string (strip price, ABV, packaging words like
   *can/draft/bottle/house*).
2. **Category**: food → seltzer → cider → wine → beer → cocktail/spirit, by
   corpus membership + keyword lexicons.
3. **Normalized item** per category:
   - *cocktail* → canonical name from `cocktails.txt` (substring, else `difflib` fuzzy).
   - *beer* → **style** from the style lexicon (lager/IPA/pale ale/stout/…); brand-only ⇒ `Beer`.
   - *wine* → varietal/color from `wines.txt` + keyword map.
4. **Confidence** drives `needs_review` (`<0.6` or category `other`) so the admin
   dashboard can show low-confidence rows for a human pass.

## Known limitations / next

- Pass 1 uses `requests`+BeautifulSoup, so **JS-rendered** menus and
  **image-only PDFs** won't yield text — add Playwright + OCR later, or wire the
  **LLM hook** (Claude/GPT) in pass 2 for the messiest formats (the scope's
  "flag low-confidence for review" already feeds that).
- **Serving layer (to make it a *map*)**: add `GET /api/happy-hours` to
  `server.js` reading these two collections, then a toggleable Happy Hour layer
  on the front-end (filter by day/time/neighborhood, popup shows items + source
  link). The data model here is built to drop straight into that.
