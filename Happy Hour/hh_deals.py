"""
hh_deals.py - turn extracted happy-hour deals into rows you can trust.

A model reads the happy-hour section (see hh_section.py) and proposes deals. This module
decides which of them survive. At its core it is one rule: **every name and every number
must literally appear in the section text.** A small local model will occasionally invent
an item or a price; this is the check that throws those away.

Deal types (what a "price" actually means differs, and mixing them is how
"$1 off all draft beer" once became "$5 beer"):
  fixed_price   an item or group sells at one price      "$7 Well Drinks", "Select Beer 6"
  dollars_off   a discount in dollars                    "$1 off all draft"
  percent_off   a percentage (half price = 50)           "half-price wings"
  bogo          buy one get one / 2-for-1                "2 for 1 drafts"

Also holds the rule-based fallback parser (used with --no-llm and in tests) and the legacy
"name ... price" line parser it builds on. Pure standard library.
CLI: python hh_deals.py --self-test
"""

import re
import sys

DEAL_TYPES = ("fixed_price", "dollars_off", "percent_off", "bogo")
CATEGORIES = ("beer", "wine", "cocktail", "seltzer", "cider", "spirit", "food", "other")
DRINK_CATS = {"beer", "wine", "cocktail", "seltzer", "cider", "spirit"}

PRICE_MIN, PRICE_MAX = 1.0, 60.0       # outside this a "price" is a typo, a year, or a platter
OFF_MIN, OFF_MAX = 0.5, 15.0
PCT_MIN, PCT_MAX = 10.0, 90.0
MANY_DEALS = 40                        # more than this from one section means the scope was too wide

# ── legacy "name ... price" parser (moved here from pass2_extract.py, unchanged) ─────────
SECTION_WORDS = {
    "cocktails", "cocktail", "wine", "wines", "beer", "beers", "draft", "drafts",
    "draught", "bottles", "cans", "bottle", "can", "snacks", "food", "bites",
    "spirits", "drinks", "menu", "happy hour", "shareables", "starters", "sides",
    "by the glass", "specials", "featured", "seltzers", "on tap", "to share",
    "small plates", "apps", "appetizers", "desserts",
}


def _is_caps(s):
    letters = [c for c in s if c.isalpha()]
    if len(letters) < 2:
        return False
    return sum(1 for c in letters if c.isupper()) / len(letters) >= 0.7


def _line_price(line):
    """(price|None, core_without_price). Strips ABV (4.1%) and a trailing price."""
    s = re.sub(r"\d{1,2}(?:\.\d)?\s*%", " ", line)
    m = re.search(r"\$?\s*(\d{1,3}(?:\.\d{1,2})?)\s*(?:ea\.?|each|/ea)?\s*$", s.strip())
    if not m:
        return None, s.strip()
    try:
        price = float(m.group(1))
    except ValueError:
        return None, s.strip()
    core = s[:s.rstrip().rfind(m.group(0).strip())].strip(" .|-–—\t")
    return price, core


def extract_items(text):
    """Yield (name, price). Handles a name over several caps lines with the price at the end."""
    seen, out = set(), []
    name_parts, desc_seen = [], False

    def emit(name, price):
        name = re.sub(r"\s{2,}", " ", name).strip(" .,-–—|")
        if len(name) < 2 or not (PRICE_MIN <= price <= PRICE_MAX):
            return
        key = (name.lower(), price)
        if key not in seen:
            seen.add(key)
            out.append((name, price))

    for raw in (text or "").splitlines():
        line = raw.strip()
        if not line:
            continue
        price, core = _line_price(line)
        if price is None and core.lower() in SECTION_WORDS:
            name_parts, desc_seen = [], False
            continue
        caps = _is_caps(core)
        if price is None:
            if caps:
                if desc_seen:
                    name_parts = []
                name_parts.append(core)
                desc_seen = False
            else:
                desc_seen = True
            continue
        if name_parts:
            if caps:
                name_parts.append(core)
            emit(" ".join(name_parts), price)
        elif core:
            emit(core, price)
        name_parts, desc_seen = [], False
    for item, price in out:
        yield item, price


TIME_RANGE_RE = re.compile(
    r"(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\s*(?:-|–|—|to|until|til)\s*(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)", re.I)
