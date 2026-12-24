"""
pass2_extract.py - Happy Hour pipeline, PASS 2: read the happy-hour SECTION, extract deals.

At its core: **pass 2 never reads a whole page.** Pass 1 saves the page text as
`menu_text`, with the nav bar, the regular menu and the footer around the deals. Reading
prices out of all of it is how a $40 tequila and a $14 hummus became "happy-hour items".

So for each bar:
  1. SCOPE     hh_section.isolate() cuts the text down to the happy-hour section (and refuses
               when "happy hour" is only a nav link or a tab label).  PDFs are re-read as
               menu rows (pdf_text.py) so names pair with prices.
  2. EXTRACT   a local model (llm_extract.py) turns the section into typed deals:
               fixed_price | dollars_off | percent_off | bogo.
  3. VALIDATE  hh_deals.validate(): every name and number must literally appear in the
               section, or the deal is dropped. Types are aligned with drink_normalizer.
  4. REPLACE   the bar's old items are removed only AFTER the new ones are written, so a
               failure never leaves a bar with nothing. The replace GUARD goes further: if the new
               run found nothing, kept under half of the bar's earlier pass-2 items, or copied the
               prompt's own examples, the old items stay, the bar is marked `held`, and the dry run
               and the log say why. `--force-replace` skips the guard (read a dry run first).

Schedules (days/times) belong to pass 1 (`hh_windows`); this pass no longer writes them.

Usage (from "Happy Hour/"):
  python pass2_extract.py --self-test                    # offline, no DB, no model
  python pass2_extract.py --stats                        # item coverage in the DB (read-only)
  python pass2_extract.py --bar "Fado" --dry-run -v      # preview one bar: scope + deals, writes nothing
  python pass2_extract.py --neighborhood Rittenhouse --limit 30 --dry-run
  python pass2_extract.py --neighborhood Rittenhouse --limit 30      # write
  python pass2_extract.py --no-llm                       # rule-based parser (everything flagged for review)

Default backend is a LOCAL Ollama model (free, no Anthropic tokens); see llm_client.py.
"""

import argparse
import collections
import datetime
import re
import sys
import uuid

import hh_deals
import hh_section
import llm_extract
from drink_normalizer import DrinkNormalizer
from hh_deals import extract_hh_time, extract_items   # noqa: F401  (legacy names, still importable)


# ── text + schedule context ──────────────────────────────────────────────────────────────
def get_source_text(hh, refetch_pdf=True, fetch_fn=None):
    """(text, where_it_came_from). PDFs are re-read as rows; everything else uses menu_text."""
    stored = hh.get("menu_text") or ""
    url = hh.get("source_url") or ""
    if refetch_pdf and hh.get("source_type") == "pdf" and url.lower().startswith("http"):
        try:
            if fetch_fn is None:
                import pdf_text
                fetch_fn = pdf_text.fetch_layout_text
            t = fetch_fn(url)
            if t and t.strip():
                return t, "pdf_layout"
        except Exception as e:
            return stored, f"stored (pdf refetch failed: {type(e).__name__})"
    return stored, "stored"


def _schedule_hint(hh):
    raw = (hh.get("hh_times_raw") or "").strip()
    if raw:
        return raw[:200]
    parts = []
    for w in hh.get("hh_windows") or []:
        if w.get("start") and w.get("end"):
            parts.append(f"{','.join(w.get('days') or [])} {w['start']}-{w['end']}".strip())
    return "; ".join(parts)[:200]


# ── one bar: scope -> extract -> validate (pure: no DB, no network) ─────────────────────────
def process_hh_doc(hh, text, *, mode, extract_fn, norm, batch, now_iso, extracted_by):
    sec = hh_section.isolate(text, source_url=hh.get("source_url") or "",
                             source_type=hh.get("source_type") or "",
                             hh_times_raw=hh.get("hh_times_raw") or "")
    res = {"bar_name": hh.get("bar_name"), "scope": sec["scope"], "reason": sec["reason"],
           "scope_text": sec["text"], "chars_in": sec["chars_in"], "rows": [], "dropped": [],
           "status": None, "error": None}
    if sec["scope"] == "none":
        res["status"] = "no_section"
        return res
    try:
        if mode == "llm":
            raw = extract_fn(sec["text"], hh.get("bar_name") or "", _schedule_hint(hh))
            deals, dropped = hh_deals.validate(raw, sec["text"])
        else:
            deals, dropped = hh_deals.heuristic_deals(sec["text"]), []
        deals = hh_deals.canonicalize(deals, norm, trust_normalizer=(mode != "llm"))
        if mode == "llm":                                     # fixes for what the model gets wrong every time
            deals, refine_dropped = hh_deals.refine(deals)
            dropped = list(dropped) + refine_dropped
            hh_deals.flag_price_distance(deals, sec["text"])
        hh_deals.apply_scope_flags(deals, sec)
    except Exception as e:                                    # backend down, bad JSON, timeout ...
        res.update(status="error", error=f"{type(e).__name__}: {e}"[:300])
        return res
    res["rows"] = hh_deals.to_item_docs(
        deals, bar_name=hh.get("bar_name"), source_url=hh.get("source_url"),
        time_window=hh.get("hh_times_raw"), scope=sec["scope"], extracted_by=extracted_by,
        batch=batch, now_iso=now_iso)
    res["dropped"] = dropped
    res["status"] = "ok" if res["rows"] else "empty"
    return res


