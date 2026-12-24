"""
hh_section.py - find the HAPPY-HOUR section inside a page's text.

Why this exists: pass 1 stores the whole page as `menu_text`, so a bar's nav bar,
regular menu and footer sit around the happy-hour deals. Reading prices out of all
of it is how a $40 tequila and a $14 hummus ended up labelled as happy-hour items.
This module cuts the page down to the happy-hour part BEFORE anything reads prices.

At its core it answers one question per "happy hour" mention: is this the real
section, or just a label? A real section has a SCHEDULE (a time or a day) and a
DEAL (a price, "$1 off", "half price") within a few lines of the heading. A nav
link or a tab label ("FOOD | DRINKS | HAPPY HOUR") has neither, so it is ignored.
That is the Dizengoff case: the tab says HAPPY HOUR but the priced items under it
belong to the FOOD tab, and taking them would be exactly the contamination we are
removing.

Result scopes (see isolate()):
  anchored        one or more confirmed sections, trimmed at the next regular-menu
                  heading or the footer
  dedicated_whole the source URL is itself a happy-hour page/PDF but no heading was
                  confirmed; the whole body is used (always flagged for review)
  none            nothing trustworthy found; the caller must not extract

Pure standard library: no network, no DB.   CLI:  python hh_section.py --self-test
"""

import re
import sys

MAX_SECTION_CHARS = 6000   # one window; a bigger one is almost certainly swallowing a regular menu
MAX_SECTION_LINES = 150
MAX_TOTAL_CHARS = 9000     # all windows together (what the extractor reads)
MERGE_GAP_LINES = 3

# ── what counts as a mention ────────────────────────────────────────────────────
_PRIMARY = re.compile(r"happy[\s\-]*hours?|\bhh\b", re.I)
_SECONDARY = re.compile(
    r"drink\s+specials?|bar\s+specials?|early[\s\-]*bird|"
    r"after[\s\-]*work\s+(?:specials?|deals?)|late[\s\-]*night\s+(?:specials?|deals?)", re.I)

# ── evidence that a mention is a real section ───────────────────────────────────
_TIME = re.compile(
    r"\b\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)(?![a-z])|\b(?:noon|midnight)\b|\b(?:til|till|until)\s+close\b",
    re.I)
_D = (r"(?:mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|"
      r"fri(?:day)?|sat(?:urday)?|sun(?:day)?)s?")
_DAY = re.compile(r"\b" + _D + r"\b|\bweekdays?\b|\bweekends?\b|\bdaily\b|\bevery\s*day\b|\beveryday\b|\bnightly\b", re.I)
_MONEY = re.compile(
    r"\$\s?\d|\b\d+(?:\.\d+)?\s*(?:%|percent)\s*off\b|\boff\b|half[\s\-]*(?:price|off)|\bbogo\b|"
    r"buy\s+(?:one|1)\b|\b2\s*(?:for|4)\s*1\b", re.I)
# A dot leader ("BEERS ...5", "CHEESE FRIES...5") ends in a price too: allow a number right after 2+ dots.
# 2026-12-23: Urban Village's whole priced list was invisible to the section finder because of it.
_PRICEISH = re.compile(r"\$\s?\d|(?:(?<![\w/.])|(?<=\.\.))\d{1,3}(?:\.\d{1,2})?(?:\s*(?:ea\.?|each))?\s*$", re.I)

# Letter-spaced PDF text ("M O N W E D 5 T O 6 P M"): match on the squeezed line instead.
_TIME_SQ = re.compile(r"\d{1,2}(?::?\d{2})?(?:am|pm)")
_DAY_SQ = re.compile(r"mon|tue|wed|thu|fri|sat|sun")

# A line that talks about the STORE's hours is not a happy-hour schedule.
_STORE_HOURS = re.compile(r"\b(?:open|opens|hours|kitchen|brunch|lunch|dinner|breakfast|delivery|pickup)\b", re.I)

# ── where a section ends ────────────────────────────────────────────────────────
_FOOTER = re.compile(
    r"©|\bcopyright\b|all rights reserved|privacy policy|terms\s*(?:of\s*use|of\s*service|&|and)|powered by|"
    r"web design by|sign up for|\bsubscribe\b|\bnewsletter\b|follow us|\bP\.?A\.?\s+19\d{3}\b", re.I)