DAY_PHRASE_RE = re.compile(
    r"(every\s*day|daily|weekdays?|weekends?|"
    r"(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*(?:\s*[-–—to&,/]+\s*(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*)*)", re.I)


def extract_hh_time(text):
    """First 'days + time range' line, or None. (Pass 1 owns schedules now; kept for tests.)"""
    for raw in (text or "").splitlines():
        line = raw.strip()
        m = TIME_RANGE_RE.search(line)
        if not m:
            continue
        days = DAY_PHRASE_RE.search(line)
        return {"hh_times_raw": line[:160], "hh_days": days.group(0).strip() if days else None,
                "hh_start": m.group(1).strip(), "hh_end": m.group(2).strip()}
    return None


# ── coercion + validation ────────────────────────────────────────────────────────────────
def _num(v):
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    return x if x > 0 else None


def _title(s):
    s = re.sub(r"\s+", " ", str(s or "")).strip(" -–—•|:;,.")
    # Small-caps styling flattens to "hIGH nOTE mALBEC": fix each such word to "High", "Note".
    s = re.sub(r"\b([a-z])([A-Z]{2,})\b", lambda m: m.group(1).upper() + m.group(2).lower(), s)
    if s and (s.islower() or s.isupper()):
        s = s.title()
    return re.sub(r"\bIpa\b", "IPA", s)


def coerce(raw):
    """One raw model item -> a clean deal dict, or None if it is unusable."""
    if not isinstance(raw, dict):
        return None
    name = re.sub(r"\s+", " ", str(raw.get("name") or "")).strip(" -–—•|:;,.")
    dt = str(raw.get("deal_type") or "").strip().lower()
    if not name or dt not in DEAL_TYPES:
        return None
    cat = str(raw.get("category") or "other").strip().lower()
    if cat not in CATEGORIES:
        cat = "other"
    applies = "category" if str(raw.get("applies_to") or "").strip().lower() == "category" else "item"
    return {
        "name": name,
        "deal_type": dt,
        "price": _num(raw.get("price")) if dt == "fixed_price" else None,
        "amount": _num(raw.get("amount")) if dt in ("dollars_off", "percent_off") else None,
        "applies_to": applies,
        "category": cat,
        "normalized_item": _title(raw.get("normalized_item")) or _title(name),
        "note": re.sub(r"\s+", " ", str(raw.get("note") or "")).strip()[:120],
        "confidence": 0.85,
        "needs_review": False,
        "review_reasons": [],
    }


def _bounds_problem(d):
    t = d["deal_type"]
    if t == "fixed_price":
        if d["price"] is None:
            return "no_price"
        if not (PRICE_MIN <= d["price"] <= PRICE_MAX):
            return "price_out_of_range"
    elif t == "dollars_off":
        if d["amount"] is None:
            return "no_amount"
        if not (OFF_MIN <= d["amount"] <= OFF_MAX):
            return "amount_out_of_range"
    elif t == "percent_off":
        if d["amount"] is None:
            return "no_amount"
        if not (PCT_MIN <= d["amount"] <= PCT_MAX):
            return "percent_out_of_range"
    return None


_STOP = {"all", "the", "and", "with", "our", "your", "any", "per", "for", "off", "half", "price",
         "drinks", "drink", "special", "specials", "happy", "hour", "hours", "menu", "select",
         "selection", "daily", "every", "each"}


def _tokens(s):
    return re.findall(r"[a-z0-9]+", s.lower())


def _name_grounded(name, text_lc, text_sq):
    toks = [t for t in _tokens(name) if len(t) >= 3 and t not in _STOP] or [t for t in _tokens(name) if len(t) >= 2]
    if not toks:
        return False
    return sum(1 for t in toks if t in text_lc or t in text_sq) / len(toks) >= 0.6


def _num_in_text(x, text):
    for f in {f"{x:g}", f"{x:.2f}", f"{x:.1f}"}:
        if re.search(r"(?<![\d.])" + re.escape(f) + r"(?!\d)", text):
            return True
    return False


def _numbers_grounded(d, text, text_lc):
    t = d["deal_type"]
    if t == "fixed_price":
        return _num_in_text(d["price"], text)
    if t == "dollars_off":
        return _num_in_text(d["amount"], text)
    if t == "percent_off":
        return _num_in_text(d["amount"], text) or (d["amount"] == 50 and bool(re.search(r"half|1/2", text_lc)))
    if t == "bogo":
        return bool(re.search(r"bogo|buy\s+(?:one|1)|2\s*(?:for|4)\s*1|two\s+for\s+(?:one|1)|b1g1", text_lc))
    return False


