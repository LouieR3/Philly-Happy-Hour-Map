"""
bakeoff.py - which model should read happy hours? Measure it instead of guessing.

At its core: **every candidate model is handed the identical stored inputs and graded against
answers you checked by hand.** Same page text, same production prompts (pass1_llm.py and
llm_extract.py), same validation (hh_deals.py). Only the model changes. That makes the
comparison fair, repeatable, and cheap to re-run when a prompt or a model changes.

Three jobs are scored, one per stage of the pipeline:
  source   (pass 1) "does this bar have a happy hour, and which link has it?"  input: homepage + links
  windows  (pass 1) "what days and hours?"                                      input: the happy-hour page text
  deals    (pass 2) "which items, at what price, of what type?"                 input: the isolated section

Workflow (run from "Happy Hour/"):
  python bakeoff.py sample --fetch            # 1. draw ~50 bars (stratified), freeze their inputs  [reads Mongo]
  python bakeoff.py label                     # 2. open the local labeling page, check the answers by hand
  python bakeoff.py run --dry-run             # 3. preview calls, tokens and cost. Nothing is called.
  python bakeoff.py run --models local-8b     # 4. run models (resumable; finished calls are cached)
  python bakeoff.py score                     # 5. summary.md + results.csv in reports/YYYY-MM-DD/bakeoff/
  python bakeoff.py --self-test               # offline checks of the scoring math, no DB, no model

Safety: `sample` only READS Mongo. Nothing here writes to Mongo. Models come from bakeoff_models.json,
which holds env var NAMES for API keys, never keys, and has no Anthropic provider on purpose.
Hosted models cost real money: `run` prints a cost estimate first with --dry-run. Use it.
"""

import argparse
import collections
import csv
import datetime
import difflib
import hashlib
import json
import math
import os
import re
import statistics
import sys
import tempfile
import threading
import time
from urllib.parse import urljoin, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

# ── settings ─────────────────────────────────────────────────────────────────────────────────
DATA_DIR = os.path.join(HERE, "bakeoff")            # sample.jsonl, gold.jsonl, cache/, runs/
MODELS_FILE = os.path.join(HERE, "bakeoff_models.json")
REPORTS_ROOT = os.path.normpath(os.path.join(HERE, "..", "reports"))

DEFAULT_QUOTAS = {"found": 20, "uncertain": 10, "no_happy_hour": 15, "error": 5}
TASKS = ("source", "windows", "deals")
DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
CATEGORIES = ("beer", "wine", "cocktail", "seltzer", "cider", "spirit", "food", "other")
SLOT_MIN = 15              # windows are compared in 15-minute slots
NAME_MATCH = 0.75          # how alike two deal names must be to count as the same deal
HOME_TEXT_CAP = 8000
PAGE_TEXT_CAP = 20000
DEFAULT_OUT_TOKENS = {"source": 100, "windows": 150, "deals": 350}     # rough, for --dry-run only
ALLOWED_PROVIDERS = ("ollama", "openai", "stub")                       # no anthropic, on purpose


# ── small io helpers ─────────────────────────────────────────────────────────────────────────
def P(name):
    return os.path.join(DATA_DIR, name)