# ── the replace guard ────────────────────────────────────────────────────────────────────────
# Added 2026-12-23 after the Rittenhouse dry run. Replacing a bar's items is only safe when the new
# run is at least as believable as what is stored. That dry run would have deleted 135 items at Veda,
# 17 at Ocean Prime and 6 at Harper's (a bar Louie had corrected by hand) and written nothing in their
# place, and turned Oyster House's 52 items into 1. In each case the model had copied its own prompt
# examples or returned nothing, and the old rows were the better data.
GUARD_FEWER_THAN = 0.5      # hold when the new run keeps under this share of the bar's earlier pass-2 items
GUARD_MIN_PREVIOUS = 5      # ... if the bar had at least this many (smaller bars swing too much to judge)
GUARD_ECHO_MIN = 2          # copied prompt examples needed to count as "the model was confused"


def guard_replace(res, existing, fresh):
    """Why this bar's old items must be KEPT instead of replaced, or None when replacing is fine.

    existing = all stored items for the bar.  fresh = those written by an earlier pass-2 run (they carry a
    `batch`). Items without a batch come from the old whole-page parser and are junk-prone, so replacing
    them with a smaller, cleaner set is the point and is allowed, but replacing them with nothing is not."""
    if res["status"] not in ("ok", "empty") or not existing:
        return None
    n = len(res["rows"])
    if n == 0:
        return "no_new_deals"
    echoes = sum(1 for name, why in res["dropped"]
                 if why == "name_not_in_text" and llm_extract.is_example_echo(name))
    if echoes >= GUARD_ECHO_MIN and echoes > n // 3:
        return "model_copied_prompt_examples"
    if fresh >= GUARD_MIN_PREVIOUS and n < fresh * GUARD_FEWER_THAN:
        return "fewer_than_half_of_previous"
    return None


# ── writing ───────────────────────────────────────────────────────────────────────────────────
def apply_result(db, hh, res, batch, now_iso, purge_unscoped=False):
    """Write one bar's outcome. New rows go in first; the bar's older rows are removed only
    after that succeeds. -> {'removed': n, 'kept_old': n}"""
    name = hh.get("bar_name")
    items = db.happy_hour_items
    out = {"removed": 0, "kept_old": 0}
    st = res["status"]
    if st in ("ok", "empty"):
        if res["rows"]:
            items.insert_many(res["rows"])
        out["removed"] = items.delete_many({"bar_name": name, "batch": {"$ne": batch}}).deleted_count
    elif st == "no_section":
        if purge_unscoped:
            out["removed"] = items.delete_many({"bar_name": name}).deleted_count
        else:
            out["kept_old"] = items.count_documents({"bar_name": name})
    elif st in ("error", "held"):                 # held: the guard refused to replace; nothing is written
        out["kept_old"] = items.count_documents({"bar_name": name})
    db.happy_hours.update_one({"_id": hh["_id"]}, {"$set": {
        "items_status": st,
        "items_hold_reason": res.get("hold_reason"),
        "items_count": out["kept_old"] if st == "held" else len(res["rows"]),
        "items_scope": res["scope"],
        "items_scope_reason": res["reason"],
        "items_text_source": res.get("text_source"),
        "items_needs_review": st != "ok" or any(r["needs_review"] for r in res["rows"]),
        "items_error": res.get("error"),
        "items_extracted_at": now_iso,
        "items_batch": batch,
    }})
    return out


# ── the loop ─────────────────────────────────────────────────────────────────────────────────
def _deal_label(r):
    t = r["deal_type"]
    if t == "fixed_price":
        return f"${r['hh_price']:g}"
    if t == "dollars_off":
        return f"${r['amount']:g} off"
    if t == "percent_off":
        return "half off" if r["amount"] == 50 else f"{r['amount']:g}% off"
    return "BOGO"