def validate(raw_deals, text):
    """Keep deals that are well-formed AND traceable to `text`. -> (kept, dropped[(name, why)])."""
    text = text or ""
    text_lc = text.lower()
    text_sq = re.sub(r"[^a-z0-9]", "", text_lc)
    kept, dropped, seen = [], [], set()
    for raw in raw_deals or []:
        d = coerce(raw)
        if d is None:
            dropped.append((str(raw.get("name") if isinstance(raw, dict) else raw)[:40], "unreadable"))
            continue
        why = _bounds_problem(d)
        if why:
            dropped.append((d["name"], why))
            continue
        if not _name_grounded(d["name"], text_lc, text_sq):
            dropped.append((d["name"], "name_not_in_text"))
            continue
        if not _numbers_grounded(d, text, text_lc):
            dropped.append((d["name"], "number_not_in_text"))
            continue
        key = (d["name"].lower(), d["deal_type"], d["price"], d["amount"])
        if key in seen:
            continue
        seen.add(key)
        kept.append(d)
    return kept, dropped


def _flag(d, reason):
    d["needs_review"] = True
    if reason not in d["review_reasons"]:
        d["review_reasons"].append(reason)
    d["confidence"] = min(d["confidence"], 0.6)


def canonicalize(deals, norm, trust_normalizer=False):
    """Align category / normalized_item with the shared drink vocabulary (drink_normalizer).

    The model's category wins (it reads context: 'sour cream' is not a sour beer). The
    normalizer supplies the canonical NAME when both agree, so 'Pale Lager', 'lager' and
    'Light Lager' do not become three different filter values. With trust_normalizer (the
    rule-based path has no other source) it also supplies the category."""
    for d in deals:
        n = norm.normalize(d["name"])
        strong = n["category"] != "other" and n["confidence"] >= 0.85
        if trust_normalizer:
            d["category"] = n["category"]
            d["normalized_item"] = n["normalized_item"] or d["normalized_item"]
        elif d["category"] == "other" and strong:
            d["category"], d["normalized_item"] = n["category"], n["normalized_item"]
        elif strong and n["category"] == d["category"]:
            d["normalized_item"] = n["normalized_item"]
        elif strong and n["category"] in DRINK_CATS and d["category"] in DRINK_CATS:
            _flag(d, "category_disagrees_with_normalizer")
        if d["category"] == "other":
            _flag(d, "uncategorised")
        t, p = d["deal_type"], d["price"]
        if t == "fixed_price" and p is not None:
            if d["category"] in DRINK_CATS and (p < 2 or p > 30):
                _flag(d, "unusual_price")
            elif d["category"] == "food" and p > 40:
                _flag(d, "unusual_price")
    return deals


def apply_scope_flags(deals, scope):
    """Distrust deals more when the section itself is a guess."""
    if scope.get("scope") == "dedicated_whole":
        for d in deals:
            _flag(d, "whole_page_scope")
    if scope.get("capped"):
        for d in deals:
            _flag(d, "scope_capped")
    if len(deals) > MANY_DEALS:
        for d in deals:
            _flag(d, "too_many_deals_for_one_section")
    return deals


def to_item_docs(deals, *, bar_name, source_url, time_window, scope, extracted_by, batch, now_iso):
    """Deals -> happy_hour_items documents. hh_price stays for older readers (fixed_price only)."""
    rows = []
    for d in deals:
        rows.append({
            "bar_name": bar_name,
            "source_url": source_url,
            "raw_item": d["name"],
            "hh_price": d["price"] if d["deal_type"] == "fixed_price" else None,
            "deal_type": d["deal_type"],
            "amount": d["amount"],
            "applies_to": d["applies_to"],
            "note": d["note"] or None,
            "category": d["category"],
            "normalized_item": d["normalized_item"],
            "confidence": round(d["confidence"], 2),
            "needs_review": bool(d["needs_review"]),
            "review_reason": ",".join(d["review_reasons"]) or None,
            "time_window": time_window,
            "scope": scope,
            "extracted_by": extracted_by,
            "batch": batch,
            "extracted_at": now_iso,
        })
    return rows


