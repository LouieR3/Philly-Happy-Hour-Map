---
name: happy-hour-sweep
description: Runbook for a Happy Hour pipeline run (find each bar's happy-hour source and times, normalize them, extract items), in a safe order with the check after each step. Use when Louie wants to run or re-run pass 1 or pass 2, widen to a new neighborhood, or asks what is left to do on the happy-hour data.
argument-hint: "[neighborhood]"
disable-model-invocation: true
---
# Happy Hour sweep

At its core: **always preview before you write, and always measure the funnel after.** Pass 1 and
pass 2 write to the live `mappy_hour` database that the map reads, so every write step has a
`--dry-run` first and a stats check after. The model is local Ollama; nothing here calls Anthropic.

Run from `Happy Hour/`. In PowerShell set `$env:PYTHONIOENCODING='utf-8'` first. `MONGODB_URI`
must be the **valid** Atlas URI (the one in `.env` is stale; the good one is in Railway).

| Step | Command | Check before moving on |
|---|---|---|
| Offline tests | `python pass1_llm.py --self-test`, `python pass2_extract.py --self-test`, `python normalize_times.py --self-test` | All pass. Nothing touches the DB. |
| Backend | `python pass1_llm.py --check-llm` | Ollama answers with valid structured JSON. If not: start Ollama, `ollama pull llama3.1:8b` (or `qwen2.5`). |
| Baseline | `python pass1_llm.py --stats` | Write down found / uncertain / no_happy_hour / error and the "has start+end" count. This is what the run is compared with. |
| Normalize existing | `python normalize_times.py --dry-run`, then ask, then run without it | Preview shows `hh_windows` fixes (multi-window bars like a late-night happy hour). Counts match what was previewed. |
| Pass 1 preview | `python pass1_llm.py --limit 30 --neighborhood <name> --dry-run` | Decisions look right on bars Louie knows. Watch for `tier0 probe` and `menu fallback` in the output. Writes nothing. |
| Pass 1 write | Same command without `--dry-run`, **after Louie says yes** | `--stats` again: errors near zero, `no_happy_hour` not larger than baseline, found up. |
| Serving check | `GET /api/happy-hours?debug=1` on the Railway API, or run `mappy-data-auditor` | `hhFound` is close to `found` from `--stats`; `joined` and `inBbox` close to `afterSourceFilter`. |
| Pass 2 | `python pass2_extract.py --dry-run`, then ask, then without it | Items carry a normalized drink type (lager, margarita, pinot grigio...). `--llm` is local by default. |
| Review | Rows with `needs_review` or `uncertain` | Corrections append to `examples_pass1.jsonl`, which the next run reads as few-shot examples. |

Rules for this runbook:
- Pick one neighborhood to tune on (Rittenhouse is the fixed test set) and compare before and
  after on it before widening to the whole DB.
- The `--neighborhood` filter runs before `--limit`, so `--limit 30 --neighborhood Rittenhouse`
  means up to 30 Rittenhouse bars. A bar just across a boundary falls in the adjacent neighborhood.
- Never run a full-DB pass without a preview, and never switch `LLM_PROVIDER` to `anthropic`
  unless Louie explicitly asks (it costs tokens).
- If `found` fell versus baseline, the cause is almost always recall, not the filter. Check
  `no_happy_hour` and `error` before touching prompts or switching models.
- Times belong in `hh_windows`. If you change how times are parsed, change `normalizeHHTime()` in
  `server.js` and `normalize_times.py` together.

When done, give a one-line status per step (done / skipped / flagged) and the before and after
numbers from `--stats`.