def read_jsonl(path):
    if not os.path.exists(path):
        return []
    with open(path, encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def write_atomic(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    os.replace(tmp, path)


def write_jsonl(path, rows):
    write_atomic(path, "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows))


def read_json(path, default=None):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return default


def slug_id(name):
    base = re.sub(r"[^a-z0-9]+", "-", (name or "").lower()).strip("-")[:40] or "bar"
    return base + "-" + hashlib.sha1((name or "").lower().encode("utf-8")).hexdigest()[:6]


# ── parsing what a human types in the labeler ────────────────────────────────────────────────
KIND_WORDS = {"fixed": "fixed_price", "fixed_price": "fixed_price", "price": "fixed_price",
              "off": "dollars_off", "dollars_off": "dollars_off", "dollar_off": "dollars_off",
              "pct": "percent_off", "percent": "percent_off", "percent_off": "percent_off",
              "bogo": "bogo"}
KIND_SHORT = {"fixed_price": "fixed", "dollars_off": "off", "percent_off": "pct", "bogo": "bogo"}


def parse_deal_line(line):
    """'Merlot | fixed | 7 | wine | Merlot' -> deal dict.  Fields: name | type | value | category | normalized.
    type: fixed (price) | off (dollars off) | pct (percent off, half price = 50) | bogo."""
    parts = [p.strip() for p in line.split("|")]
    if len(parts) < 2 or not parts[0]:
        raise ValueError(f"need at least 'name | type': {line!r}")
    kind = KIND_WORDS.get(parts[1].lower())
    if not kind:
        raise ValueError(f"type must be fixed, off, pct or bogo (got {parts[1]!r}): {line!r}")
    raw_val = parts[2].lstrip("$").rstrip("%") if len(parts) > 2 else ""
    try:
        val = float(raw_val) if raw_val else 0.0
    except ValueError:
        raise ValueError(f"value must be a number (got {parts[2]!r}): {line!r}")
    if kind != "bogo" and val <= 0:
        raise ValueError(f"{kind} needs a value above 0: {line!r}")
    cat = (parts[3].lower() if len(parts) > 3 and parts[3] else "other")
    if cat not in CATEGORIES:
        raise ValueError(f"category must be one of {', '.join(CATEGORIES)} (got {cat!r}): {line!r}")
    return {"name": parts[0], "deal_type": kind,
            "price": val if kind == "fixed_price" else None,
            "amount": val if kind in ("dollars_off", "percent_off") else None,
            "category": cat, "normalized_item": parts[4] if len(parts) > 4 else ""}


def format_deal_line(d):
    t = d.get("deal_type") or "fixed_price"
    val = d.get("price") if t == "fixed_price" else d.get("amount")
    return " | ".join([str(d.get("name") or ""), KIND_SHORT.get(t, "fixed"),
                       "" if val in (None, 0) else f"{val:g}", d.get("category") or "other",
                       d.get("normalized_item") or ""]).rstrip(" |")


def parse_clock(s):
    m = re.fullmatch(r"\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*", (s or "").lower())
    if not m:
        raise ValueError(f"can't read the time {s!r}")
    h, mi, ap = int(m.group(1)), int(m.group(2) or 0), m.group(3)
    if ap is None and m.group(2) is None and h <= 12:
        raise ValueError(f"{s!r} is ambiguous: write 4pm or 16:00")
    if ap:
        if not 1 <= h <= 12:
            raise ValueError(f"bad hour in {s!r}")
        h = h % 12 + (12 if ap == "pm" else 0)
    if h > 24 or mi > 59:
        raise ValueError(f"bad time {s!r}")
    return f"{h:02d}:{mi:02d}"


def parse_days(s):
    s = (s or "").lower().strip()
    if s in ("daily", "everyday", "every day", "all", "7"):
        return list(DAYS)
    out = set()
    for tok in re.split(r"[,&/\s]+", s):
        if not tok:
            continue
        if "-" in tok:
            a, b = tok.split("-", 1)
            ia, ib = _day_idx(a), _day_idx(b)
            i = ia
            while True:
                out.add(DAYS[i])
                if i == ib:
                    break
                i = (i + 1) % 7
        else:
            out.add(DAYS[_day_idx(tok)])
    if not out:
        raise ValueError(f"no days in {s!r}")
    return [d for d in DAYS if d in out]


def _day_idx(tok):
    t = tok.strip().lower()[:3]
    if t not in DAYS:
        raise ValueError(f"unknown day {tok!r}")
    return DAYS.index(t)


_WIN_RE = re.compile(r"^(?P<days>[a-z ,&/\-]+?)\s+(?P<s>\d[\w:]*)\s*(?:-|to)\s*(?P<e>\d[\w:]*)\s*$", re.I)


def parse_window_line(line):
    """'mon-fri 4pm-6pm' or 'mon,tue 22:00-00:00' -> {days, start, end}."""
    m = _WIN_RE.match(line.strip())
    if not m:
        raise ValueError(f"write a window like 'mon-fri 4pm-6pm' or 'sat,sun 12:00-15:00': {line!r}")
    return {"days": parse_days(m.group("days")), "start": parse_clock(m.group("s")), "end": parse_clock(m.group("e"))}


def format_window_line(w):
    days = ",".join(w.get("days") or [])
    return f"{days} {w.get('start') or '?'}-{w.get('end') or '?'}".strip()


# ── scoring primitives (pure) ────────────────────────────────────────────────────────────────
def _mins(s):
    m = re.fullmatch(r"\s*(\d{1,2}):(\d{2})\s*", s or "")
    if not m:
        return None
    h, mi = int(m.group(1)), int(m.group(2))
    return h * 60 + mi if h <= 24 and mi <= 59 else None


def window_slots(windows):
    """Every (day, 15-minute slot) covered. A window past midnight spills into the next day."""
    slots = set()
    for w in windows or []:
        s, e = _mins(w.get("start")), _mins(w.get("end"))
        days = [d for d in (w.get("days") or []) if d in DAYS]
        if s is None or e is None or not days:
            continue
        if e <= s:
            e += 1440
        for d in days:
            i = DAYS.index(d)
            for t in range(s, e, SLOT_MIN):
                slots.add(((i + t // 1440) % 7, (t % 1440) // SLOT_MIN))
    return slots


def jaccard(a, b):
    if not a and not b:
        return 1.0
    return len(a & b) / len(a | b)


def window_signature(windows):
    sig = set()
    for w in windows or []:
        s, e = _mins(w.get("start")), _mins(w.get("end"))
        days = frozenset(d for d in (w.get("days") or []) if d in DAYS)
        if days and s is not None and e is not None:
            sig.add((days, s, e))
    return sig


def _name_key(s):
    return " ".join(re.findall(r"[a-z0-9]+", (s or "").lower()))


def name_sim(a, b):
    ka, kb = _name_key(a), _name_key(b)
    if not ka or not kb:
        return 0.0
    r = difflib.SequenceMatcher(None, ka, kb).ratio()
    ta, tb = set(ka.split()), set(kb.split())
    if (ta <= tb or tb <= ta) and any(len(t) >= 3 for t in (ta & tb)):
        r = max(r, 0.8)
    return r


def _value(d):
    return d.get("price") if d.get("deal_type") == "fixed_price" else d.get("amount")


def match_deals(gold, pred):
    """Greedy best-name matching. -> counts for one bar. Pred deals with no gold partner are false
    positives: a validated-but-wrong deal and a real-but-unlabeled one look the same, so label fully."""
    pairs = sorted(((name_sim(g["name"], p["name"]), gi, pi)
                    for gi, g in enumerate(gold) for pi, p in enumerate(pred)), reverse=True)
    ug, up, matched = set(), set(), []
    for sim, gi, pi in pairs:
        if sim < NAME_MATCH:
            break
        if gi in ug or pi in up:
            continue
        ug.add(gi)
        up.add(pi)
        matched.append((gold[gi], pred[pi]))
    c = collections.Counter(tp=len(matched), fp=len(pred) - len(matched), fn=len(gold) - len(matched))
    for g, p in matched:
        type_ok = g.get("deal_type") == p.get("deal_type")
        if g.get("deal_type") == "bogo":
            value_ok = True
        else:
            gv, pv = _value(g), _value(p)
            value_ok = gv is not None and pv is not None and abs(float(gv) - float(pv)) < 0.011
        c["type_ok"] += type_ok
        c["value_ok"] += value_ok
        c["full_ok"] += bool(type_ok and value_ok)
        c["cat_ok"] += (g.get("category") or "other") == (p.get("category") or "other")
        if g.get("normalized_item"):
            c["norm_n"] += 1
            c["norm_ok"] += _name_key(g["normalized_item"]) == _name_key(p.get("normalized_item"))
    return c


def prf(tp, fp, fn):
    p = tp / (tp + fp) if tp + fp else None
    r = tp / (tp + fn) if tp + fn else None
    f = 2 * p * r / (p + r) if p and r else (0.0 if p is not None and r is not None else None)
    return p, r, f


def wilson(k, n, z=1.96):
    if n == 0:
        return None
    p = k / n
    den = 1 + z * z / n
    centre = (p + z * z / (2 * n)) / den
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den
    return max(0.0, centre - half), min(1.0, centre + half)


def pct(x, nd=0):
    return "n/a" if x is None else f"{x * 100:.{nd}f}%"


def percentile(vals, q):
    if not vals:
        return None
    v = sorted(vals)
    return v[min(len(v) - 1, max(0, math.ceil(q * len(v)) - 1))]


# ── models ───────────────────────────────────────────────────────────────────────────────────
class ModelError(Exception):
    pass


STUBS = {}     # name -> fn(system, user, schema) -> dict. Used only by --self-test.


def load_specs(path=MODELS_FILE):
    specs = (read_json(path, {}) or {}).get("models") or []
    for s in specs:
        check_spec(s)
    return specs


def check_spec(spec):
    prov = (spec.get("provider") or "").lower()
    if prov not in ALLOWED_PROVIDERS:
        raise ModelError(f"model {spec.get('name')!r}: provider {prov!r} is not allowed here "
                         f"(use ollama or openai-compatible; Anthropic is excluded on purpose)")
    host = (urlparse(spec.get("base_url") or "").hostname or "").lower()
    if "anthropic" in host:
        raise ModelError(f"model {spec.get('name')!r}: Anthropic endpoints are excluded from the bake-off")
    if not spec.get("name"):
        raise ModelError("every model needs a name")


def ollama_host(spec):
    return (spec.get("host") or os.environ.get("OLLAMA_HOST") or "http://localhost:11434").rstrip("/")


def model_ready(spec):
    """(ok, why_not). Cheap: no model call."""
    prov = spec["provider"]
    if prov == "stub":
        return True, ""
    if prov == "ollama":
        import requests
        try:
            tags = requests.get(ollama_host(spec) + "/api/tags", timeout=5).json().get("models", [])
        except Exception as e:
            return False, f"Ollama not reachable at {ollama_host(spec)} ({type(e).__name__})"
        want = spec["model"]
        names = [m.get("name", "") for m in tags]
        if not any(n == want or n.startswith(want + ":") or (":" not in want and n.split(":")[0] == want) for n in names):
            return False, f"not pulled. Run: ollama pull {want}"
        return True, ""
    env = spec.get("api_key_env")
    if env and not os.environ.get(env):
        return False, f"environment variable {env} is not set"
    if not spec.get("base_url") or not spec.get("model"):
        return False, "base_url and model are required"
    return True, ""


def call_model(spec, system, user, schema, max_tokens):
    """One structured completion. -> (data dict, {'in','out'}, seconds). Raises ModelError."""
    prov = spec["provider"]
    t0 = time.time()
    try:
        if prov == "stub":
            data = STUBS[spec["stub"]](system, user, schema)
            usage = {"in": (len(system) + len(user)) // 4, "out": max(1, len(json.dumps(data)) // 4)}
        elif prov == "ollama":
            data, usage = _call_ollama(spec, system, user, schema, max_tokens)
        else:
            data, usage = _call_openai(spec, system, user, schema, max_tokens)
    except ModelError:
        raise
    except Exception as e:
        raise ModelError(f"{type(e).__name__}: {e}"[:300])
    return data, usage, time.time() - t0


def _call_ollama(spec, system, user, schema, max_tokens):
    import requests
    r = requests.post(ollama_host(spec) + "/api/chat", timeout=spec.get("timeout", 600), json={
        "model": spec["model"],
        "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
        "stream": False, "format": schema,
        "options": {"temperature": 0, "num_predict": spec.get("max_output_tokens", max_tokens),
                    "num_ctx": int(spec.get("num_ctx", os.environ.get("OLLAMA_NUM_CTX", 8192)))},
    })
    r.raise_for_status()
    j = r.json()
    if j.get("done_reason") == "length":
        raise ModelError("output hit the token limit (JSON cut off)")
    try:
        data = json.loads(j["message"]["content"])
    except Exception:
        raise ModelError("model did not return valid JSON")
    return data, {"in": j.get("prompt_eval_count", 0), "out": j.get("eval_count", 0)}


def _call_openai(spec, system, user, schema, max_tokens):
    import requests
    key = os.environ.get(spec.get("api_key_env") or "", "") or "not-needed"
    body = {"model": spec["model"], "messages": [{"role": "system", "content": system},
                                                  {"role": "user", "content": user}]}
    temp = spec.get("temperature", 0)
    if temp is not None:
        body["temperature"] = temp
    body[spec.get("token_param", "max_tokens")] = spec.get("max_output_tokens", max_tokens)
    if spec.get("json_mode", "schema") == "schema":
        body["response_format"] = {"type": "json_schema",
                                   "json_schema": {"name": "result", "schema": schema, "strict": True}}
    else:
        body["response_format"] = {"type": "json_object"}
        body["messages"][0]["content"] += "\n\nReply with JSON matching this schema:\n" + json.dumps(schema)
    last = None
    for attempt in range(3):
        resp = requests.post(spec["base_url"].rstrip("/") + "/chat/completions", timeout=spec.get("timeout", 300),
                             headers={"Authorization": f"Bearer {key}"}, json=body)
        if resp.status_code in (429, 500, 502, 503, 504):
            last = f"HTTP {resp.status_code}"
            time.sleep(2 * 2 ** attempt)
            continue
        if resp.status_code >= 400:
            raise ModelError(f"HTTP {resp.status_code}: {resp.text[:200]}")
        j = resp.json()
        ch = (j.get("choices") or [{}])[0]
        if ch.get("finish_reason") == "length":
            raise ModelError("output hit the token limit (JSON cut off); raise max_output_tokens")
        try:
            data = json.loads(ch["message"]["content"])
        except Exception:
            raise ModelError("model did not return valid JSON")
        u = j.get("usage") or {}
        return data, {"in": u.get("prompt_tokens", 0), "out": u.get("completion_tokens", 0)}
    raise ModelError(f"gave up after 3 tries ({last})")


def spec_fingerprint(spec):
    keys = ("provider", "model", "base_url", "temperature", "json_mode", "num_ctx", "stub", "token_param")
    return {k: spec.get(k) for k in keys}


def cached_call(spec, task, system, user, schema, max_tokens, cache_dir, refresh=False):
    """Cache by (model settings, task, exact prompt). Only successes are cached, so a timeout re-tries."""
    key = hashlib.sha1(json.dumps([spec_fingerprint(spec), task, system, user, schema, max_tokens],
                                  sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()
    path = os.path.join(cache_dir, re.sub(r"[^A-Za-z0-9_.-]", "_", spec["name"]), key + ".json")
    if not refresh:
        hit = read_json(path)
        if hit is not None:
            hit["cached"] = True
            return hit
    data, usage, sec = call_model(spec, system, user, schema, max_tokens)
    r = {"data": data, "in": usage["in"], "out": usage["out"], "sec": round(sec, 3)}
    write_atomic(path, json.dumps(r, ensure_ascii=False))
    r["cached"] = False
    return r


# ── the three tasks (they reuse the production prompts and validators) ───────────────────────
def _acc():
    return {"in": 0, "out": 0, "sec": 0.0, "calls": 0, "cached": 0}


def _acc_add(a, r):
    a["in"] += r.get("in", 0)
    a["out"] += r.get("out", 0)
    a["sec"] = round(a["sec"] + r.get("sec", 0.0), 3)
    a["calls"] += 1
    a["cached"] += 1 if r.get("cached") else 0


def _err(e):
    return f"{type(e).__name__}: {e}"[:200]


def task_source(spec, entry, ctx):
    import pass1_llm
    home = entry.get("home_text") or ""
    if not home.strip():
        return {"skipped": "no_homepage_text"}
    acc = _acc()
    cands = pass1_llm.build_candidates(entry.get("home_links") or [])
    bar = {"Name": entry["bar_name"], "Website": entry.get("website")}
    system, user = pass1_llm.find_source_messages(bar, home, cands, [])   # no few-shot: same footing for all
    try:
        r = ctx["call"](spec, "source", system, user, pass1_llm.SOURCE_SCHEMA, 2048)
        _acc_add(acc, r)
        dec = r["data"]
        stype, surl, on_home = pass1_llm.resolve_source(dec, cands, entry.get("website") or "")
        return dict(acc, has_hh=bool(dec.get("has_happy_hour")), source_url=surl, source_type=stype,
                    on_homepage=on_home, error=None)
    except Exception as e:
        return dict(acc, has_hh=False, source_url="", source_type="none", on_homepage=False, error=_err(e))


def task_windows(spec, entry, ctx):
    import pass1_llm
    text = entry.get("text") or ""
    if not text.strip():
        return {"skipped": "no_text"}
    acc = _acc()
    system, user = pass1_llm.extract_messages(text)
    try:
        r = ctx["call"](spec, "windows", system, user, pass1_llm.TIME_SCHEMA, 2048)
        _acc_add(acc, r)
        ext = r["data"]
        wins = pass1_llm.windows_to_fields(ext)["hh_windows"]
        return dict(acc, is_hh=bool(ext.get("is_happy_hour")), windows=wins, error=None)
    except Exception as e:
        return dict(acc, is_hh=False, windows=[], error=_err(e))


def _hint(entry):
    import pass2_extract
    return pass2_extract._schedule_hint({"hh_times_raw": entry.get("hh_hint") or "",
                                         "hh_windows": entry.get("db_windows") or []})


def task_deals(spec, entry, ctx):
    import hh_deals
    import hh_section
    import llm_extract
    text = entry.get("text") or ""
    hint = _hint(entry)
    sec = hh_section.isolate(text, source_url=entry.get("source_url") or "",
                             source_type=entry.get("source_type") or "", hh_times_raw=entry.get("hh_hint") or "")
    if sec["scope"] == "none":
        return {"skipped": "no_section", "scope": "none", "reason": sec["reason"]}
    acc = _acc()

    def complete(system, user, schema, max_tokens=2048):
        r = ctx["call"](spec, "deals", system, user, schema, max_tokens)
        _acc_add(acc, r)
        return r["data"]

    try:
        raw = llm_extract.extract_deals(sec["text"], entry["bar_name"], hint, complete=complete)
        kept, dropped = hh_deals.validate(raw, sec["text"])
        deals = hh_deals.canonicalize(kept, ctx["norm"])           # exactly what production would store
        out = [{k: d.get(k) for k in ("name", "deal_type", "price", "amount", "applies_to", "category",
                                      "normalized_item", "note", "needs_review")} for d in deals]
        return dict(acc, scope=sec["scope"], raw_n=len(raw), dropped=[list(x) for x in dropped], deals=out, error=None)
    except Exception as e:
        return dict(acc, scope=sec["scope"], raw_n=0, dropped=[], deals=[], error=_err(e))


TASK_FNS = {"source": task_source, "windows": task_windows, "deals": task_deals}


def make_ctx(cache_dir, refresh=False, recorder=None):
    """recorder: when set, calls are only recorded (for --dry-run) and return an empty answer."""
    from drink_normalizer import DrinkNormalizer

    def call(spec, task, system, user, schema, max_tokens):
        if recorder is not None:
            hit = _cache_peek(spec, task, system, user, schema, max_tokens, cache_dir)
            recorder.append({"task": task, "chars": len(system) + len(user), "cached": hit,
                             "max_tokens": max_tokens})
            data = {"deals": []} if "deals" in (schema.get("properties") or {}) else \
                {"has_happy_hour": False, "on_homepage": False, "chosen_index": -1, "guessed_path": "",
                 "source_type": "none", "confidence": 0, "reason": ""} if "chosen_index" in schema["properties"] else \
                {"is_happy_hour": False, "windows": [], "raw": "", "confidence": 0, "notes": ""}
            return {"data": data, "in": 0, "out": 0, "sec": 0.0, "cached": hit}
        return cached_call(spec, task, system, user, schema, max_tokens, cache_dir, refresh)

    return {"call": call, "norm": DrinkNormalizer()}


def _cache_peek(spec, task, system, user, schema, max_tokens, cache_dir):
    key = hashlib.sha1(json.dumps([spec_fingerprint(spec), task, system, user, schema, max_tokens],
                                  sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()
    return os.path.exists(os.path.join(cache_dir, re.sub(r"[^A-Za-z0-9_.-]", "_", spec["name"]), key + ".json"))


# ── scoring a model's saved predictions ──────────────────────────────────────────────────────
def _norm_url(u):
    u = re.sub(r"^https?://(www\.)?", "", (u or "").strip().lower())
    return u.rstrip("/")


def score_model(preds, gold, sample, population=None):
    """preds: {id: {task: result}}.  gold/sample: {id: record}.  -> flat metrics dict."""
    m = collections.OrderedDict()
    verified = {i: g for i, g in gold.items() if g.get("verified") and i in sample}

    # verdicts: does this bar have a happy hour?
    for label, task, key, input_gate in (("disc", "source", "has_hh", False), ("read", "windows", "is_hh", True)):
        tp = fp = fn = tn = n = 0
        link_hit = link_n = 0
        for i, g in verified.items():
            p = (preds.get(i) or {}).get(task)
            if not p or p.get("skipped"):
                continue
            if input_gate and g["has_happy_hour"] and not g.get("input_ok", True):
                continue                                   # the page never showed it: not the model's fault
            n += 1
            guess = bool(p.get(key)) and not p.get("error")
            if g["has_happy_hour"]:
                tp += guess
                fn += not guess
            else:
                fp += guess
                tn += not guess
            if task == "source" and g["has_happy_hour"] and g.get("source_url"):
                link_n += 1
                link_hit += _norm_url(p.get("source_url")) == _norm_url(g["source_url"])
        pr, rc, f1 = prf(tp, fp, fn)
        m[f"{label}_n"] = n
        m[f"{label}_precision"], m[f"{label}_recall"], m[f"{label}_f1"] = pr, rc, f1
        m[f"{label}_accuracy"] = (tp + tn) / n if n else None
        if task == "source":
            m["disc_link_hit"] = link_hit / link_n if link_n else None
            m["disc_link_n"] = link_n

    # windows
    jac, exact, wn = [], 0, 0
    for i, g in verified.items():
        p = (preds.get(i) or {}).get("windows")
        if not (g["has_happy_hour"] and g.get("input_ok", True)) or not p or p.get("skipped"):
            continue
        wn += 1
        pw = [] if p.get("error") else p.get("windows")
        jac.append(jaccard(window_slots(g.get("windows")), window_slots(pw)))
        exact += window_signature(g.get("windows")) == window_signature(pw)
    m["win_n"] = wn
    m["win_overlap"] = sum(jac) / len(jac) if jac else None
    m["win_exact"] = exact / wn if wn else None

    # deals
    tot = collections.Counter()
    bars = 0
    for i, g in verified.items():
        p = (preds.get(i) or {}).get("deals")
        if not (g.get("deals_labeled") and g["has_happy_hour"] and g.get("input_ok", True)):
            continue
        bars += 1
        pd = [] if (not p or p.get("skipped") or p.get("error")) else p.get("deals") or []
        tot.update(match_deals(g.get("deals") or [], pd))
    pr, rc, f1 = prf(tot["tp"], tot["fp"], tot["fn"])
    m["deal_bars"] = bars
    m["deal_gold_n"] = tot["tp"] + tot["fn"]
    m["deal_precision"], m["deal_recall"], m["deal_f1"] = pr, rc, f1
    gold_n = tot["tp"] + tot["fn"]
    m["deal_fully_correct_recall"] = tot["full_ok"] / gold_n if gold_n else None
    # Strict: a deal only counts when its name, TYPE and PRICE are all right. For search-by-price a wrong
    # price is worse than a missing deal, so this is the headline number, not plain F1.
    m["deal_strict_precision"], _, m["deal_strict_f1"] = prf(tot["full_ok"], tot["tp"] + tot["fp"] - tot["full_ok"],
                                                             gold_n - tot["full_ok"])
    m["deal_type_acc"] = tot["type_ok"] / tot["tp"] if tot["tp"] else None
    m["deal_value_acc"] = tot["value_ok"] / tot["tp"] if tot["tp"] else None
    m["deal_category_acc"] = tot["cat_ok"] / tot["tp"] if tot["tp"] else None
    m["deal_normalized_acc"] = tot["norm_ok"] / tot["norm_n"] if tot["norm_n"] else None

    # safety + reliability + speed (over every task that ran, labeled or not)
    raw_n = grounded_drop = other_drop = 0
    ran = errs = 0
    secs, per_bar = [], collections.defaultdict(lambda: {"in": 0, "out": 0, "sec": 0.0})
    for i, ptasks in preds.items():
        if i not in sample:
            continue
        for task, p in (ptasks or {}).items():
            if not p or p.get("skipped"):
                continue
            ran += 1
            errs += bool(p.get("error"))
            if task == "deals":
                raw_n += p.get("raw_n", 0)
                for _, why in p.get("dropped") or []:
                    if why in ("name_not_in_text", "number_not_in_text"):
                        grounded_drop += 1
                    else:
                        other_drop += 1
            if p.get("calls"):
                secs.append(p["sec"] / p["calls"])
            per_bar[i]["in"] += p.get("in", 0)
            per_bar[i]["out"] += p.get("out", 0)
            per_bar[i]["sec"] += p.get("sec", 0.0)
    m["tasks_run"] = ran
    m["error_rate"] = errs / ran if ran else None
    m["hallucination_rate"] = grounded_drop / raw_n if raw_n else None
    m["other_dropped_rate"] = other_drop / raw_n if raw_n else None
    m["sec_per_call_p50"] = percentile(secs, 0.5)
    m["sec_per_call_p95"] = percentile(secs, 0.95)

    # projection to the whole database, weighted by how many bars each stratum really has
    strata = collections.defaultdict(list)
    for i, v in per_bar.items():
        strata[sample[i].get("stratum") or "?"].append(v)
    pop = population or {}
    tin = tout = tsec = 0.0
    covered = 0
    for s, rows in strata.items():
        n_pop = pop.get(s, len(rows))
        tin += n_pop * sum(r["in"] for r in rows) / len(rows)
        tout += n_pop * sum(r["out"] for r in rows) / len(rows)
        tsec += n_pop * sum(r["sec"] for r in rows) / len(rows)
        covered += n_pop
    m["proj_bars"] = covered
    m["proj_in_tokens"], m["proj_out_tokens"] = tin, tout
    m["proj_hours"] = tsec / 3600 if per_bar else None
    return m


def project_cost(m, spec):
    pi, po = spec.get("price_in"), spec.get("price_out")
    if pi is None or po is None or not m.get("proj_bars"):
        return None
    return m["proj_in_tokens"] / 1e6 * pi + m["proj_out_tokens"] / 1e6 * po


def ceiling_table(sample_rows, gold, population):
    """Independent of any model: how many bars really have a happy hour, by stratum, with a 95% interval."""
    rows = []
    by = collections.defaultdict(list)
    for e in sample_rows:
        g = gold.get(e["id"])
        if g and g.get("verified"):
            by[e.get("stratum") or "?"].append(g["has_happy_hour"])
    for s in sorted(set(list(by) + list(population or {}))):
        vals = by.get(s, [])
        k, n = sum(vals), len(vals)
        ci = wilson(k, n)
        pop = (population or {}).get(s)
        rows.append({"stratum": s, "population": pop, "labeled": n, "has_hh": k,
                     "share": k / n if n else None, "lo": ci[0] if ci else None, "hi": ci[1] if ci else None,
                     "est": round(pop * k / n) if (pop and n) else None,
                     "est_lo": round(pop * ci[0]) if (pop and ci) else None,
                     "est_hi": round(pop * ci[1]) if (pop and ci) else None})
    return rows


# ── report ───────────────────────────────────────────────────────────────────────────────────
METRIC_ROWS = [
    ("Finding the happy hour (pass 1: homepage + links)", None, None),
    ("verdict F1", "disc_f1", "pct"), ("verdict precision", "disc_precision", "pct"),
    ("verdict recall", "disc_recall", "pct"), ("picked the right link", "disc_link_hit", "pct"),
    ("bars scored", "disc_n", "int"),
    ("Reading the page (pass 1: is it a happy hour, what hours)", None, None),
    ("verdict F1", "read_f1", "pct"), ("days+hours overlap", "win_overlap", "pct"),
    ("windows exactly right", "win_exact", "pct"), ("bars scored", "win_n", "int"),
    ("Deals (pass 2: item, price, type)", None, None),
    ("HEADLINE: deal F1, strict (name, type AND price right)", "deal_strict_f1", "pct"),
    ("strict precision (of deals shown, how many fully right)", "deal_strict_precision", "pct"),
    ("strict recall (of real deals, how many fully right)", "deal_fully_correct_recall", "pct"),
    ("deal F1, loose (name found, price may be wrong)", "deal_f1", "pct"),
    ("deal precision, loose", "deal_precision", "pct"), ("deal recall, loose", "deal_recall", "pct"),
    ("price correct (of matched)", "deal_value_acc", "pct"), ("deal type correct (of matched)", "deal_type_acc", "pct"),
    ("category correct (of matched)", "deal_category_acc", "pct"),
    ("drink type correct (of matched)", "deal_normalized_acc", "pct"),
    ("gold deals", "deal_gold_n", "int"),
    ("Trust and reliability", None, None),
    ("invented deals caught by validation", "hallucination_rate", "pct"),
    ("calls that failed (bad JSON, timeout, error)", "error_rate", "pct"),
    ("Speed and cost (projected to the whole database)", None, None),
    ("seconds per call, median", "sec_per_call_p50", "sec"), ("seconds per call, p95", "sec_per_call_p95", "sec"),
    ("hours for a full sweep", "proj_hours", "hrs"), ("input tokens, full sweep", "proj_in_tokens", "tok"),
    ("output tokens, full sweep", "proj_out_tokens", "tok"), ("cost of a full sweep", "_cost", "usd"),
]


def fmt(v, kind):
    if v is None:
        return "n/a"
    if kind == "pct":
        return pct(v)
    if kind == "int":
        return f"{int(v)}"
    if kind == "sec":
        return f"{v:.1f}s"
    if kind == "hrs":
        return f"{v:.1f} h"
    if kind == "tok":
        return f"{v / 1e6:.1f}M" if v >= 1e6 else f"{v / 1e3:.0f}k"
    if kind == "usd":
        return "$0 (local)" if v == 0 else f"${v:,.2f}"
    return str(v)


def build_report(results, specs_by_name, sample_rows, gold, population, today):
    """results: {model: metrics}. -> (summary_md, csv_rows)."""
    names = list(results)
    verified = [g for g in gold.values() if g.get("verified")]
    lines = [f"# Bake-off results, {today}", ""]
    lines.append(f"Sample: {len(sample_rows)} bars. Checked by hand: {len(verified)}. "
                 f"With deals labeled: {sum(1 for g in verified if g.get('deals_labeled'))}. "
                 f"Models: {', '.join(names) or '(none)'}.")
    lines += ["", "The sample deliberately over-represents bars that DO have a happy hour, so read the scoreboard "
              "as model against model, not as the real hit rate. The ceiling table below is the real-rate estimate.", ""]

    lines += ["## How many bars really have a happy hour (independent of any model)", "",
              "| group in the database | bars in DB | labeled | have one | share (95% range) | estimate for the whole group |",
              "|---|---|---|---|---|---|"]
    for r in ceiling_table(sample_rows, gold, population):
        share = "n/a" if r["share"] is None else f"{pct(r['share'])} ({pct(r['lo'])} to {pct(r['hi'])})"
        est = "n/a" if r["est"] is None else f"about {r['est']} ({r['est_lo']} to {r['est_hi']})"
        lines.append(f"| {r['stratum']} | {r['population'] if r['population'] is not None else '?'} | "
                     f"{r['labeled']} | {r['has_hh']} | {share} | {est} |")
    lines += ["", "A small labeled count gives a wide range. Label more bars in the group you care most about "
              "(`no_happy_hour`) to tighten it.", ""]

    if names:
        lines += ["## Scoreboard", "", "| | " + " | ".join(names) + " |", "|---|" + "---|" * len(names)]
        for label, key, kind in METRIC_ROWS:
            if key is None:
                lines.append(f"| **{label}** |" + " |" * len(names))
                continue
            cells = []
            for n in names:
                m = results[n]
                v = project_cost(m, specs_by_name.get(n, {})) if key == "_cost" else m.get(key)
                cells.append(fmt(v, kind))
            lines.append(f"| {label} | " + " | ".join(cells) + " |")
        lines += ["", "Notes:",
                  "- A bar whose captured page never shows the happy hour (you unticked 'page shows it') is left out of "
                  "reading scores. That is a fetch problem, not a model problem.",
                  "- A failed call counts as a miss for that bar. 'calls that failed' shows how often.",
                  "- Projections weight each group by its real size in the database. Prices come from bakeoff_models.json; "
                  "n/a means the price is not set.",
                  "- Local speed is for THIS laptop. Hosted speed depends on rate limits and load."]
    rows = []
    for n in names:
        for label, key, kind in METRIC_ROWS:
            if key is None:
                continue
            v = project_cost(results[n], specs_by_name.get(n, {})) if key == "_cost" else results[n].get(key)
            rows.append({"model": n, "metric": key, "value": "" if v is None else v})
    return "\n".join(lines) + "\n", rows


def build_diffs(model, preds, gold, sample):
    out = [f"# {model}: where it differs from your labels", ""]
    for i, g in gold.items():
        if not g.get("verified") or i not in sample:
            continue
        p = preds.get(i) or {}
        notes = []
        s = p.get("source")
        if s and not s.get("skipped") and (bool(s.get("has_hh")) != g["has_happy_hour"] or s.get("error")):
            notes.append(f"- discovery: said {'yes' if s.get('has_hh') else 'no'}, truth {'yes' if g['has_happy_hour'] else 'no'}"
                         + (f" ({s['error']})" if s.get("error") else ""))
        w = p.get("windows")
        if w and not w.get("skipped") and not g["has_happy_hour"] and w.get("is_hh"):
            notes.append("- reading the page: called it a happy hour, truth is none"
                         + ("; windows said " + "; ".join(format_window_line(x) for x in w.get("windows") or []) if w.get("windows") else ""))
        if w and not w.get("skipped") and g["has_happy_hour"] and g.get("input_ok", True):
            if w.get("error") or window_signature(w.get("windows")) != window_signature(g.get("windows")):
                notes.append("- windows: said " + ("; ".join(format_window_line(x) for x in w.get("windows") or []) or "(none)")
                             + " | truth " + ("; ".join(format_window_line(x) for x in g.get("windows") or []) or "(none)")
                             + (f" ({w['error']})" if w.get("error") else ""))
        d = p.get("deals")
        if g.get("deals_labeled") and g["has_happy_hour"] and d is not None:
            pd = [] if d.get("skipped") or d.get("error") else d.get("deals") or []
            gd = g.get("deals") or []
            pairs = sorted(((name_sim(a["name"], b["name"]), x, y) for x, a in enumerate(gd) for y, b in enumerate(pd)), reverse=True)
            ug, up = set(), set()
            for sim, x, y in pairs:
                if sim < NAME_MATCH:
                    break
                if x in ug or y in up:
                    continue
                ug.add(x)
                up.add(y)
                c = match_deals([gd[x]], [pd[y]])
                if not c["full_ok"]:
                    notes.append(f"- wrong deal: said `{format_deal_line(pd[y])}` | truth `{format_deal_line(gd[x])}`")
            notes += [f"- missed: `{format_deal_line(gd[x])}`" for x in range(len(gd)) if x not in ug]
            notes += [f"- extra: `{format_deal_line(pd[y])}`" for y in range(len(pd)) if y not in up]
            if d.get("error"):
                notes.append(f"- deals call failed: {d['error']}")
        if notes:
            out += [f"## {sample[i]['bar_name']}", *notes, ""]
    return "\n".join(out) + "\n"


# ── commands ─────────────────────────────────────────────────────────────────────────────────
def _parse_quotas(s):
    q = {}
    for part in (s or "").split(","):
        if part.strip():
            k, v = part.split("=")
            q[k.strip()] = int(v)
    return q


def fetch_homepage(url, timeout=15):
    import requests
    from bs4 import BeautifulSoup
    from pass1_llm import PROBE_UA
    r = requests.get(url, timeout=timeout, headers={"User-Agent": PROBE_UA}, allow_redirects=True)
    soup = BeautifulSoup(r.text, "html.parser")
    links = [{"text": a.get_text(" ", strip=True), "href": urljoin(r.url, a["href"])}
             for a in soup.find_all("a", href=True)]
    for t in soup(["script", "style", "noscript"]):
        t.decompose()
    text = re.sub(r"\n\s*\n+", "\n", soup.get_text("\n", strip=True))
    return text, links


def cmd_sample(args):
    import random
    if os.path.exists(P("sample.jsonl")) and not args.force:
        sys.exit(f"{P('sample.jsonl')} already exists. The whole point is a FIXED sample; "
                 f"use --force only if you accept re-labeling.")
    try:
        from db import get_db
        db = get_db()
        docs = list(db.happy_hours.find({}, {"bar_name": 1, "website": 1, "source_url": 1, "source_type": 1,
                                             "status": 1, "menu_text": 1, "hh_times_raw": 1, "hh_windows": 1}))
    except Exception as e:
        sys.exit(f"Can't read Mongo: {e}\nSet MONGODB_URI to the Railway value for this session "
                 f"(the one in .env is stale). This command only reads.")
    docs = [d for d in docs if d.get("bar_name")]
    if args.neighborhood:
        import pass1_llm
        geoms = pass1_llm.load_neighborhood(args.neighborhood)
        inside = {str(b.get("Name") or "").lower() for b in db.bars.find(
            {"Latitude": {"$exists": True, "$ne": None}}, {"Name": 1, "Latitude": 1, "Longitude": 1})
            if pass1_llm.bar_in_geoms(b, geoms)}
        docs = [d for d in docs if d["bar_name"].lower() in inside]
    population = collections.Counter(d.get("status") or "?" for d in docs)
    quotas = dict(DEFAULT_QUOTAS)
    if args.n:
        scale = args.n / sum(DEFAULT_QUOTAS.values())
        quotas = {k: max(1, round(v * scale)) for k, v in DEFAULT_QUOTAS.items()}
    quotas.update(_parse_quotas(args.quota))
    rng = random.Random(args.seed)
    chosen = []
    for status, q in quotas.items():
        pool = [d for d in docs if (d.get("status") or "?") == status]
        rng.shuffle(pool)
        chosen += pool[:q]
    rng.shuffle(chosen)
    items_by_bar = collections.defaultdict(list)
    for it in db.happy_hour_items.find({"bar_name": {"$in": [d["bar_name"] for d in chosen]}}):
        items_by_bar[it["bar_name"]].append({
            "name": it.get("raw_item"), "deal_type": it.get("deal_type") or "fixed_price",
            "price": it.get("hh_price"), "amount": it.get("amount"),
            "category": it.get("category") or "other", "normalized_item": it.get("normalized_item") or ""})
    rows = []
    for k, d in enumerate(chosen, 1):
        e = {"id": slug_id(d["bar_name"]), "bar_name": d["bar_name"], "website": d.get("website") or "",
             "source_url": d.get("source_url") or "", "source_type": d.get("source_type") or "",
             "stratum": d.get("status") or "?", "text": (d.get("menu_text") or "")[:PAGE_TEXT_CAP],
             "text_source": "stored", "hh_hint": d.get("hh_times_raw") or "",
             "db_windows": d.get("hh_windows") or [], "db_items": items_by_bar.get(d["bar_name"], []),
             "home_text": "", "home_links": []}
        if args.fetch:
            print(f"[{k}/{len(chosen)}] fetching {d['bar_name'][:40]}")
            if e["website"].startswith("http"):
                try:
                    e["home_text"], e["home_links"] = fetch_homepage(e["website"])
                    e["home_text"] = e["home_text"][:HOME_TEXT_CAP]
                    e["home_links"] = e["home_links"][:200]
                except Exception as ex:
                    print(f"    homepage fetch failed: {type(ex).__name__}")
            if e["source_type"] == "pdf" and e["source_url"].startswith("http"):
                try:
                    import pdf_text
                    t = pdf_text.fetch_layout_text(e["source_url"])
                    if t and t.strip():
                        e["text"], e["text_source"] = t[:PAGE_TEXT_CAP], "pdf_layout"
                except Exception as ex:
                    print(f"    pdf fetch failed: {type(ex).__name__}")
            if not e["text"].strip() and e["home_text"].strip():
                e["text"], e["text_source"] = e["home_text"], "homepage"
        rows.append(e)
    write_jsonl(P("sample.jsonl"), rows)
    write_atomic(P("sample_meta.json"), json.dumps({"population": dict(population), "seed": args.seed,
                                                    "quotas": quotas, "drawn": datetime.date.today().isoformat()}, indent=2))
    got = collections.Counter(r["stratum"] for r in rows)
    print(f"\nWrote {len(rows)} bars to {P('sample.jsonl')}")
    print("  drawn:      " + ", ".join(f"{k} {v}" for k, v in got.items()))
    print("  database:   " + ", ".join(f"{k} {v}" for k, v in population.most_common()))
    if not args.fetch:
        print("  Tip: re-run with --fetch (and --force) to also capture homepages. Without it, bars the model "
              "said 'no happy hour' about have no text at all, so only the page-reading jobs can be scored.")
    print("Next: python bakeoff.py label")


# the labeler ------------------------------------------------------------------------------------
LABEL_HTML = r"""<!doctype html><meta charset="utf-8"><title>Bake-off labeler</title>
<style>
body{font:14px system-ui,sans-serif;margin:0;display:flex;height:100vh;color:#222}
#list{width:270px;overflow:auto;border-right:1px solid #ccc;flex:none}
#list div{padding:6px 8px;cursor:pointer;border-bottom:1px solid #eee}
#list div.sel{background:#dde8ff} #list .v{color:#0a6b2c} #list .u{color:#8a5a00}
#head{padding:6px 8px;border-bottom:1px solid #ccc;background:#f4f4f4;position:sticky;top:0}
#main{flex:1;display:flex;min-width:0}
#text{flex:1;overflow:auto;white-space:pre-wrap;padding:8px;background:#fafafa;font:12px/1.35 ui-monospace,Consolas,monospace}
#form{width:440px;overflow:auto;padding:10px;border-left:1px solid #ccc;flex:none}
textarea,input[type=text]{width:100%;box-sizing:border-box;font:12px ui-monospace,Consolas,monospace}
label{display:block;margin:6px 0 2px;font-weight:600} small{color:#555;font-weight:400}
button{padding:6px 14px;margin-top:10px} #msg{margin-left:10px}
.note{background:#fff7e0;border:1px solid #e6cf8a;padding:6px;margin:6px 0;font-size:12px}
</style>
<div id="list"></div>
<div id="main"><div id="text"></div>
<div id="form">
<div id="title" style="font-weight:700;font-size:16px"></div>
<div id="links"></div><div id="src" class="note"></div>
<label>Does this bar have a happy hour?</label>
<label style="font-weight:400"><input type="radio" name="has" value="yes"> yes</label>
<label style="font-weight:400"><input type="radio" name="has" value="no"> no</label>
<label style="font-weight:400"><input type="checkbox" id="input_ok"> the text on the left actually shows it <small>(untick if the page is thin, a menu image, or loaded by a click)</small></label>
<label>Correct happy-hour link <small>(blank if none or unknown)</small></label><input type="text" id="url">
<label>Time windows <small>one per line: <code>mon-fri 4pm-6pm</code> or <code>sat,sun 12:00-15:00</code></small></label><textarea id="windows" rows="3"></textarea>
<label style="font-weight:400"><input type="checkbox" id="deals_labeled"> I labeled ALL the deals below <small>(untick to skip deal scoring for this bar)</small></label>
<label>Deals <small>one per line: <code>name | type | value | category | drink type</code><br>
type = fixed (price), off ($ off), pct (percent; half price is 50), bogo. Example: <code>Merlot | fixed | 7 | wine | Merlot</code> and <code>All drafts | off | 1 | beer | Beer</code></small></label><textarea id="deals" rows="9"></textarea>
<label>Notes</label><input type="text" id="notes">
<label style="font-weight:400"><input type="checkbox" id="verified"> I checked this against the real site (only checked bars count)</label>
<button id="save">Save</button><span id="msg"></span>
<div class="note" id="from"></div>
</div></div>
<script>
let bars=[],idx=0;
const $=id=>document.getElementById(id);
async function load(){bars=await (await fetch('/api/bars')).json();pick(0);}
function head(){const v=bars.filter(b=>b.form.verified).length;return v+' of '+bars.length+' verified';}
function renderList(){const l=$('list');l.textContent='';const h=document.createElement('div');h.id='head';h.textContent=head();l.appendChild(h);
 bars.forEach((b,i)=>{const d=document.createElement('div');d.className=(i===idx?'sel ':'')+(b.form.verified?'v':'u');
  d.textContent=(b.form.verified?'[x] ':'[ ] ')+b.bar_name+'  ('+b.stratum+')';d.onclick=()=>pick(i);l.appendChild(d);});}
function safeLink(u,label){if(!/^https?:\/\//i.test(u||''))return null;const a=document.createElement('a');a.href=u;a.target='_blank';a.rel='noopener noreferrer';a.textContent=label;return a;}
function pick(i){idx=i;const b=bars[i],f=b.form;renderList();
 $('text').textContent=b.text||'(no captured text for this bar)';
 $('title').textContent=b.bar_name;$('links').textContent='';
 [[b.website,'website'],[b.source_url,'stored source page']].forEach(([u,l])=>{const a=safeLink(u,l);if(a){$('links').appendChild(a);$('links').appendChild(document.createTextNode('   '));}});
 $('src').textContent='stratum: '+b.stratum+'  |  text from: '+b.text_source+'  |  stored times: '+(b.hh_hint||'none');
 document.querySelectorAll('input[name=has]').forEach(r=>r.checked=(r.value===(f.has?'yes':'no')));
 $('input_ok').checked=f.input_ok;$('url').value=f.url;$('windows').value=f.windows_text;
 $('deals_labeled').checked=f.deals_labeled;$('deals').value=f.deals_text;$('notes').value=f.notes;$('verified').checked=f.verified;
 $('from').textContent=f.from==='gold'?'Showing your saved answers.':f.from==='draft'?'Prefilled from a teacher draft (a first guess by a stronger model). Check every line against the real site, correct it, then tick verified.':'Prefilled from what the database holds now (made by the current model). Check every line against the real site, do not just accept it.';
 $('msg').textContent='';}
$('save').onclick=async()=>{const b=bars[idx];const has=document.querySelector('input[name=has]:checked');
 const body={id:b.id,has:has?has.value==='yes':false,input_ok:$('input_ok').checked,url:$('url').value,windows_text:$('windows').value,
  deals_labeled:$('deals_labeled').checked,deals_text:$('deals').value,notes:$('notes').value,verified:$('verified').checked};
 const r=await fetch('/api/gold',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 const j=await r.json();
 if(!r.ok){$('msg').textContent='NOT saved: '+j.error;$('msg').style.color='#b00';return;}
 b.form=j.form;$('msg').textContent='saved';$('msg').style.color='#0a6b2c';renderList();if(body.verified&&idx<bars.length-1)pick(idx+1);};
load();
</script>"""


def form_for(entry, gold, draft=None):
    """What the labeler shows: your saved answer if there is one, else a teacher draft (if one was loaded
    with --draft), else the current DB values as a starting point. A draft is never verified."""
    rec = gold or draft
    if rec:
        return {"has": rec["has_happy_hour"], "input_ok": rec.get("input_ok", True), "url": rec.get("source_url") or "",
                "windows_text": "\n".join(format_window_line(w) for w in rec.get("windows") or []),
                "deals_labeled": bool(rec.get("deals_labeled")),
                "deals_text": "\n".join(format_deal_line(d) for d in rec.get("deals") or []),
                "notes": rec.get("notes") or "", "verified": bool(gold.get("verified")) if gold else False,
                "from": "gold" if gold else "draft"}
    return {"has": entry.get("stratum") == "found", "input_ok": bool((entry.get("text") or "").strip()),
            "url": entry.get("source_url") or "",
            "windows_text": "\n".join(format_window_line(w) for w in entry.get("db_windows") or [] if w.get("start") and w.get("end")),
            "deals_labeled": False, "deals_text": "\n".join(format_deal_line(d) for d in entry.get("db_items") or []),
            "notes": "", "verified": False, "from": "db"}


def gold_from_post(entry, body):
    """Validate what the labeler sent and turn it into a gold record. Raises ValueError with a readable message."""
    windows = [parse_window_line(ln) for ln in (body.get("windows_text") or "").splitlines() if ln.strip()]
    deals = [parse_deal_line(ln) for ln in (body.get("deals_text") or "").splitlines() if ln.strip()]
    has = bool(body.get("has"))
    if not has and (windows or deals):
        raise ValueError("you said there is no happy hour but listed windows or deals: clear them or change the answer")
    url = (body.get("url") or "").strip()
    if url and not re.match(r"^https?://", url, re.I):
        raise ValueError("the link must start with http:// or https://")
    return {"id": entry["id"], "bar_name": entry["bar_name"], "has_happy_hour": has,
            "input_ok": bool(body.get("input_ok")), "source_url": url if has else "", "windows": windows,
            "deals_labeled": bool(body.get("deals_labeled")) and has, "deals": deals,
            "notes": (body.get("notes") or "")[:500], "verified": bool(body.get("verified")),
            "labeled_at": datetime.datetime.now().strftime("%Y-%m-%dT%H:%M:%S")}


def cmd_label(args):
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    sample = read_jsonl(P("sample.jsonl"))
    if not sample:
        sys.exit("No sample yet. Run:  python bakeoff.py sample --fetch")
    by_id = {e["id"]: e for e in sample}
    lock = threading.Lock()
    port = args.port

    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def _ok_host(self):
            return (self.headers.get("Host") or "") in (f"127.0.0.1:{port}", f"localhost:{port}")

        def _send(self, code, body, ctype="application/json"):
            b = body.encode("utf-8") if isinstance(body, str) else body
            self.send_response(code)
            self.send_header("Content-Type", ctype + "; charset=utf-8")
            self.send_header("Content-Length", str(len(b)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(b)

        def do_GET(self):
            if not self._ok_host():
                return self._send(403, "{}")
            if self.path == "/":
                return self._send(200, LABEL_HTML, "text/html")
            if self.path == "/api/bars":
                with lock:
                    gold = {g["id"]: g for g in read_jsonl(P("gold.jsonl"))}
                    drafts = {}
                    if args.draft:
                        dpath = args.draft if os.path.isabs(args.draft) else P(args.draft)
                        drafts = {d["id"]: d for d in read_jsonl(dpath)}
                    out = [{"id": e["id"], "bar_name": e["bar_name"], "website": e["website"], "source_url": e["source_url"],
                            "stratum": e["stratum"], "text": e.get("text") or "", "text_source": e.get("text_source"),
                            "hh_hint": e.get("hh_hint"), "form": form_for(e, gold.get(e["id"]), drafts.get(e["id"]))}
                           for e in sample]
                return self._send(200, json.dumps(out))
            self._send(404, "{}")

        def do_POST(self):
            if not self._ok_host() or self.path != "/api/gold":
                return self._send(403, "{}")
            n = int(self.headers.get("Content-Length") or 0)
            if n <= 0 or n > 200_000:
                return self._send(400, json.dumps({"error": "bad size"}))
            try:
                body = json.loads(self.rfile.read(n).decode("utf-8"))
                entry = by_id.get(body.get("id"))
                if not entry:
                    raise ValueError("unknown bar")
                rec = gold_from_post(entry, body)
            except ValueError as e:
                return self._send(400, json.dumps({"error": str(e)}))
            except Exception:
                return self._send(400, json.dumps({"error": "bad request"}))
            with lock:
                rows = [g for g in read_jsonl(P("gold.jsonl")) if g["id"] != rec["id"]] + [rec]
                write_jsonl(P("gold.jsonl"), rows)
            self._send(200, json.dumps({"ok": True, "form": form_for(entry, rec)}))

    srv = ThreadingHTTPServer(("127.0.0.1", port), H)
    print(f"Labeler running at http://127.0.0.1:{port}/   (Ctrl+C to stop). Answers save to {P('gold.jsonl')}")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nstopped")


# running + scoring ------------------------------------------------------------------------------
def _pick_specs(args):
    specs = load_specs(args.models_file)
    if args.models:
        want = [m.strip() for m in args.models.split(",") if m.strip()]
        missing = [w for w in want if w not in {s["name"] for s in specs}]
        if missing:
            sys.exit(f"Unknown model(s): {', '.join(missing)}. In {args.models_file}: {', '.join(s['name'] for s in specs)}")
        specs = [s for s in specs if s["name"] in want]
    return specs


def _selected_tasks(args):
    tasks = [t.strip() for t in args.tasks.split(",") if t.strip()]
    bad = [t for t in tasks if t not in TASKS]
    if bad:
        sys.exit(f"Unknown task(s): {', '.join(bad)}. Choose from {', '.join(TASKS)}")
    return tasks


def run_model(spec, sample, tasks, cache_dir, refresh=False, workers=1, out=print):
    ctx = make_ctx(cache_dir, refresh)
    preds, lock, done = {}, threading.Lock(), [0]

    def one(entry):
        res = {t: TASK_FNS[t](spec, entry, ctx) for t in tasks}
        with lock:
            preds[entry["id"]] = res
            done[0] += 1
            bits = []
            for t in tasks:
                r = res[t]
                bits.append(f"{t}: skip" if r.get("skipped") else f"{t}: {'ERR' if r.get('error') else 'ok'} {r['sec']:.1f}s")
            out(f"[{done[0]}/{len(sample)}] {spec['name']:<14} {entry['bar_name'][:30]:<30} " + " | ".join(bits))

    if workers > 1:
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(max_workers=workers) as ex:
            list(ex.map(one, sample))
    else:
        for e in sample:
            one(e)
    return preds


def plan_model(spec, sample, tasks, cache_dir):
    """Dry run: which calls would happen, how big, what would they cost. Makes no model call."""
    rec = []
    ctx = make_ctx(cache_dir, recorder=rec)
    for e in sample:
        for t in tasks:
            TASK_FNS[t](spec, e, ctx)
    n = len(rec)
    cached = sum(1 for r in rec if r["cached"])
    tin = sum(r["chars"] for r in rec if not r["cached"]) / 4
    tout = sum(DEFAULT_OUT_TOKENS[r["task"]] for r in rec if not r["cached"])
    return {"calls": n, "cached": cached, "in_tokens": tin, "out_tokens": tout, "by_task": collections.Counter(r["task"] for r in rec)}


def load_sample(limit=0):
    rows = read_jsonl(P("sample.jsonl"))
    if not rows:
        sys.exit("No sample yet. Run:  python bakeoff.py sample --fetch")
    return rows[:limit] if limit else rows


def cmd_run(args):
    specs = _pick_specs(args)
    tasks = _selected_tasks(args)
    sample = load_sample(args.limit)
    cache_dir = P("cache")
    meta = read_json(P("sample_meta.json"), {}) or {}
    pop_total = sum((meta.get("population") or {}).values()) or None
    if args.dry_run:
        print(f"DRY RUN: nothing is called. {len(sample)} bars, tasks: {', '.join(tasks)}\n")
        for s in specs:
            pl = plan_model(s, sample, tasks, cache_dir)
            ok, why = model_ready(s)
            cost = None
            if s.get("price_in") is not None and s.get("price_out") is not None:
                cost = pl["in_tokens"] / 1e6 * s["price_in"] + pl["out_tokens"] / 1e6 * s["price_out"]
            scale = (pop_total / len(sample)) if pop_total else None
            print(f"{s['name']:<14} {s['provider']}/{s.get('model', '')}")
            print(f"    calls {pl['calls']} ({pl['cached']} already cached)  by task: {dict(pl['by_task'])}")
            print(f"    about {pl['in_tokens'] / 1e3:.0f}k input + {pl['out_tokens'] / 1e3:.0f}k output tokens (estimate: 4 characters per token)")
            print("    cost of this run: " + ("n/a (set price_in and price_out in the models file)" if cost is None
                                              else ("$0 (local)" if cost == 0 else f"about ${cost:,.2f}")))
            if scale and cost:
                print(f"    rough full-sweep cost if the sample were representative: about ${cost * scale:,.2f}  "
                      f"(use `score` after a real run for the weighted projection)")
            print("    ready: " + ("yes" if ok else f"NO, {why}"))
        return
    os.makedirs(P("runs"), exist_ok=True)
    ran_any = False
    for s in specs:
        ok, why = model_ready(s)
        if not ok:
            print(f"SKIP {s['name']}: {why}")
            continue
        if s["provider"] == "openai" and s.get("price_in") != 0:
            print(f"NOTE {s['name']} is a hosted model: this run costs real money. "
                  f"(--dry-run shows the estimate; finished calls are cached, so re-runs are free.)")
        ran_any = True
        preds = {}
        try:
            preds = run_model(s, sample, tasks, cache_dir, args.refresh, args.workers)
        finally:
            old = read_json(P("runs", ) + os.sep + f"{s['name']}.json", {}) or {}
            old.update(preds)
            write_atomic(P("runs") + os.sep + f"{s['name']}.json", json.dumps(old, ensure_ascii=False))
    if ran_any:
        print("\nDone. Next:  python bakeoff.py score")


def cmd_score(args):
    specs = {s["name"]: s for s in load_specs(args.models_file)}
    sample_rows = read_jsonl(P("sample.jsonl"))
    sample = {e["id"]: e for e in sample_rows}
    gold = {g["id"]: g for g in read_jsonl(P("gold.jsonl"))}
    if not sample:
        sys.exit("No sample. Run:  python bakeoff.py sample --fetch")
    n_ver = sum(1 for g in gold.values() if g.get("verified"))
    if not n_ver:
        print("No bars are verified yet: run `python bakeoff.py label` and check some bars. "
              "Only the ceiling table can be built without labels.\n")
    meta = read_json(P("sample_meta.json"), {}) or {}
    population = meta.get("population") or {}
    names = [n.strip() for n in args.models.split(",")] if args.models else \
        sorted(os.path.splitext(f)[0] for f in (os.listdir(P("runs")) if os.path.isdir(P("runs")) else []) if f.endswith(".json"))
    results, preds_by = {}, {}
    for n in names:
        preds = read_json(P("runs") + os.sep + f"{n}.json")
        if preds is None:
            print(f"no saved run for {n!r}; run it first")
            continue
        preds_by[n] = preds
        results[n] = score_model(preds, gold, sample, population)
    today = datetime.date.today().isoformat()
    md, rows = build_report(results, specs, sample_rows, gold, population, today)
    out_dir = os.path.join(REPORTS_ROOT, today, "bakeoff")
    write_atomic(os.path.join(out_dir, "summary.md"), md)
    with open(os.path.join(out_dir, "results.csv"), "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=["model", "metric", "value"])
        w.writeheader()
        w.writerows(rows)
    for n, preds in preds_by.items():
        write_atomic(os.path.join(out_dir, f"diffs_{n}.md"), build_diffs(n, preds, gold, sample))
    print(md)
    print(f"Wrote {out_dir}")


# ── self-test ────────────────────────────────────────────────────────────────────────────────
def _selftest_entries():
    import hh_section
    homes = {
        "Copper Door Tavern": ("Copper Door Tavern. Neighborhood tavern. Happy hour weekdays.",
                               [{"text": "Happy Hour", "href": "https://copperdoor.example/happy-hour"}]),
        "Brewhouse 9th": ("Brewhouse 9th. Craft beer. Weekday Happy Hour Mon-Thu.",
                          [{"text": "Menu", "href": "https://brewhouse9.example/menu"}]),
        "Olive & Fig": ("Olive & Fig. Mediterranean. Order here.", [{"text": "Order", "href": "https://olivefig.example/order"}]),
        "Rooftop 18": ("Rooftop 18. Skyline views. Happy hour on this page.", []),
        "Quiet Pub": ("Quiet Pub. Just a pub. Open daily.", [{"text": "Contact", "href": "https://quietpub.example/contact"}]),
    }

    def mk(name, text, stratum, url, stype="html", hint=""):
        ht, hl = homes[name]
        return {"id": slug_id(name), "bar_name": name, "website": f"https://{name.split()[0].lower()}.example",
                "source_url": url, "source_type": stype, "stratum": stratum, "text": text, "text_source": "stored",
                "hh_hint": hint, "db_windows": [], "db_items": [], "home_text": ht, "home_links": hl}

    return [
        mk("Copper Door Tavern", hh_section.FIX_CHROME, "found", "https://copperdoor.example/happy-hour", hint="Monday-Friday 4PM - 6PM"),
        mk("Brewhouse 9th", hh_section.FIX_MIXED_MENU, "found", "https://brewhouse9.example/menu", hint="Mon-Thu 3-6pm"),
        mk("Olive & Fig", hh_section.FIX_TAB_LABEL, "uncertain", "https://olivefig.example/menu"),
        mk("Rooftop 18", hh_section.FIX_HOMEPAGE, "found", "https://rooftop.example"),
        mk("Quiet Pub", "", "no_happy_hour", ""),
    ]


def _D(name, kind, val, cat, norm=""):
    return parse_deal_line(f"{name} | {kind} | {val} | {cat} | {norm}")


def _selftest_gold(entries):
    g = lambda i, **kw: dict({"id": entries[i]["id"], "bar_name": entries[i]["bar_name"], "verified": True,
                              "input_ok": True, "source_url": "", "windows": [], "deals": [], "deals_labeled": False,
                              "notes": ""}, **kw)
    return [
        g(0, has_happy_hour=True, source_url="https://copperdoor.example/happy-hour",
          windows=[parse_window_line("mon-fri 4pm-6pm")], deals_labeled=True,
          deals=[_D("Old Fashioned", "fixed", 9, "cocktail"), _D("House Margarita", "fixed", 8, "cocktail", "Margarita"),
                 _D("Yuengling Lager", "fixed", 4, "beer", "Lager"), _D("Local IPA", "fixed", 6, "beer", "IPA"),
                 _D("House Red or White", "fixed", 7, "wine")]),
        g(1, has_happy_hour=True, source_url="https://brewhouse9.example/menu",
          windows=[parse_window_line("mon-thu 3pm-6pm")], deals_labeled=True,
          deals=[_D("All drafts", "off", 1, "beer"), _D("Well drinks", "fixed", 5, "cocktail"),
                 _D("Wings", "pct", 50, "food"), _D("Pretzel Bites", "fixed", 6, "food"), _D("Fish Tacos", "fixed", 7, "food")]),
        g(2, has_happy_hour=False),
        g(3, has_happy_hour=True, source_url="https://rooftop.example", windows=[parse_window_line("mon-fri 4pm-6pm")]),
        g(4, has_happy_hour=False, input_ok=True),
    ]


def _install_stubs():
    def wd(name, kind, price=0, amount=0, applies="item", cat="other", norm="", note=""):
        return {"name": name, "deal_type": kind, "price": price, "amount": amount, "applies_to": applies,
                "category": cat, "normalized_item": norm or name, "note": note}

    cd = [wd("Old Fashioned", "fixed_price", 9, cat="cocktail"), wd("House Margarita", "fixed_price", 8, cat="cocktail", norm="Margarita"),
          wd("Yuengling Lager", "fixed_price", 4, cat="beer", norm="lager"), wd("Local IPA", "fixed_price", 6, cat="beer", norm="ipa"),
          wd("House Red or White", "fixed_price", 7, cat="wine", norm="Wine")]
    bh = [wd("All drafts", "dollars_off", amount=1, applies="category", cat="beer", norm="Beer"),
          wd("Well drinks", "fixed_price", 5, applies="category", cat="cocktail", norm="Well Drink"),
          wd("Wings", "percent_off", amount=50, applies="category", cat="food", norm="Wings"),
          wd("Pretzel Bites", "fixed_price", 6, cat="food", norm="Pretzel"), wd("Fish Tacos", "fixed_price", 7, cat="food", norm="Tacos")]
    has_hh = ("Copper Door", "Brewhouse", "Rooftop")

    def windows_for(user, noisy):
        if "Copper Door" in user:
            return {"is_happy_hour": True, "windows": [{"days": ["mon", "tue", "wed", "thu", "fri"], "start": "16:00", "end": "18:00"}],
                    "raw": "Monday-Friday 4PM - 6PM", "confidence": 0.9, "notes": ""}
        if "Mon-Thu 3-6pm" in user:
            days = ["mon", "tue"] if noisy else ["mon", "tue", "wed", "thu"]      # the noisy model drops two days
            return {"is_happy_hour": True, "windows": [{"days": days, "start": "15:00", "end": "18:00"}],
                    "raw": "Mon-Thu 3-6pm", "confidence": 0.9, "notes": ""}
        if "Monday through Friday from 4-6pm" in user:
            return {"is_happy_hour": True, "windows": [{"days": ["mon", "tue", "wed", "thu", "fri"], "start": "16:00", "end": "18:00"}],
                    "raw": "", "confidence": 0.8, "notes": ""}
        return {"is_happy_hour": bool(noisy and "Olive" in user), "windows": [], "raw": "", "confidence": 0.5, "notes": ""}

    def make(noisy):
        def stub(system, user, schema):
            props = schema["properties"]
            if "chosen_index" in props:                                   # source
                yes = any(h in user for h in has_hh) or (noisy and "Olive" in user)
                return {"has_happy_hour": yes, "on_homepage": "Rooftop" in user, "chosen_index": 0 if ("Copper Door" in user or "Brewhouse" in user) else -1,
                        "guessed_path": "", "source_type": "html", "confidence": 0.8, "reason": "stub"}
            if "windows" in props:
                return windows_for(user, noisy)
            if "Pretzel Bites" in user:
                d = [dict(x) for x in bh]
                if noisy:
                    d[4]["price"] = 6                                      # wrong price, but 6 IS in the text: survives validation
                    d.append(wd("Truffle Fries", "fixed_price", 9, cat="food"))     # invented: must be caught
                return {"deals": d}
            if "Old Fashioned" in user:
                d = [dict(x) for x in cd]
                if noisy:
                    d[3]["price"] = 7                                      # wrong price (7 appears in text)
                return {"deals": d}
            return {"deals": []}
        return stub

    def broken(system, user, schema):
        raise ModelError("simulated outage")

    STUBS["perfect"], STUBS["noisy"], STUBS["broken"] = make(False), make(True), broken


def _self_test():
    global DATA_DIR
    # 1. parsers
    assert parse_deal_line("Merlot | fixed | 7 | wine | Merlot")["price"] == 7.0
    off = parse_deal_line("All drafts | off | $1 | beer")
    assert off["deal_type"] == "dollars_off" and off["amount"] == 1.0 and off["price"] is None
    assert parse_deal_line("Wings | pct | 50% | food")["amount"] == 50.0
    assert parse_deal_line("2 for 1 drafts | bogo | | beer")["deal_type"] == "bogo"
    for bad in ("Merlot", "Merlot | cheap | 7", "Merlot | fixed | abc", "Merlot | fixed | 0", "X | fixed | 7 | milkshake"):
        try:
            parse_deal_line(bad)
            raise AssertionError("should have rejected " + bad)
        except ValueError:
            pass
    assert format_deal_line(parse_deal_line("Merlot | fixed | 7 | wine | Merlot")) == "Merlot | fixed | 7 | wine | Merlot"
    w = parse_window_line("mon-fri 4pm-6pm")
    assert w == {"days": ["mon", "tue", "wed", "thu", "fri"], "start": "16:00", "end": "18:00"}, w
    assert parse_window_line("fri-mon 22:00-00:00")["days"] == ["mon", "fri", "sat", "sun"]
    assert parse_window_line("daily 11am-1pm")["days"] == DAYS
    for bad in ("mon-fri 4-6", "everyday", "funday 4pm-6pm", "mon 25:00-26:00"):
        try:
            parse_window_line(bad)
            raise AssertionError("should have rejected " + bad)
        except ValueError:
            pass
    print("PASS parsers: deal lines, window lines, bad input rejected with a readable reason")

    # 2. window overlap math, including past midnight
    a = [parse_window_line("mon-fri 4pm-6pm")]
    assert jaccard(window_slots(a), window_slots(a)) == 1.0
    half = [{"days": ["mon", "tue"], "start": "16:00", "end": "18:00"}]
    assert abs(jaccard(window_slots(a), window_slots(half)) - 0.4) < 1e-9
    late = [{"days": ["fri"], "start": "22:00", "end": "02:00"}]
    sl = window_slots(late)
    assert (4, 22 * 4) in sl and (5, 0) in sl and (5, 7) in sl and (5, 8) not in sl, "crossing midnight spills into the next day"
    assert jaccard(set(), set()) == 1.0 and jaccard(window_slots(a), set()) == 0.0
    assert window_signature(a) == window_signature([{"days": ["fri", "mon", "tue", "wed", "thu"], "start": "16:00", "end": "18:00"}])
    print("PASS window overlap: identical = 100%, 2 of 5 days = 40%, a 10pm-2am window spills into the next day")

    # 3. deal matching
    gold = [_D("All draft beer", "off", 1, "beer"), _D("Merlot", "fixed", 7, "wine"), _D("Wings", "pct", 50, "food")]
    pred = [{"name": "Draft Beer", "deal_type": "dollars_off", "amount": 1.0, "price": None, "category": "beer", "normalized_item": ""},
            {"name": "Merlot", "deal_type": "fixed_price", "price": 8.0, "amount": None, "category": "wine", "normalized_item": ""},
            {"name": "Nachos", "deal_type": "fixed_price", "price": 9.0, "amount": None, "category": "food", "normalized_item": ""}]
    c = match_deals(gold, pred)
    assert (c["tp"], c["fp"], c["fn"]) == (2, 1, 1), c
    assert c["type_ok"] == 2 and c["value_ok"] == 1 and c["full_ok"] == 1, c      # Merlot has the wrong price
    p, r, f = prf(c["tp"], c["fp"], c["fn"])
    assert p is not None and r is not None, "tp+fp and tp+fn are both nonzero here"
    assert abs(p - 2 / 3) < 1e-9 and abs(r - 2 / 3) < 1e-9
    assert name_sim("House Margarita", "Margarita") >= NAME_MATCH and name_sim("Beer", "Wine") < NAME_MATCH
    ci = wilson(3, 10)
    assert ci is not None, "n=10 must give an interval"
    lo, hi = ci
    assert abs(lo - 0.108) < 0.005 and abs(hi - 0.603) < 0.005 and wilson(0, 0) is None     # textbook Wilson for 3 of 10
    print("PASS deal matching: names matched loosely, wrong price counted, extra and missed deals counted")

    # 4. refuse Anthropic and unknown providers
    for bad in ({"name": "x", "provider": "anthropic", "model": "m"},
                {"name": "x", "provider": "openai", "base_url": "https://api.anthropic.com/v1", "model": "m"}):
        try:
            check_spec(bad)
            raise AssertionError("an Anthropic model must be refused")
        except ModelError:
            pass
    load_specs()                                                       # the shipped config must itself be valid
    print("PASS Anthropic endpoints and providers are refused; the shipped model list is valid")

    # 5. end to end with stub models, in a temp folder
    _install_stubs()
    with tempfile.TemporaryDirectory() as tmp:
        DATA_DIR = tmp
        entries = _selftest_entries()
        gold_rows = _selftest_gold(entries)
        write_jsonl(P("sample.jsonl"), entries)
        write_jsonl(P("gold.jsonl"), gold_rows)
        pop = {"found": 150, "uncertain": 100, "no_happy_hour": 700}
        write_atomic(P("sample_meta.json"), json.dumps({"population": pop}))
        sample = {e["id"]: e for e in entries}
        goldd = {g["id"]: g for g in gold_rows}
        specs = {n: {"name": n, "provider": "stub", "stub": n, "model": n, "price_in": 1.0, "price_out": 2.0}
                 for n in ("perfect", "noisy", "broken")}
        results = {}
        for n, s in specs.items():
            preds = run_model(s, entries, list(TASKS), P("cache"), out=lambda x: None)
            results[n] = score_model(preds, goldd, sample, pop)
            write_atomic(P("runs") + os.sep + f"{n}.json", json.dumps(preds))
        pf, nz, bk = results["perfect"], results["noisy"], results["broken"]

        assert pf["deal_f1"] == 1.0 and pf["deal_fully_correct_recall"] == 1.0, pf
        assert pf["win_overlap"] == 1.0 and pf["win_exact"] == 1.0, pf
        assert pf["disc_f1"] == 1.0 and pf["disc_link_hit"] == 1.0 and pf["read_f1"] == 1.0, pf
        assert pf["deal_normalized_acc"] == 1.0, pf["deal_normalized_acc"]
        assert pf["error_rate"] == 0.0 and pf["hallucination_rate"] == 0.0, pf
        print(f"PASS perfect stub scores 100% on discovery, windows, deals and drink types (deal F1 {pct(pf['deal_f1'])})")

        # The noisy model found every deal by name, so LOOSE F1 stays 100%; two prices are wrong, which only the
        # strict score and the price accuracy can see. The invented 'Truffle Fries' was caught by validation
        # before scoring, so it shows up in the caught-invention rate and does not lower precision.
        assert nz["deal_f1"] == 1.0 and nz["deal_value_acc"] == 0.8, nz
        assert nz["deal_strict_f1"] < pf["deal_strict_f1"] == 1.0 and abs(nz["deal_strict_f1"] - 0.8) < 1e-9, nz
        assert nz["win_overlap"] < 1.0 and nz["disc_precision"] < 1.0, nz        # dropped two days; said yes to Olive & Fig
        assert nz["hallucination_rate"] and nz["hallucination_rate"] > 0, "the invented 'Truffle Fries' must be counted and caught"
        print(f"PASS noisy stub is worse in the right places: strict deal F1 {pct(nz['deal_strict_f1'])} "
              f"(loose F1 still {pct(nz['deal_f1'])}, so a wrong price is not hidden), windows {pct(nz['win_overlap'])}, "
              f"invented deals caught {pct(nz['hallucination_rate'])}")

        assert bk["error_rate"] == 1.0 and bk["deal_recall"] == 0.0 and bk["win_overlap"] == 0.0, bk
        print("PASS a model that fails every call scores zero and shows a 100% failure rate, not a crash")

        # cost projection: weighted by real population, priced per million tokens
        cost = project_cost(pf, specs["perfect"])
        assert cost and cost > 0 and pf["proj_bars"] == 950, (cost, pf["proj_bars"])
        assert project_cost(pf, {"price_in": None, "price_out": None}) is None
        print(f"PASS projection weights strata by their real size ({pf['proj_bars']} bars) and prices tokens")

        # the cache: a second run must make no model calls at all
        calls = []
        orig = STUBS["perfect"]
        STUBS["perfect"] = lambda s, u, sc: (calls.append(1), orig(s, u, sc))[1]
        run_model(specs["perfect"], entries, list(TASKS), P("cache"), out=lambda x: None)
        assert not calls, "second run should be answered from the cache"
        run_model(specs["perfect"], entries, list(TASKS), P("cache"), refresh=True, out=lambda x: None)
        assert calls, "--refresh must call the model again"
        STUBS["perfect"] = orig
        print("PASS resumable: a re-run is served from the cache, --refresh forces new calls")

        # dry run makes no calls, even with a model that would blow up
        STUBS["broken"] = lambda s, u, sc: (_ for _ in ()).throw(AssertionError("dry run called the model"))
        pl = plan_model(specs["broken"], entries, list(TASKS), P("cache"))
        assert pl["calls"] > 0 and pl["in_tokens"] > 0
        print(f"PASS dry run plans {pl['calls']} calls (about {pl['in_tokens']:.0f} input tokens) and calls nothing")

        # a bar the page never showed is excluded from reading scores, not blamed on the model
        g2 = {k: dict(v) for k, v in goldd.items()}
        g2[entries[0]["id"]]["input_ok"] = False
        preds = read_json(P("runs") + os.sep + "perfect.json")
        m2 = score_model(preds, g2, sample, pop)
        assert m2["win_n"] == pf["win_n"] - 1 and m2["deal_bars"] == pf["deal_bars"] - 1, (m2["win_n"], pf["win_n"])
        print("PASS a page that never showed the happy hour is left out of reading scores")

        # an unverified label never counts
        g3 = {k: dict(v) for k, v in goldd.items()}
        for v in g3.values():
            v["verified"] = False
        m3 = score_model(preds, g3, sample, pop)
        assert m3["disc_n"] == 0 and m3["deal_gold_n"] == 0
        print("PASS unchecked (unverified) labels count for nothing")

        # report builds, and the ceiling estimate extrapolates from the labeled strata
        md, rows = build_report(results, specs, entries, goldd, pop, "2026-01-01")
        assert "Scoreboard" in md and "perfect" in md and "noisy" in md and rows
        ceil = {r["stratum"]: r for r in ceiling_table(entries, goldd, pop)}
        assert ceil["no_happy_hour"]["has_hh"] == 0 and ceil["no_happy_hour"]["est"] == 0, ceil["no_happy_hour"]
        assert ceil["found"]["has_hh"] == 3 and ceil["found"]["est"] == 150
        diffs = build_diffs("noisy", read_json(P("runs") + os.sep + "noisy.json"), goldd, sample)
        assert "Truffle" not in diffs, "an invented deal that validation caught must not appear as a model deal"
        assert "wrong deal: said `Local IPA | fixed | 7" in diffs and "windows: said mon,tue 15:00-18:00" in diffs, diffs
        assert "discovery: said yes, truth no" in diffs and "reading the page: called it a happy hour" in diffs, diffs
        print("PASS report, CSV rows, ceiling table and per-bar differences all build")

        # labeler: what the page prefills, and that a bad entry is refused without saving anything
        e0 = entries[0]
        f = form_for(e0, None)
        assert f["from"] == "db" and f["verified"] is False and f["has"] is True
        rec = gold_from_post(e0, {"has": True, "input_ok": True, "windows_text": "mon-fri 4pm-6pm", "deals_labeled": True,
                                  "deals_text": "Old Fashioned | fixed | 9 | cocktail", "verified": True,
                                  "url": "https://copperdoor.example/happy-hour"})
        assert rec["verified"] and rec["deals"][0]["price"] == 9.0 and rec["windows"][0]["start"] == "16:00"
        for body in ({"has": False, "windows_text": "mon-fri 4pm-6pm"}, {"has": True, "url": "javascript:alert(1)"},
                     {"has": True, "deals_text": "nonsense"}):
            try:
                gold_from_post(e0, body)
                raise AssertionError("labeler accepted a bad entry")
            except ValueError:
                pass
        print("PASS labeler: DB prefill is marked unverified; contradictions, javascript: links and bad lines are refused")
    DATA_DIR = os.path.join(HERE, "bakeoff")
    print("\nOK (bakeoff self-test: offline; stub models, temp folder; nothing touched Mongo or the network).")


# ── cli ──────────────────────────────────────────────────────────────────────────────────────
def main():
    global DATA_DIR
    ap = argparse.ArgumentParser(description=(__doc__ or "").split("Workflow")[0].strip(),
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--self-test", action="store_true", help="Offline checks of the scoring math; no DB, no model.")
    ap.add_argument("--data-dir", default=None, help="Where sample/gold/cache/runs live (default: Happy Hour/bakeoff).")
    ap.add_argument("--models-file", default=MODELS_FILE)
    sub = ap.add_subparsers(dest="cmd")

    s = sub.add_parser("sample", help="Draw a fixed, stratified sample of bars (READS Mongo) and freeze their inputs.")
    s.add_argument("--n", type=int, default=0, help="Scale the default group sizes to about this many bars (default 50).")
    s.add_argument("--quota", default="", help="Exact group sizes, e.g. found=20,uncertain=10,no_happy_hour=15,error=5")
    s.add_argument("--seed", type=int, default=7)
    s.add_argument("--neighborhood", default=None, help='Only bars inside this neighborhood (e.g. "Rittenhouse").')
    s.add_argument("--fetch", action="store_true",
                   help="Also download each bar's homepage (and re-read PDFs) so every bar has text. Recommended.")
    s.add_argument("--force", action="store_true", help="Replace an existing sample (your labels will no longer line up).")
    s.set_defaults(fn=cmd_sample)

    s = sub.add_parser("label", help="Open the local page where you check the answers by hand.")
    s.add_argument("--port", type=int, default=8765)
    s.add_argument("--draft", default=None,
                   help="A gold-format file of first-draft answers (e.g. teacher_draft.jsonl, looked up in the data "
                        "folder). Prefills bars you haven't saved yet, always unverified.")
    s.set_defaults(fn=cmd_label)

    s = sub.add_parser("run", help="Run candidate models on the sample.")
    s.add_argument("--models", default="", help="Comma list of names from the models file (default: all).")
    s.add_argument("--tasks", default=",".join(TASKS))
    s.add_argument("--limit", type=int, default=0, help="Only the first N bars (for a quick smoke test).")
    s.add_argument("--workers", type=int, default=1, help="Parallel bars. Keep 1 for local models; 2-4 for hosted.")
    s.add_argument("--refresh", action="store_true", help="Ignore the cache and call the models again.")
    s.add_argument("--dry-run", action="store_true", help="Show calls, tokens and cost. Calls nothing.")
    s.set_defaults(fn=cmd_run)

    s = sub.add_parser("score", help="Grade the saved runs against your labels and write the report.")
    s.add_argument("--models", default="", help="Comma list (default: every saved run).")
    s.set_defaults(fn=cmd_score)

    args = ap.parse_args()
    if args.self_test:
        return _self_test()
    if not args.cmd:
        ap.print_help()
        return
    if args.data_dir:
        DATA_DIR = os.path.abspath(args.data_dir)
    args.fn(args)


if __name__ == "__main__":
    main()