# ── rule-based fallback parser (no model) ────────────────────────────────────────────────
_OFF_DOLLAR = re.compile(r"\$\s?(\d+(?:\.\d{1,2})?)\s*off\s+(?:of\s+)?(?:all\s+|any\s+|every\s+)?(.+)", re.I)
_OFF_PCT = re.compile(r"(\d{1,2})\s*%\s*off\s+(?:of\s+)?(?:all\s+|any\s+)?(.+)", re.I)
_HALF = re.compile(r"(?:half|1/2)[\s\-]*(?:price|off)\s+(?:on\s+)?(?:all\s+)?(.+)", re.I)
_BOGO = re.compile(r"(?:bogo|buy\s+one\s+get\s+one(?:\s+free)?|2\s*(?:for|4)\s*1)\s+(?:on\s+)?(.+)", re.I)
_LEAD_PRICE = re.compile(r"^\$\s?(\d+(?:\.\d{1,2})?)\s+(?!off\b)(.+)$", re.I)
_PRICE_CELL = re.compile(r"^\$?\s*(\d{1,3}(?:\.\d{1,2})?)(?:\s*/\s*(\d{1,3}(?:\.\d{1,2})?))?\s*(?:ea\.?|each)?$", re.I)


def _clean_name(s, limit=60):
    s = re.split(r"\s[–—-]\s", s, maxsplit=1)[0]            # drop "– description"
    s = re.sub(r"\s+", " ", s).strip(" .,;:-–—•|()")
    return s[:limit].strip()


def _mk(name, dt, price=None, amount=None, applies="item", note=""):
    return {"name": name, "deal_type": dt, "price": price, "amount": amount, "applies_to": applies,
            "category": "other", "normalized_item": _title(name), "note": note,
            "confidence": 0.5, "needs_review": True, "review_reasons": ["rule_based_parser"]}


def _segment_deals(seg):
    seg = seg.strip(" .;•·")
    if not seg:
        return []
    m = _OFF_DOLLAR.search(seg)
    if m:
        a = float(m.group(1))
        return [_mk(_clean_name(m.group(2)), "dollars_off", amount=a, applies="category")] if OFF_MIN <= a <= OFF_MAX else []
    m = _OFF_PCT.search(seg)
    if m:
        a = float(m.group(1))
        return [_mk(_clean_name(m.group(2)), "percent_off", amount=a, applies="category")] if PCT_MIN <= a <= PCT_MAX else []
    m = _HALF.search(seg)
    if m:
        return [_mk(_clean_name(m.group(1)), "percent_off", amount=50.0, applies="category")]
    m = _BOGO.search(seg)
    if m:
        return [_mk(_clean_name(m.group(1)), "bogo", applies="category")]
    m = _LEAD_PRICE.match(seg)
    if m:
        price, rest = float(m.group(1)), _clean_name(m.group(2))
        if not (PRICE_MIN <= price <= PRICE_MAX) or not rest:
            return []
        parts = [p.strip() for p in re.split(r"\s+and\s+|\s*/\s*|,\s*", rest) if p.strip()]
        group_words = ("drinks", "beers", "draft", "drafts", "cocktails", "wine", "wines", "wells", "shots", "bottles")
        if len(parts) > 1 and all(len(p.split()) <= 3 for p in parts) \
                and not any(w in rest.lower() for w in group_words):
            return [_mk(p, "fixed_price", price=price) for p in parts]
        applies = "category" if any(w in rest.lower() for w in group_words) else "item"
        return [_mk(rest, "fixed_price", price=price, applies=applies)]
    return []


def _row_deals(line):
    """PDF rows from pdf_text.py: 'NAME | 14 | OTHER NAME | 10/38' -> deals."""
    cells = [c.strip() for c in line.split(" | ")]
    out, last = [], None
    for c in cells:
        pm = _PRICE_CELL.match(c)
        if pm and last:
            price = float(pm.group(1))
            note = f"glass {pm.group(1)} / bottle {pm.group(2)}" if pm.group(2) else ""
            if PRICE_MIN <= price <= PRICE_MAX:
                out.append(_mk(_clean_name(last), "fixed_price", price=price, note=note))
            last = None
        elif not pm and len(c.split()) <= 7 and re.search(r"[A-Za-z]", c):
            last = c
    return out