_BOUNDARY_STARTS = (
    "dinner", "lunch", "brunch", "breakfast", "dessert", "kids", "children", "entree", "entrée", "mains",
    "main courses", "salads", "sandwiches", "raw bar", "wine list", "beer list", "cocktail menu",
    "drink menu", "bottle service", "catering", "private events", "private dining", "gift cards",
    "reservations", "about us", "our story", "contact", "hours", "location", "locations", "gallery",
    "events", "news", "careers", "join our team", "weekend brunch", "sunday brunch", "takeout",
    "delivery", "order online", "order here", "late night menu", "lunch & dinner", "lunch and dinner",
)

_DEDICATED_URL = re.compile(r"happy[-_ ]?hour|/hh(?:[-_/.]|$)|specials|deals", re.I)


def _is_footer(line):
    return len(line) < 220 and bool(_FOOTER.search(line))


def _is_boundary(line):
    s = line.strip().lower().rstrip(":")
    if not s or len(s.split()) > 5 or re.search(r"\d|\$", s):
        return False
    if _PRIMARY.search(s):          # "Late Night Happy Hour" continues the section
        return False
    return any(s == b or s.startswith(b + " ") for b in _BOUNDARY_STARTS)


def _spaced(line, thr):
    toks = line.split()
    return len(toks) >= 4 and sum(1 for t in toks if len(t) == 1) / len(toks) >= thr


def _squeeze(line):
    return re.sub(r"\s+", "", line).lower()


def _has_time(line):
    return bool(_TIME.search(line)) or (_spaced(line, 0.7) and bool(_TIME_SQ.search(_squeeze(line))))


def _has_day(line):
    return bool(_DAY.search(line)) or (_spaced(line, 0.7) and bool(_DAY_SQ.search(_squeeze(line))))


def _anchor_kind(line):
    if _PRIMARY.search(line) or (_spaced(line, 0.4) and "happyhour" in _squeeze(line)):
        return "primary"
    if _SECONDARY.search(line):
        return "secondary"
    return None


def _alnum(s):
    return re.sub(r"[^a-z0-9]", "", (s or "").lower())


def normalize_lines(text):
    """Clean text into lines. Private-use glyphs (font ligatures a PDF could not map) go away."""
    t = (text or "").replace("\r", "\n")
    t = re.sub(r"[\u00a0\u200b\u200c\u200d\ufeff]", " ", t)
    t = re.sub(r"[\ue000-\uf8ff]", "", t)
    return [re.sub(r"[ \t]+", " ", ln).strip() for ln in t.split("\n")]


def _confirm(lines, i, kind, limit=None):
    """(confirmed, evidence). Real section = a schedule AND a deal near the heading.

    `limit` is the line of the NEXT mention: evidence below it belongs to that mention, not
    this one. Without it a nav link five lines above the real heading borrows the heading's
    schedule and drags the rest of the nav into the section."""
    n = len(lines)
    stop = n if limit is None else min(n, limit)          # exclusive
    lo = max(0, i - 2)
    hi = min(stop - 1, i + 8)
    t = any(_has_time(lines[k]) for k in range(lo, hi + 1))
    d = any(_has_day(lines[k]) for k in range(lo, hi + 1))
    m = any(_MONEY.search(lines[k]) for k in range(max(0, i - 1), min(stop - 1, i + 10) + 1))
    p = sum(1 for k in range(i, min(stop, i + 26)) if _PRICEISH.search(lines[k]))
    ok = (t or d or kind == "hint") and (m or p >= 2)
    return ok, {"time": t, "day": d, "money": m, "priceish": p}


def _window_start(lines, i):
    """Start at the heading, or one schedule line just above it (PDFs put times first)."""
    start = i
    for k in range(i - 1, max(-1, i - 3), -1):
        ln = lines[k]
        if not ln:
            continue
        if (_has_time(ln) or _has_day(ln)) and not _STORE_HOURS.search(ln) \
                and not _is_footer(ln) and not _is_boundary(ln):
            start = k
        break
    return start