def run(db, hh_docs, *, mode, extract_fn, norm, extracted_by, dry_run=False, refetch_pdf=True,
        purge_unscoped=False, verbose=False, show_scope=False, fetch_fn=None, batch=None, out=print,
        force_replace=False):
    batch = batch or uuid.uuid4().hex[:12]
    now_iso = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    t = collections.Counter()
    dropped_why = collections.Counter()
    for hh in hh_docs:
        name = hh.get("bar_name")
        if not name:
            continue
        text, text_source = get_source_text(hh, refetch_pdf, fetch_fn)
        res = process_hh_doc(hh, text, mode=mode, extract_fn=extract_fn, norm=norm, batch=batch,
                             now_iso=now_iso, extracted_by=extracted_by)
        res["text_source"] = text_source
        existing = db.happy_hour_items.count_documents({"bar_name": name}) if db is not None else 0
        fresh = (db.happy_hour_items.count_documents({"bar_name": name, "batch": {"$exists": True}})
                 if db is not None and existing else 0)
        hold = None if force_replace else guard_replace(res, existing, fresh)
        if hold:                                              # same decision in a dry run and a real run
            res["hold_reason"] = hold
            res["status"] = "held"

        if not dry_run:
            try:
                eff = apply_result(db, hh, res, batch, now_iso, purge_unscoped)
            except Exception as e:                            # keep going; the old rows are untouched
                res.update(status="error", error=f"write failed: {e}"[:300])
                eff = {"removed": 0, "kept_old": existing}
        else:
            st = res["status"]
            eff = {"removed": existing if st in ("ok", "empty") else
                   (existing if purge_unscoped and st == "no_section" else 0),
                   "kept_old": existing if (st in ("error", "held") or (st == "no_section" and not purge_unscoped)) else 0}

        held = res["status"] == "held"
        n_rev = 0 if held else sum(1 for r in res["rows"] if r["needs_review"])
        t["bars"] += 1
        t["items"] += 0 if held else len(res["rows"])
        t["held_deals"] += len(res["rows"]) if held else 0
        t["held_why_" + (res.get("hold_reason") or "x")] += 1 if held else 0
        t["review"] += n_rev
        t["status_" + res["status"]] += 1
        t["scope_" + res["scope"]] += 1
        t["removed"] += eff["removed"]
        t["kept_old"] += eff["kept_old"]
        for _, why in res["dropped"]:
            dropped_why[why] += 1

        tail = ""
        if res["status"] == "no_section":
            tail = f"  [{res['reason']}; {eff['kept_old']} old item(s) {'kept' if eff['kept_old'] else 'none'}]"
        elif res["status"] == "error":
            tail = f"  [{res['error']}]"
        elif held:
            tail = (f"  [HELD ({res['hold_reason']}): {existing} old item(s) kept; "
                    f"the model proposed {len(res['rows'])}, none written]")
        elif existing:
            tail = f"  [replaces {existing} old]"
        out(f"{name[:34]:<34} {res['scope']:<15} {len(res['rows']):>3} deals "
            f"({n_rev} review, {len(res['dropped'])} dropped){tail}")
        if show_scope:
            lines = res["scope_text"].splitlines()
            out(f"    --- scope ({len(res['scope_text'])} of {res['chars_in']} chars, text: {text_source}) ---")
            for ln in lines[:40]:
                out("    | " + ln)
            if len(lines) > 40:
                out(f"    | ... {len(lines) - 40} more lines")
        if verbose:
            for r in res["rows"]:
                flag = "~" if held else ("!" if r["needs_review"] else " ")      # ~ = proposed, not written
                note = f"  ({r['note']})" if r["note"] else ""
                out(f"   {flag} {r['deal_type']:<11} {_deal_label(r):<9} {r['raw_item'][:38]:<38} "
                    f"{r['category']}/{r['normalized_item']}{note}")
            for n, why in res["dropped"]:
                out(f"     x dropped {n[:38]:<38} {why}")
    t["dropped_why"] = dict(dropped_why)
    t["batch"] = batch
    return t


def _summary(t, dry_run):
    return "\n".join([
        f"\nPass 2 complete{'  (DRY RUN, nothing written)' if dry_run else ''}  batch={t['batch']}",
        f"  bars: {t['bars']}   deals: {t['items']}   flagged for review: {t['review']}",
        f"  outcome: ok {t['status_ok']}, empty {t['status_empty']}, "
        f"no happy-hour section {t['status_no_section']}, error {t['status_error']}, "
        f"HELD by the replace guard {t['status_held']}"
        + (f" (the model proposed {t['held_deals']} deals there; none written; old items kept)" if t["status_held"] else ""),
        f"  scope:   anchored {t['scope_anchored']}, whole-page {t['scope_dedicated_whole']}, none {t['scope_none']}",
        f"  dropped by validation: {sum(t['dropped_why'].values())} {t['dropped_why'] or ''}",
        f"  old items {'that would be ' if dry_run else ''}removed: {t['removed']}   "
        f"old items kept (no section / error): {t['kept_old']}"
        + ("" if not t["kept_old"] else "   (use --purge-unscoped to drop old items on bars with no section)"),
    ])