_PRICE_ONLY = re.compile(r"^\$?\s*\d{1,3}(?:\.\d{1,2})?$")
_UPCHARGE = re.compile(r"\+\s*\$?\d+(?:\.\d{1,2})?\s*$|^\s*(?:add|make it|upgrade)\b.*\d", re.I)


def _join_price_lines(text):
    """'Old Fashioned' / '$9' on two lines -> 'Old Fashioned $9'. Many sites print the price
    under the name. Only joins when the line above is a short name (no digits, no price)."""
    out = []
    for raw in (text or "").splitlines():
        line = raw.strip()
        if not line:
            out.append("")
            continue
        if _PRICE_ONLY.match(line) and out:
            k = len(out) - 1
            while k >= 0 and not out[k]:
                k -= 1
            prev = out[k] if k >= 0 else ""
            if prev and len(prev.split()) <= 6 and not re.search(r"\d|\$|\|", prev) \
                    and prev.lower().rstrip(":") not in SECTION_WORDS:
                out[k] = f"{prev} {line if line.startswith('$') else '$' + line}"
                continue
        out.append(line)
    return out


def heuristic_deals(text):
    """Rule-based parse of an already-scoped section. Always flagged for review."""
    deals, rest = [], []
    for raw in _join_price_lines(text):
        line = raw.strip()
        if not line:
            continue
        if _UPCHARGE.search(line):          # "MAKE IT A GRANDE +15", "add chicken +7": an extra, not a deal
            continue
        got = []
        if " | " in line:
            got = _row_deals(line)
        if not got:
            for seg in re.split(r"[•·]", line):
                got += _segment_deals(seg)
        if got:
            deals += got
        else:
            rest.append(line)
    for name, price in extract_items("\n".join(rest)):
        deals.append(_mk(_clean_name(name), "fixed_price", price=price))
    seen, out = set(), []
    for d in deals:
        if not d["name"]:
            continue
        key = (d["name"].lower(), d["deal_type"], d["price"], d["amount"])
        if key not in seen:
            seen.add(key)
            out.append(d)
    return out