def _window_end(lines, start, i):
    """(end_exclusive, capped). Stops at the footer or the next regular-menu heading."""
    chars = 0
    for j in range(i + 1, len(lines)):
        ln = lines[j]
        if ln and (_is_footer(ln) or _is_boundary(ln)):
            return j, False
        chars += len(ln) + 1
        if chars > MAX_SECTION_CHARS or (j - start) > MAX_SECTION_LINES:
            return j, True
    return len(lines), False


def _join(lines, s, e):
    txt = "\n".join(lines[s:e])
    return re.sub(r"\n{3,}", "\n\n", txt).strip()


def isolate(text, source_url="", source_type="", hh_times_raw=""):
    """Return the happy-hour part of `text`.

    {scope, reason, text, windows:[{start,end,score,capped}], anchors, confirmed,
     chars_in, capped}
    """
    lines = normalize_lines(text)
    res = {"scope": "none", "reason": "empty", "text": "", "windows": [], "anchors": 0,
           "confirmed": 0, "chars_in": len(text or ""), "capped": False}
    if not any(lines):
        return res

    hint = _alnum(hh_times_raw)
    anchors = []
    for i, ln in enumerate(lines):
        if not ln:
            continue
        kind = _anchor_kind(ln)
        if kind is None and len(hint) >= 8:
            sq = _alnum(ln)
            if len(sq) >= 8 and (hint in sq or sq in hint):
                kind = "hint"
        if kind:
            anchors.append((i, kind))
    res["anchors"] = len(anchors)

    wins = []
    for idx, (i, kind) in enumerate(anchors):
        # Only a short, heading-like mention (nav link, breadcrumb, sub-heading) competes for
        # the evidence below it. A mention inside a sentence ("...the perfect happy hour?")
        # must not, or a chain of prose mentions strips the schedule off the real heading.
        nxt = next((j for j, _ in anchors[idx + 1:] if len(lines[j].split()) <= 4), None)
        ok, ev = _confirm(lines, i, kind, limit=nxt)
        if not ok:
            continue
        start = _window_start(lines, i)
        end, capped = _window_end(lines, start, i)
        score = (3 if ev["time"] else 0) + (2 if ev["day"] else 0) + (2 if ev["money"] else 0) \
            + min(ev["priceish"], 6) * 0.5
        wins.append({"start": start, "end": end, "score": score, "capped": capped})
    res["confirmed"] = len(wins)

    if wins:
        wins.sort(key=lambda w: w["start"])
        merged = [dict(wins[0])]
        for w in wins[1:]:
            cur = merged[-1]
            if w["start"] <= cur["end"] + MERGE_GAP_LINES:
                cur["end"] = max(cur["end"], w["end"])
                cur["score"] = max(cur["score"], w["score"])
                cur["capped"] = cur["capped"] or w["capped"]
            else:
                merged.append(dict(w))
        # Respect the total budget: best-scoring windows first, then back into page order.
        keep, used = [], 0
        for w in sorted(merged, key=lambda w: -w["score"]):
            size = len(_join(lines, w["start"], w["end"]))
            if keep and used + size > MAX_TOTAL_CHARS:
                continue
            keep.append(w)
            used += size
        keep.sort(key=lambda w: w["start"])
        parts = [_join(lines, w["start"], w["end"]) for w in keep]
        res.update(scope="anchored", reason="confirmed_heading", windows=keep,
                   text="\n\n".join(p for p in parts if p)[:MAX_TOTAL_CHARS],
                   capped=any(w["capped"] for w in keep))
        return res

    dedicated = bool(_DEDICATED_URL.search(source_url or "")) or source_type == "pdf"
    if dedicated:
        # No confirmed heading, but the source itself is a happy-hour page/PDF: use the body
        # between the first line of evidence and the footer.
        first = next((k for k, ln in enumerate(lines)
                      if ln and (_MONEY.search(ln) or _PRICEISH.search(ln) or _has_time(ln))), None)
        priced = sum(1 for ln in lines if ln and _PRICEISH.search(ln))
        if first is not None and (priced >= 3 or any(_has_time(ln) for ln in lines)):
            end = next((k for k in range(first, len(lines)) if lines[k] and _is_footer(lines[k])), len(lines))
            body = _join(lines, max(0, first - 1), end)[:MAX_TOTAL_CHARS]
            if body:
                res.update(scope="dedicated_whole", reason="dedicated_source_no_heading", text=body,
                           windows=[{"start": first, "end": end, "score": 0, "capped": False}])
                return res

    res["reason"] = "unconfirmed_anchor" if anchors else "no_anchor"
    return res