# ── stats (read-only) ────────────────────────────────────────────────────────────────────────
def print_stats(db):
    hhs = list(db.happy_hours.find({"status": "found"}, {"bar_name": 1, "items_status": 1, "items_scope": 1}))
    items = list(db.happy_hour_items.find({}, {"bar_name": 1, "category": 1, "deal_type": 1,
                                                "needs_review": 1, "batch": 1, "hh_price": 1}))
    by_bar = collections.defaultdict(list)
    for it in items:
        by_bar[(it.get("bar_name") or "").lower()].append(it)
    typed = {"beer", "wine", "cocktail", "seltzer", "cider", "spirit"}
    fresh = [i for i in items if i.get("batch")]
    legacy = len(items) - len(fresh)
    st = collections.Counter(h.get("items_status") or "never run" for h in hhs)
    with_items = sum(1 for h in hhs if by_bar.get((h.get("bar_name") or "").lower()))
    print(f"found happy hours: {len(hhs)}   with >=1 item: {with_items}   ({with_items / max(len(hhs), 1):.0%})")
    print("pass-2 status:    " + ", ".join(f"{k} {v}" for k, v in st.most_common()))
    print(f"items: {len(items)}   new-style (scoped): {len(fresh)}   legacy (old whole-page parser): {legacy}")
    if fresh:
        dt = collections.Counter(i.get("deal_type") for i in fresh)
        cat = collections.Counter(i.get("category") for i in fresh)
        print("deal types:       " + ", ".join(f"{k} {v}" for k, v in dt.most_common()))
        print("categories:       " + ", ".join(f"{k} {v}" for k, v in cat.most_common()))
        print(f"'other' share: {cat.get('other', 0) / len(fresh):.0%}   "
              f"needs review: {sum(1 for i in fresh if i.get('needs_review')) / len(fresh):.0%}")
        searchable = sum(1 for h in hhs if sum(1 for i in by_bar.get((h.get('bar_name') or '').lower(), [])
                                               if i.get("batch") and i.get("category") in typed
                                               and i.get("deal_type") == "fixed_price") >= 3)
        print(f"bars searchable by drink price (>=3 typed drinks at a fixed price): {searchable}")


# ── legacy fixtures (rule-based parser regression) ────────────────────────────────────────
SAMPLE_MENU = """
HAPPY HOUR  -  Mon-Fri 4-6pm
Draft Beers
Yards Philly Pale Ale  $5
Miller Lite Bottle ........ $4
Dogfish Head 60 Min IPA  $6
Wine
House Cabernet  $7
Glass of Prosecco - 8
Cocktails
Lime Margarita  $9
Espresso Martini   $12
Aperol Spritz  $10
Food
1/2 Price Wings  $7
Truly Hard Seltzer  $5
"""

# Real multi-line PDF text (Wilder): name on one/two caps lines, region+ABV+price on a later line.
WILDER_MENU = """
EVERY DAY | 4:30pm-6:30pm
Bar, lounge, & outside seating | No reservations
COCKTAILS
WINE
SNACKS
UV INDEX
Hpnotiq, lime, chili,
bubbles
BLENDER'S BROKEN
Rum, orange,
lime 9
CRISPY DC (N/A)
Pathfinder N/A Spirit,
red verjus, diet cola 5
KENWOOD LIGHT
LAGER
Philadelphia | 4.1% 5
TALEA "FRESH COAST"
WEST COAST IPA
Brooklyn | 6% 5
WHITE BLEND
Brisa Suave,
Vinho Verde 8
ORANGE VIOGNIER
Poppelvej,
Adelaide Hills 8
SCAMORZA STUFFED ARANCINI 7
RICOTTA & HONEY TOAST 5
SPICY MEATBALL PIZZA 12
"""


# ── self-test ────────────────────────────────────────────────────────────────────────────────
class _Res:
    def __init__(self, n):
        self.deleted_count = n


def _match(doc, q):
    for k, v in (q or {}).items():
        if isinstance(v, dict):
            for op, val in v.items():
                if op == "$ne" and doc.get(k) == val:
                    return False
                if op == "$exists" and ((k in doc) != bool(val)):
                    return False
                if op == "$regex" and not re.search(val, str(doc.get(k) or ""), re.I):
                    return False
        elif doc.get(k) != v:
            return False
    return True