# ── self-test ─────────────────────────────────────────────────────────────────────────────
def _self_test():
    from drink_normalizer import DrinkNormalizer
    norm = DrinkNormalizer()

    text = ("$1 off all draft and bottled beer • $7 Merlot and Chardonnay • $7 Well Drinks\n"
            "Wings - served with carrots $8.00\nLoaded Nachos 14\nMargarita 10/40\n")
    raw = [
        {"name": "All draft and bottled beer", "deal_type": "dollars_off", "price": 0, "amount": 1,
         "applies_to": "category", "category": "beer", "normalized_item": "beer", "note": ""},
        {"name": "Merlot", "deal_type": "fixed_price", "price": 7, "amount": 0, "applies_to": "item",
         "category": "wine", "normalized_item": "Merlot", "note": ""},
        {"name": "Chardonnay", "deal_type": "fixed_price", "price": 7, "amount": 0, "applies_to": "item",
         "category": "wine", "normalized_item": "Chardonnay", "note": ""},
        {"name": "Well drinks", "deal_type": "fixed_price", "price": 7, "amount": 0, "applies_to": "category",
         "category": "cocktail", "normalized_item": "well drink", "note": ""},
        {"name": "Wings", "deal_type": "fixed_price", "price": 8, "amount": 0, "applies_to": "item",
         "category": "food", "normalized_item": "wings", "note": ""},
        {"name": "Margarita", "deal_type": "fixed_price", "price": 10, "amount": 0, "applies_to": "item",
         "category": "cocktail", "normalized_item": "Margarita", "note": "glass 10 / bottle 40"},
        # things a small model invents or gets wrong:
        {"name": "Truffle Fries", "deal_type": "fixed_price", "price": 9, "amount": 0, "applies_to": "item",
         "category": "food", "normalized_item": "fries", "note": ""},                    # not in text
        {"name": "Wings", "deal_type": "fixed_price", "price": 12, "amount": 0, "applies_to": "item",
         "category": "food", "normalized_item": "wings", "note": ""},                    # price not in text
        {"name": "Mystery", "deal_type": "dollars_off", "price": 0, "amount": 99, "applies_to": "item",
         "category": "beer", "normalized_item": "", "note": ""},                         # absurd amount
        {"name": "Wings", "deal_type": "fixed_price", "price": 8, "amount": 0, "applies_to": "item",
         "category": "food", "normalized_item": "wings", "note": ""},                    # duplicate
        {"name": "Nachos", "deal_type": "weird_type", "price": 14},                      # bad enum
    ]
    kept, dropped = validate(raw, text)
    names = [(d["name"], d["deal_type"]) for d in kept]
    assert ("All draft and bottled beer", "dollars_off") in names and len(kept) == 6, names
    why = dict((n, w) for n, w in dropped)
    assert why.get("Truffle Fries") == "name_not_in_text", dropped
    assert why.get("Mystery") == "amount_out_of_range", dropped
    assert sum(1 for n, w in dropped if n == "Wings" and w == "number_not_in_text") == 1, dropped
    assert any(w == "unreadable" for _, w in dropped), dropped
    off = next(d for d in kept if d["deal_type"] == "dollars_off")
    assert off["price"] is None and off["amount"] == 1.0, off
    print(f"PASS validation: {len(kept)} kept; dropped {[(n, w) for n, w in dropped]}")

    deals = canonicalize(kept, norm)
    by = {d["name"]: d for d in deals}
    assert by["Margarita"]["normalized_item"] == "Margarita" and by["Margarita"]["note"].startswith("glass 10")
    assert by["Merlot"]["category"] == "wine" and by["Wings"]["category"] == "food"
    print("PASS canonicalize keeps model category, aligns names with the shared vocabulary")

    # decoy the lexicon gets wrong: 'sour cream' is not a sour beer. The model (food) must win.
    decoy = coerce({"name": "Perogies sour cream", "deal_type": "fixed_price", "price": 8, "category": "food"})
    canonicalize([decoy], norm)
    assert decoy["category"] == "food" and not decoy["needs_review"], decoy
    odd = coerce({"name": "Clase Azul Reposado", "deal_type": "fixed_price", "price": 40, "category": "spirit"})
    canonicalize([odd], norm)
    assert odd["needs_review"] and "unusual_price" in odd["review_reasons"], odd
    print("PASS lexicon false positive does not override the model; $40 drink is flagged")

    hd = heuristic_deals(text)
    got = {(d["name"], d["deal_type"], d["price"], d["amount"]) for d in hd}
    assert ("draft and bottled beer", "dollars_off", None, 1.0) in got, got
    assert ("Merlot", "fixed_price", 7.0, None) in got and ("Chardonnay", "fixed_price", 7.0, None) in got, got
    assert ("Well Drinks", "fixed_price", 7.0, None) in got, got
    assert ("Wings", "fixed_price", 8.0, None) in got, got
    assert all(d["needs_review"] for d in hd)
    print("PASS rule-based parser: '$1 off' is a discount (not a $1 beer); 'Merlot and Chardonnay' splits")

    rows = heuristic_deals("LA CLASICA | 10/40 | DAILY WINE | 10/38\nSELECT BEER | 6\nLOADED NACHOS | 14\n"
                           "TACO TUESDAY | $4 off all taco plates\n")
    g = {(d["name"], d["price"]) for d in rows if d["deal_type"] == "fixed_price"}
    assert ("LA CLASICA", 10.0) in g and ("DAILY WINE", 10.0) in g and ("SELECT BEER", 6.0) in g, g
    assert any(d["note"] == "glass 10 / bottle 40" for d in rows), rows
    print("PASS PDF rows ('NAME | 14 | NAME | 10/38') pair names with prices, glass/bottle noted")

    d = to_item_docs(canonicalize(validate(raw[:1], text)[0], norm), bar_name="X", source_url="u",
                     time_window="Mon-Fri", scope="anchored", extracted_by="llm:test", batch="b1",
                     now_iso="2026-01-01T00:00:00Z")[0]
    assert d["hh_price"] is None and d["deal_type"] == "dollars_off" and d["amount"] == 1.0 and d["batch"] == "b1", d
    print("PASS item documents: discounts carry amount, hh_price only for fixed prices")
    print("\nOK (hh_deals self-test: offline).")


if __name__ == "__main__":
    if "--self-test" in sys.argv:
        _self_test()
    else:
        print("Use --self-test, or import hh_deals.")