# ── self-test ───────────────────────────────────────────────────────────────────
# Synthetic pages that reproduce the STRUCTURES seen on real bar sites (nav that
# mentions "Happy Hour" four times, a tab label with the wrong menu under it,
# a regular menu right after the deals, letter-spaced PDF text).
FIX_CHROME = """Copper Door Tavern - Happy Hour
Skip to content
Home
Menu
Happy Hour
Events
Gift Cards

Menu
Happy Hour
Events
Reservations

Happy Hour
Monday-Friday 4PM - 6PM
COCKTAILS
Old Fashioned
$9
Bourbon, bitters, orange
House Margarita
$8
BEER
Yuengling Lager
$4
Local IPA
$6
WINE
House Red or White
$7

Copper Door Tavern
12 Market St, Philadelphia, PA 19106
Privacy Policy
"""

FIX_MIXED_MENU = """Brewhouse 9th
About Us
Weekday Happy Hour
Mon-Thu 3-6pm. $1 off all drafts • $5 well drinks • half-price wings
Pretzel Bites $6
Fish Tacos $7
Dinner Menu
Ribeye Steak 38
Salmon 29
Crab Cake 31
Desserts
Cheesecake 9
"""

FIX_TAB_LABEL = """Olive & Fig
Order Here
FOOD
DRINKS
HAPPY HOUR
Hummus Plate
$
14
Falafel Wrap
$
13
Shakshuka
$
16
"""

FIX_LETTERSPACED = """H A P PY HOUR MENU
M O N W E D 5 T O 6 P M | T H U R F R I 3 T O 6 P M
wine | beer
HOUSE WINE | 8
SELECT BEER | 6
LOADED NACHOS | 14
"""

FIX_HOMEPAGE = """Welcome to Rooftop 18
A neighborhood bar with a view of the skyline and a long, long story about how it started.
Hours
Open daily 11am - 11pm
Happy Hour is Monday through Friday from 4-6pm: $5 drafts, $7 wells and $8 house wine.
Private Events
Book your next party with us, we have room for sixty guests.
Reservations
"""

FIX_DEDICATED_NO_HEADING = """Menu
Draft Beer 5
Well Drinks 6
House Wine 7
Wings 8
"""

FIX_HINT_ONLY = """Daily Specials
Mon-Fri 4-6pm
$5 drafts
$7 wells
Catering
"""

FIX_REAL_PAGE_PROSE = """Happy Hour
Home > Happy Hour
Monday through Friday 5pm to 7pm
What makes the perfect happy hour? We asked ourselves that for a long time.
$1 off all draft and bottled beer • $7 Merlot and Chardonnay • $7 Well Drinks
Happy Hour Menu 5pm to 7pm EVERYDAY
Hummus - chick pea puree, served with pita $8.00
Wings - served with carrots and celery $8.00
Copyright © 2026 | Web design by Someone
"""