class _FakeColl:
    def __init__(self, docs=None):
        self.docs = [dict(d) for d in (docs or [])]

    def find(self, q=None, proj=None):
        return [dict(d) for d in self.docs if _match(d, q)]

    def count_documents(self, q):
        return len(self.find(q))

    def insert_many(self, rows):
        self.docs += [dict(r) for r in rows]

    def delete_many(self, q):
        n = len(self.find(q))
        self.docs = [d for d in self.docs if not _match(d, q)]
        return _Res(n)

    def update_one(self, q, upd):
        for d in self.docs:
            if _match(d, q):
                d.update(upd.get("$set", {}))
                return


class _FakeDB:
    def __init__(self, hh, items):
        self.happy_hours = _FakeColl(hh)
        self.happy_hour_items = _FakeColl(items)


def _raw(name, dt, price=0, amount=0, applies="item", cat="other", norm_item="", note=""):
    return {"name": name, "deal_type": dt, "price": price, "amount": amount, "applies_to": applies,
            "category": cat, "normalized_item": norm_item or name, "note": note}


def _self_test():
    norm = DrinkNormalizer()

    # 1. Rule-based parser regression on the two original fixtures, now scoped first.
    for label, menu, st in (("SIMPLE SAMPLE", SAMPLE_MENU, "html"), ("WILDER (multi-line PDF)", WILDER_MENU, "pdf")):
        sec = hh_section.isolate(menu, source_type=st)
        assert sec["scope"] in ("anchored", "dedicated_whole"), (label, sec["scope"], sec["reason"])
        deals = hh_deals.canonicalize(hh_deals.heuristic_deals(sec["text"]), norm, trust_normalizer=True)
        fixed = {d["name"].lower(): d["price"] for d in deals if d["deal_type"] == "fixed_price"}
        print(f"PASS {label}: scope={sec['scope']}, {len(deals)} deals via the rule-based parser")
        if st == "html":
            assert fixed.get("lime margarita") == 9.0 and fixed.get("house cabernet") == 7.0, fixed
        else:
            assert fixed.get("kenwood light lager") == 5.0 and fixed.get("spicy meatball pizza") == 12.0, fixed

    # 2. Full flow against a fake DB and a fake model.
    docs = [
        {"_id": 1, "bar_name": "Copper Door Tavern", "status": "found", "source_type": "html",
         "source_url": "https://copperdoor.example/happy-hour", "hh_times_raw": "Monday-Friday 4PM - 6PM",
         "menu_text": hh_section.FIX_CHROME},
        {"_id": 2, "bar_name": "Brewhouse 9th", "status": "found", "source_type": "html",
         "source_url": "https://brewhouse9.example/menu", "hh_times_raw": "Mon-Thu 3-6pm",
         "menu_text": hh_section.FIX_MIXED_MENU},
        {"_id": 3, "bar_name": "Olive & Fig", "status": "found", "source_type": "html",
         "source_url": "https://olivefig.example/menu", "menu_text": hh_section.FIX_TAB_LABEL},
        {"_id": 4, "bar_name": "Casa Grande", "status": "found", "source_type": "pdf",
         "source_url": "https://casagrande.example/hh.pdf", "menu_text": "10/40\nLOADED\nSELECT BEER\n14\n6\n"},
        {"_id": 5, "bar_name": "Flaky Bar", "status": "found", "source_type": "html",
         "source_url": "https://flaky.example/happy-hour", "hh_times_raw": "Mon-Fri 4-6pm",
         "menu_text": hh_section.FIX_CHROME},
    ]
    legacy = [  # what the old whole-page parser left behind
        {"bar_name": "Copper Door Tavern", "raw_item": "Ribeye Steak", "hh_price": 38.0, "category": "other"},
        {"bar_name": "Copper Door Tavern", "raw_item": "Gift Cards", "hh_price": 25.0, "category": "other"},
        {"bar_name": "Olive & Fig", "raw_item": "Hummus Plate", "hh_price": 14.0, "category": "other"},
        {"bar_name": "Flaky Bar", "raw_item": "Old Thing", "hh_price": 5.0, "category": "beer"},
    ]
    canned = {
        "Copper Door Tavern": [
            _raw("Old Fashioned", "fixed_price", price=9, cat="cocktail", norm_item="Old Fashioned"),
            _raw("House Margarita", "fixed_price", price=8, cat="cocktail", norm_item="Margarita"),
            _raw("Yuengling Lager", "fixed_price", price=4, cat="beer", norm_item="lager"),
            _raw("Local IPA", "fixed_price", price=6, cat="beer", norm_item="ipa"),
            _raw("House Red or White", "fixed_price", price=7, cat="wine", norm_item="Wine"),
        ],
        "Brewhouse 9th": [
            _raw("All drafts", "dollars_off", amount=1, applies="category", cat="beer", norm_item="Beer"),
            _raw("Well drinks", "fixed_price", price=5, applies="category", cat="cocktail", norm_item="Well Drink"),
            _raw("Wings", "percent_off", amount=50, applies="category", cat="food", norm_item="Wings"),
            _raw("Pretzel Bites", "fixed_price", price=6, cat="food", norm_item="Pretzel"),
            _raw("Ribeye Steak", "fixed_price", price=38, cat="food", norm_item="Steak"),   # dinner menu: must not survive
        ],
        "Casa Grande": [
            _raw("SELECT BEER", "fixed_price", price=6, cat="beer", norm_item="Beer"),
            _raw("LOADED NACHOS", "fixed_price", price=14, cat="food", norm_item="Nachos"),
        ],
    }

    def fake_extract(text, bar, sched):
        if bar == "Flaky Bar":
            raise TimeoutError("model timed out")
        assert "Gift Cards" not in text and "Dinner Menu" not in text and "Ribeye" not in text, \
            ("extractor was handed text outside the happy-hour section", bar)
        return canned[bar]

    pdf_rows = "LOADED NACHOS | 14\nSELECT BEER | 6\nMAKE IT A GRANDE +15\n"
    db = _FakeDB(docs, legacy)
    lines = []
    t = run(db, db.happy_hours.find({"status": "found"}), mode="llm", extract_fn=fake_extract, norm=norm,
            extracted_by="llm:test", fetch_fn=lambda url: pdf_rows, batch="B1", out=lines.append)
    items = db.happy_hour_items.docs
    by = collections.defaultdict(list)
    for i in items:
        by[i["bar_name"]].append(i)

    cd = by["Copper Door Tavern"]
    assert len(cd) == 5 and all(i.get("batch") == "B1" for i in cd), cd
    assert not any(i["raw_item"] in ("Ribeye Steak", "Gift Cards") for i in cd), "legacy rows must be replaced"
    assert {i["normalized_item"] for i in cd} >= {"Lager", "IPA", "Margarita"}, [i["normalized_item"] for i in cd]
    print("PASS bar 1: nav/footer excluded from what the model sees; 5 deals written; legacy junk replaced")

    bh = by["Brewhouse 9th"]
    assert "Ribeye Steak" not in {i["raw_item"] for i in bh}, "dinner item leaked"
    off = next(i for i in bh if i["deal_type"] == "dollars_off")
    assert off["hh_price"] is None and off["amount"] == 1.0 and off["applies_to"] == "category", off
    half = next(i for i in bh if i["deal_type"] == "percent_off")
    assert half["amount"] == 50.0, half
    print("PASS bar 2: model returned a dinner item anyway -> dropped (not in the section); "
          "'$1 off' stored as a discount, 'half-price' as 50%")

    of = by["Olive & Fig"]
    assert [i["raw_item"] for i in of] == ["Hummus Plate"], of
    h3 = next(h for h in db.happy_hours.docs if h["_id"] == 3)
    assert h3["items_status"] == "no_section" and h3["items_needs_review"] is True, h3
    print("PASS bar 3: tab label only -> nothing extracted, old items kept, flagged for review")

    cg = by["Casa Grande"]
    assert {i["raw_item"] for i in cg} == {"SELECT BEER", "LOADED NACHOS"}, cg
    h4 = next(h for h in db.happy_hours.docs if h["_id"] == 4)
    assert h4["items_text_source"] == "pdf_layout", h4
    print("PASS bar 4: PDF re-read as rows (the stored drawing-order text was ignored)")

    assert [i["raw_item"] for i in by["Flaky Bar"]] == ["Old Thing"], by["Flaky Bar"]
    h5 = next(h for h in db.happy_hours.docs if h["_id"] == 5)
    assert h5["items_status"] == "error" and "TimeoutError" in h5["items_error"], h5
    print("PASS bar 5: model error -> the bar's old items are left untouched, error recorded")

    assert t["status_ok"] == 3 and t["status_no_section"] == 1 and t["status_error"] == 1, dict(t)
    assert t["removed"] == 2 and t["dropped_why"].get("name_not_in_text") == 1, dict(t)

    # 3. Dry run changes nothing; --purge-unscoped removes only the no-section bar's old rows.
    snap = (list(db.happy_hour_items.docs), [dict(h) for h in db.happy_hours.docs])
    run(db, db.happy_hours.find({"status": "found"}), mode="llm", extract_fn=fake_extract, norm=norm,
        extracted_by="llm:test", dry_run=True, fetch_fn=lambda url: pdf_rows, batch="B2", out=lambda s: None)
    assert (list(db.happy_hour_items.docs), [dict(h) for h in db.happy_hours.docs]) == snap, "dry run wrote"
    run(db, [d for d in db.happy_hours.find({"_id": 3})], mode="llm", extract_fn=fake_extract, norm=norm,
        extracted_by="llm:test", purge_unscoped=True, batch="B3", out=lambda s: None)
    assert not [i for i in db.happy_hour_items.docs if i["bar_name"] == "Olive & Fig"]
    print("PASS dry run writes nothing; --purge-unscoped drops old items only where no section exists")

    # 4. Rule-based mode end to end, and a re-run is idempotent (same count, new batch id).
    db2 = _FakeDB(docs[:1], [])
    for b in ("R1", "R2"):
        run(db2, db2.happy_hours.find({}), mode="heuristic", extract_fn=None, norm=norm,
            extracted_by="heuristic", batch=b, out=lambda s: None)
    rows = db2.happy_hour_items.docs
    assert rows and all(r["batch"] == "R2" and r["needs_review"] for r in rows), rows[:2]
    print(f"PASS rule-based mode: {len(rows)} deals, all flagged; re-running replaces instead of duplicating")

    # 5. The replace guard: never trade stored items for nothing, for far fewer, or for a copied prompt example.
    good = canned["Copper Door Tavern"]                       # 5 deals that validate against FIX_CHROME
    assert "merlot" not in hh_section.FIX_CHROME.lower() and "select" not in hh_section.FIX_CHROME.lower()
    echoes = [_raw("Merlot", "fixed_price", price=7, cat="wine"), _raw("Chardonnay", "fixed_price", price=7, cat="wine"),
              _raw("Select Beer 6", "fixed_price", price=6, cat="beer")]

    def stored(bar, n, fresh):       # n stored items; the first `fresh` were written by an earlier pass-2 run
        return [dict({"bar_name": bar, "raw_item": f"old {i}", "hh_price": 5.0, "category": "beer"},
                     **({"batch": "OLD"} if i < fresh else {})) for i in range(n)]

    #            bar              stored items        what the model returns   status   items left
    cases = (("Held Empty",     stored("Held Empty", 6, 6),     [],                      "held", 6),
             ("Held Few",       stored("Held Few", 8, 8),       good[:2],                "held", 8),
             ("Held Echo",      stored("Held Echo", 6, 6),      good[:3] + echoes,       "held", 6),
             ("Legacy Empty",   stored("Legacy Empty", 3, 0),   [],                      "held", 3),
             ("Legacy Shrinks", stored("Legacy Shrinks", 9, 0), good[:3],                "ok",   3),
             ("Fresh Keeps",    stored("Fresh Keeps", 6, 6),    good[:5],                "ok",   5),
             ("Small Bar",      stored("Small Bar", 3, 3),      good[:1],                "ok",   1))
    gdocs = [{"_id": 100 + i, "bar_name": c[0], "status": "found", "source_type": "html",
              "source_url": "https://guard.example/happy-hour", "hh_times_raw": "Monday-Friday 4PM - 6PM",
              "menu_text": hh_section.FIX_CHROME} for i, c in enumerate(cases)]
    answers = {c[0]: c[2] for c in cases}
    gold_items = [i for c in cases for i in c[1]]

    def guard_extract(text, bar, sched):
        return answers[bar]

    dry_db = _FakeDB(gdocs, gold_items)
    dry_lines = []
    dt = run(dry_db, dry_db.happy_hours.find({}), mode="llm", extract_fn=guard_extract, norm=norm, extracted_by="llm:test",
             dry_run=True, batch="G1", out=dry_lines.append)
    assert len(dry_db.happy_hour_items.docs) == len(gold_items), "dry run must not write"
    held_lines = [ln for ln in dry_lines if "HELD" in ln]
    assert [ln.split()[0] + " " + ln.split()[1] for ln in held_lines] == ["Held Empty", "Held Few", "Held Echo", "Legacy Empty"], held_lines
    assert dt["status_held"] == 4 and dt["items"] == 3 + 5 + 1 and dt["removed"] == 9 + 6 + 3 and dt["kept_old"] == 6 + 8 + 6 + 3, dict(dt)

    gdb = _FakeDB(gdocs, gold_items)
    gt = run(gdb, gdb.happy_hours.find({}), mode="llm", extract_fn=guard_extract, norm=norm, extracted_by="llm:test",
             batch="G1", out=lambda s: None)
    for bar, _, _, want_status, want_left in cases:
        rows = [i for i in gdb.happy_hour_items.docs if i["bar_name"] == bar]
        hh = next(h for h in gdb.happy_hours.docs if h["bar_name"] == bar)
        assert len(rows) == want_left and hh["items_status"] == want_status, (bar, len(rows), hh["items_status"])
        if want_status == "held":
            assert all(r.get("batch") != "G1" for r in rows) and hh["items_needs_review"] is True and hh["items_hold_reason"], hh
            assert hh["items_count"] == want_left, hh
        else:
            assert all(r.get("batch") == "G1" for r in rows), bar
    assert {h["bar_name"]: h["items_hold_reason"] for h in gdb.happy_hours.docs if h["items_status"] == "held"} == {
        "Held Empty": "no_new_deals", "Held Few": "fewer_than_half_of_previous",
        "Held Echo": "model_copied_prompt_examples", "Legacy Empty": "no_new_deals"}
    forced = _FakeDB(gdocs[:1], stored("Held Empty", 6, 6))
    run(forced, forced.happy_hours.find({}), mode="llm", extract_fn=guard_extract, norm=norm, extracted_by="llm:test",
        batch="G2", force_replace=True, out=lambda s: None)
    assert forced.happy_hour_items.docs == [] and forced.happy_hours.docs[0]["items_status"] == "empty", "--force-replace bypasses the guard"
    print("PASS replace guard: empty result, under half of earlier items, and copied prompt examples all KEEP the old "
          "items and say why; old whole-page junk is still replaced by a smaller clean set; dry run decides the same way")

    for ln in lines[:7]:
        print("  " + ln)
    print("\nOK (pass2 self-test: offline; fake DB + fake model).")


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("Usage")[0].strip(),
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--bar", type=str, default=None, help="Only bars whose name matches this text.")
    ap.add_argument("--neighborhood", type=str, default=None,
                    help='Only bars inside this neighborhood LISTNAME (e.g. "Rittenhouse").')
    ap.add_argument("--limit", type=int, default=0, help="Stop after N bars (applied after the filters).")
    ap.add_argument("--dry-run", action="store_true", help="Show scope and deals, write nothing.")
    ap.add_argument("-v", "--verbose", action="store_true", help="Print every deal and every dropped item.")
    ap.add_argument("--show-scope", action="store_true", help="Print the happy-hour section the model is given.")
    ap.add_argument("--no-llm", action="store_true", help="Use the rule-based parser (everything flagged for review).")
    ap.add_argument("--llm", action="store_true", help="(default; kept so older commands still work)")
    ap.add_argument("--no-refetch", action="store_true", help="Do not re-download PDF sources; use stored text.")
    ap.add_argument("--purge-unscoped", action="store_true",
                    help="Also delete OLD items on bars where no happy-hour section could be found.")
    ap.add_argument("--force-replace", action="store_true",
                    help="Skip the replace guard (it keeps a bar's old items when the new run found nothing, "
                         "far fewer items, or copied the prompt's examples). Only after reading a dry run.")
    ap.add_argument("--stats", action="store_true", help="Item coverage in the DB (read-only).")
    ap.add_argument("--self-test", action="store_true", help="Offline checks; no DB, no model.")
    args = ap.parse_args()

    if args.self_test:
        return _self_test()

    from db import get_db
    db = get_db()
    if args.stats:
        return print_stats(db)

    mode, extract_fn, extracted_by = "heuristic", None, "heuristic"
    if not args.no_llm:
        import llm_client
        import llm_extract
        if not llm_extract.available():
            sys.exit("Can't reach the LLM backend (default: local Ollama). Start Ollama and run "
                     f"`ollama pull {llm_client.DEFAULT_OLLAMA_MODEL}`, or use --no-llm for the rule-based parser.\n"
                     "Check with:  python pass1_llm.py --check-llm")
        mode, extract_fn = "llm", llm_extract.extract_deals
        extracted_by = "llm:" + llm_client.model_name()
        print(f"[pass 2 using {llm_client.provider_info()}; prompt {llm_extract.PROMPT_VERSION}]")
    else:
        print("[pass 2 using the rule-based parser: every deal will be flagged for review]")

    q = {"status": "found"}
    if args.bar:
        q["bar_name"] = {"$regex": re.escape(args.bar), "$options": "i"}
    docs = list(db.happy_hours.find(q))
    if args.neighborhood:
        import pass1_llm
        geoms = pass1_llm.load_neighborhood(args.neighborhood)
        inside = {str(b.get("Name") or "").lower() for b in db.bars.find(
            {"Latitude": {"$exists": True, "$ne": None}}, {"Name": 1, "Latitude": 1, "Longitude": 1})
            if pass1_llm.bar_in_geoms(b, geoms)}
        docs = [d for d in docs if str(d.get("bar_name") or "").lower() in inside]
        print(f"{len(docs)} found happy hour(s) inside {args.neighborhood!r}")
    if args.limit:
        docs = docs[:args.limit]

    t = run(db, docs, mode=mode, extract_fn=extract_fn, norm=DrinkNormalizer(), extracted_by=extracted_by,
            dry_run=args.dry_run, refetch_pdf=not args.no_refetch, purge_unscoped=args.purge_unscoped,
            verbose=args.verbose or args.dry_run, show_scope=args.show_scope,
            force_replace=args.force_replace)
    print(_summary(t, args.dry_run))


if __name__ == "__main__":
    main()