def _self_test():
    def has(res, *needles):
        return all(n in res["text"] for n in needles)

    def lacks(res, *needles):
        return all(n not in res["text"] for n in needles)

    r = isolate(FIX_CHROME, source_url="https://x.com/happy-hour")
    assert r["scope"] == "anchored" and r["confirmed"] >= 1, r
    assert r["anchors"] >= 4 and r["confirmed"] == 1, ("only the real heading may confirm", r["confirmed"], r["anchors"])
    assert has(r, "Old Fashioned", "Yuengling Lager", "House Red or White", "Monday-Friday"), r["text"]
    assert lacks(r, "Gift Cards", "Skip to content", "Philadelphia, PA", "Privacy", "Events", "Reservations"), r["text"]
    assert r["text"].startswith("Happy Hour\nMonday-Friday"), repr(r["text"][:40])
    print("PASS nav + footer trimmed; nav 'Happy Hour' links ignored "
          f"({r['confirmed']} of {r['anchors']} mentions confirmed, {len(r['text'])} of {r['chars_in']} chars kept)")

    r = isolate(FIX_MIXED_MENU)
    assert r["scope"] == "anchored", r
    assert has(r, "$1 off all drafts", "Pretzel Bites", "Fish Tacos"), r["text"]
    assert lacks(r, "Ribeye", "Salmon", "Crab Cake", "Cheesecake"), r["text"]
    print("PASS regular menu after the deals is excluded (stops at 'Dinner Menu')")

    r = isolate(FIX_TAB_LABEL)
    assert r["scope"] == "none" and r["reason"] == "unconfirmed_anchor", r
    print("PASS tab label with the FOOD menu under it is rejected (no schedule, no deal)")

    r = isolate(FIX_LETTERSPACED, source_type="pdf")
    assert r["scope"] == "anchored", r
    assert has(r, "M O N W E D", "LOADED NACHOS", "SELECT BEER"), r["text"]
    print("PASS letter-spaced PDF heading + schedule recognised")

    r = isolate(FIX_HOMEPAGE)
    assert r["scope"] == "anchored", r
    assert has(r, "$5 drafts") and lacks(r, "Open daily", "Private Events", "sixty guests"), r["text"]
    print("PASS one paragraph on a homepage is isolated (store hours above it are not pulled in)")

    r = isolate(FIX_DEDICATED_NO_HEADING, source_url="https://x.com/happy-hour")
    assert r["scope"] == "dedicated_whole", r
    assert has(r, "Draft Beer 5", "Wings 8"), r["text"]
    r2 = isolate(FIX_DEDICATED_NO_HEADING, source_url="https://x.com/menu")
    assert r2["scope"] == "none", r2
    print("PASS dedicated happy-hour URL falls back to the whole body; an ordinary /menu URL does not")

    r = isolate(FIX_HINT_ONLY, hh_times_raw="Mon-Fri 4-6pm")
    assert r["scope"] == "anchored" and has(r, "$5 drafts") and lacks(r, "Catering"), r
    r2 = isolate(FIX_HINT_ONLY)
    assert r2["scope"] == "none", r2
    print("PASS pass-1's schedule text finds a section that never says 'happy hour'")

    r = isolate(FIX_REAL_PAGE_PROSE)
    assert r["scope"] == "anchored" and has(r, "$1 off all draft", "Merlot", "Hummus") and lacks(r, "Copyright"), r
    assert has(r, "Monday through Friday 5pm to 7pm"), ("schedule line must stay with the heading", r["text"])
    print("PASS drinks line + separate food menu on one page both kept, schedule line retained")

    assert isolate("")["scope"] == "none" and isolate(None)["scope"] == "none"
    big = "Happy Hour Mon-Fri 4-6pm $5 drafts\n" + "\n".join(f"Item {i} {i}" for i in range(2000))
    r = isolate(big)
    assert r["scope"] == "anchored" and r["capped"] and len(r["text"]) <= MAX_TOTAL_CHARS, (r["scope"], r["capped"], len(r["text"]))
    print("PASS runaway section is capped and flagged")

    # dot-leader prices (Urban Village, 2026-12-23): no "$", number after "..."
    dots = ("TRIVIA NIGHT: EVERY THURSDAY STARTING AT 8PM\nHAPPY HOUR\nMONDAY-FRIDAY 3PM-6PM\nDRINKS\n"
            "\"MONEY\" LIGHT PILSNER ...4\nBEERS ...5\nAPEROL SPRITZ ...6\nCHEESE FRIES...5\nFOOD\nBEER\nGROUP DINING\n"
            "KITCHEN HOURS\nSUNDAY - THURSDAY\n12pm - 10pm")
    r = isolate(dots)
    assert r["scope"] == "anchored" and "BEERS ...5" in r["text"] and "CHEESE FRIES...5" in r["text"], r
    assert isolate("HAPPY HOUR\nMONDAY-FRIDAY 3PM-6PM\nOur chef trained for 1.5 years\nWe opened in 2.5")["scope"] == "none", \
        "a single dot before a digit (a decimal) is not a dot leader"
    print("PASS dot-leader prices confirm a section; decimals do not")
    print("\nOK (hh_section self-test: offline, no network/DB).")


if __name__ == "__main__":
    if "--self-test" in sys.argv:
        _self_test()
    else:
        print("Use --self-test, or import hh_section.isolate().")
