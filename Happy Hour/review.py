"""
review.py - an internal dashboard to review happy-hour answers and record WHY they are wrong.

At its core: **every answer about a bar (a draft, a model's output, or what the database holds now)
is shown next to the page text it came from; you fix what is wrong in place, and the fixes are
turned into labeled lessons.** The correction is the gold answer; the difference between the
answer and the correction is the lesson. Nothing here calls a model or touches Mongo.

    python review.py                 # open http://127.0.0.1:8770/
    python review.py --self-test     # offline checks, temp folder

Whose answer can you review (the tabs on each bar):
  draft          bakeoff/teacher_draft.jsonl   first drafts written by Claude
  run:<model>    bakeoff/runs/<model>.json     what a model produced in `bakeoff.py run`
  db             sample.jsonl                  what the database holds now

What you do for each bar: fix the answer (the verdict, the link, each window line, each deal line,
add anything missed), add a note, and say what rule would have prevented the mistake. Tick
"verified" if you checked the real site: that also saves the corrected answer as the gold answer
(bakeoff/gold.jsonl) that `bakeoff.py score` grades models against.

Files written (all under bakeoff/):
  review.jsonl   one record per (bar, answer reviewed): the original, your correction, error types, notes
  lessons.md     rewritten after every save: error counts, before -> after, your rules.  READ THIS
                 FILE to update hh_knowledge.md and the few-shot examples.
  gold.jsonl     only when "verified" is ticked (same file the labeler writes; do not run both at once)

Error types are worked out from the edit, so you don't have to pick them: a changed price is
wrong_price, a changed category is wrong_category, a deleted row is an extra deal (you pick why),
a new row is a missed deal, and so on.
"""

import argparse
import collections
import datetime
import json
import os
import re
import sys
import tempfile
import threading
from urllib.parse import parse_qs, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import bakeoff as B  # noqa: E402  (importing has no side effects; its main() is guarded)

# ── settings ─────────────────────────────────────────────────────────────────────────────────
PORT = 8770
DRAFT_FILE = "teacher_draft.jsonl"          # looked up in the data folder
MAX_BODY = 200_000
REMOVE_REASONS = ("not_a_deal", "other_location", "invented", "duplicate", "other")
ERROR_HELP = collections.OrderedDict([
    ("wrong_verdict_false_positive", "said there is a happy hour; there is not"),
    ("wrong_verdict_false_negative", "said there is no happy hour; there is"),
    ("wrong_link", "pointed at the wrong page"),
    ("wrong_days", "right window, wrong days"),
    ("wrong_time", "right window, wrong start or end time"),
    ("extra_window", "a window that should not be there"),
    ("missed_window", "a window that was left out"),
    ("wrong_name", "the item name was wrong"),
    ("wrong_type", "wrong deal type (fixed price vs dollars off vs percent vs bogo)"),
    ("wrong_price", "wrong price on a fixed-price deal"),
    ("wrong_amount", "wrong dollars-off or percent amount"),
    ("wrong_category", "beer / wine / cocktail / spirit / food filed wrong"),
    ("wrong_normalized", "wrong drink type (Lager, Pilsner, Margarita, ...)"),
    ("extra_not_a_deal", "listed something that is not a happy-hour deal"),
    ("extra_other_location", "listed a deal from a different location"),
    ("extra_invented", "listed a deal that is not on the page"),
    ("extra_duplicate", "listed the same deal twice"),
    ("extra_other", "listed a deal that should not be there (other reason)"),
    ("missed_deal", "a deal that was left out"),
])


# ── reading the data ─────────────────────────────────────────────────────────────────────────
def _deal(d):
    """Any deal-shaped dict -> the gold shape used by bakeoff.py."""
    t = d.get("deal_type") or "fixed_price"
    return {"name": str(d.get("name") or "").strip(), "deal_type": t,
            "price": d.get("price") if t == "fixed_price" else None,
            "amount": d.get("amount") if t in ("dollars_off", "percent_off") else None,
            "category": d.get("category") if d.get("category") in B.CATEGORIES else "other",
            "normalized_item": d.get("normalized_item") or ""}


def _window(w):
    return {"days": [x for x in B.DAYS if x in (w.get("days") or [])],
            "start": w.get("start") or "", "end": w.get("end") or ""}


def _draft_path():
    p = DRAFT_FILE
    return p if os.path.isabs(p) else B.P(p)


def load_ctx():
    sample = B.read_jsonl(B.P("sample.jsonl"))
    runs = {}
    rdir = B.P("runs")
    if os.path.isdir(rdir):
        for f in sorted(os.listdir(rdir)):
            if f.endswith(".json"):
                runs[os.path.splitext(f)[0]] = B.read_json(os.path.join(rdir, f), {}) or {}
    reviews = {}
    for r in B.read_jsonl(B.P("review.jsonl")):
        reviews[(r["id"], r["subject"])] = r
    return {"sample": sample, "by_id": {e["id"]: e for e in sample},
            "gold": {g["id"]: g for g in B.read_jsonl(B.P("gold.jsonl"))},
            "drafts": {d["id"]: d for d in B.read_jsonl(_draft_path())},
            "runs": runs, "reviews": reviews}


def subject_names(ctx, bar_id):
    names = []
    if bar_id in ctx["drafts"]:
        names.append("draft")
    for m, preds in ctx["runs"].items():
        if bar_id in preds:
            names.append("run:" + m)
    names.append("db")
    return names


def answer_for(ctx, bar_id, subject):
    """-> {has, url, windows[], deals[], input_ok, deals_labeled, notes, problems[]} for one answer."""
    entry = ctx["by_id"][bar_id]
    if subject == "draft":
        r = ctx["drafts"].get(bar_id)
        if not r:
            raise KeyError("no draft for this bar")
        return {"has": bool(r["has_happy_hour"]), "url": r.get("source_url") or "",
                "windows": [_window(w) for w in r.get("windows") or []],
                "deals": [_deal(d) for d in r.get("deals") or []],
                "input_ok": bool(r.get("input_ok", True)), "deals_labeled": bool(r.get("deals_labeled")),
                "notes": r.get("notes") or "", "problems": []}
    if subject == "db":
        return {"has": entry.get("stratum") == "found", "url": entry.get("source_url") or "",
                "windows": [_window(w) for w in entry.get("db_windows") or [] if w.get("start") and w.get("end")],
                "deals": [_deal(d) for d in entry.get("db_items") or [] if (d.get("name") or "").strip()],
                "input_ok": bool((entry.get("text") or "").strip()), "deals_labeled": False,
                "notes": "", "problems": []}
    if subject.startswith("run:"):
        preds = (ctx["runs"].get(subject[4:]) or {}).get(bar_id)
        if preds is None:
            raise KeyError("this model has no result for this bar")
        src, win, dl = preds.get("source") or {}, preds.get("windows") or {}, preds.get("deals") or {}
        problems = []
        for label, p in (("source", src), ("windows", win), ("deals", dl)):
            if p.get("skipped"):
                problems.append(f"{label} was not run: {p['skipped']}")
            if p.get("error"):
                problems.append(f"{label} failed: {p['error']}")
        has = bool(src.get("has_hh")) if src and not src.get("skipped") else bool(win.get("is_hh"))
        return {"has": has, "url": src.get("source_url") or "" if not src.get("skipped") else "",
                "windows": [_window(w) for w in (win.get("windows") or [])] if not win.get("skipped") else [],
                "deals": [_deal(d) for d in (dl.get("deals") or [])] if not dl.get("skipped") else [],
                "input_ok": True, "deals_labeled": False, "notes": "", "problems": problems}
    raise KeyError("unknown answer: " + subject)


def one_line(ans):
    ws = "; ".join(B.format_window_line(w) for w in ans["windows"]) or "no windows"
    return f"{'yes' if ans['has'] else 'no'} | {ws} | {len(ans['deals'])} deals"


# ── turning an edit into lessons ─────────────────────────────────────────────────────────────
def _same_text(a, b):
    return B._name_key(a) == B._name_key(b)


def classify_deal(orig, final):
    out = []
    if not _same_text(orig["name"], final["name"]):
        out.append("wrong_name")
    if orig["deal_type"] != final["deal_type"]:
        out.append("wrong_type")
    ov, fv = B._value(orig), B._value(final)
    if (ov is None) != (fv is None) or (ov is not None and abs(float(ov) - float(fv)) > 0.011):
        out.append("wrong_price" if final["deal_type"] == "fixed_price" else "wrong_amount")
    if (orig.get("category") or "other") != (final.get("category") or "other"):
        out.append("wrong_category")
    if not _same_text(orig.get("normalized_item"), final.get("normalized_item")):
        out.append("wrong_normalized")
    return out


def classify_window(orig, final):
    out = []
    if orig["days"] != final["days"]:
        out.append("wrong_days")
    if orig["start"] != final["start"] or orig["end"] != final["end"]:
        out.append("wrong_time")
    return out


def _norm_url(u):
    return B._norm_url(u)


def build_review(ctx, body):
    """Validate one POST and compute the record. Raises ValueError with a readable message."""
    bar_id, subject = body.get("id"), body.get("subject")
    if bar_id not in ctx["by_id"]:
        raise ValueError("unknown bar")
    if subject not in subject_names(ctx, bar_id):
        raise ValueError("unknown answer to review")
    entry = ctx["by_id"][bar_id]
    orig = answer_for(ctx, bar_id, subject)
    has = bool(body.get("has"))
    url = (body.get("url") or "").strip()
    if url and not re.match(r"^https?://", url, re.I):
        raise ValueError("the link must start with http:// or https://")

    wrows, final_windows = [], []
    for k, r in enumerate(body.get("windows") or []):
        idx, line = r.get("idx"), (r.get("line") or "").strip()
        o = orig["windows"][idx] if isinstance(idx, int) and 0 <= idx < len(orig["windows"]) else None
        if idx is not None and o is None:
            raise ValueError(f"window row {k + 1} does not match the answer being reviewed")
        if o is None and not line:
            continue
        try:
            f = B.parse_window_line(line) if line else None
        except ValueError as e:
            raise ValueError(f"window row {k + 1}: {e}")
        if o and f:
            change, errs = ("same", []) if _window(f) == o else ("edited", classify_window(o, _window(f)))
        elif o:
            change, errs = "removed", ["extra_window"]
        else:
            change, errs = "added", ["missed_window"]
        if f:
            final_windows.append(f)
        wrows.append({"idx": idx, "orig": B.format_window_line(o) if o else None,
                      "final": B.format_window_line(f) if f else None, "change": change,
                      "errors": errs, "note": (r.get("note") or "")[:300]})

    drows, final_deals = [], []
    for k, r in enumerate(body.get("deals") or []):
        idx, line = r.get("idx"), (r.get("line") or "").strip()
        o = orig["deals"][idx] if isinstance(idx, int) and 0 <= idx < len(orig["deals"]) else None
        if idx is not None and o is None:
            raise ValueError(f"deal row {k + 1} does not match the answer being reviewed")
        if o is None and not line:
            continue
        try:
            f = B.parse_deal_line(line) if line else None
        except ValueError as e:
            raise ValueError(f"deal row {k + 1}: {e}")
        reason = r.get("reason") if r.get("reason") in REMOVE_REASONS else "not_a_deal"
        if o and f:
            errs = classify_deal(o, f)
            change = "edited" if errs else "same"
        elif o:
            change, errs = "removed", ["extra_" + reason]
        else:
            change, errs = "added", ["missed_deal"]
        if f:
            final_deals.append(f)
        drows.append({"idx": idx, "orig": B.format_deal_line(o) if o else None,
                      "final": B.format_deal_line(f) if f else None, "change": change, "errors": errs,
                      "reason": reason if change == "removed" else None, "note": (r.get("note") or "")[:300]})

    if not has and (final_windows or final_deals):
        raise ValueError("you said there is no happy hour but left windows or deals in: remove them or change the answer")
    verdict_err = None
    if orig["has"] and not has:
        verdict_err = "wrong_verdict_false_positive"
    elif has and not orig["has"]:
        verdict_err = "wrong_verdict_false_negative"
    link_err = bool(has and orig["has"] and _norm_url(orig["url"]) != _norm_url(url))
    rec = {"id": bar_id, "bar_name": entry["bar_name"], "subject": subject,
           "reviewed_at": datetime.datetime.now().strftime("%Y-%m-%dT%H:%M:%S"),
           "verdict": {"orig": orig["has"], "final": has, "error": verdict_err},
           "link": {"orig": orig["url"], "final": url if has else "", "error": "wrong_link" if link_err else None},
           "windows": wrows, "deals": drows,
           "note": (body.get("note") or "")[:1000], "rule": (body.get("rule") or "")[:600],
           "input_ok": bool(body.get("input_ok")), "deals_labeled": bool(body.get("deals_labeled")) and has,
           "verified": bool(body.get("verified"))}
    rec["errors"] = sorted({e for r in wrows + drows for e in r["errors"]}
                           | {x for x in (verdict_err, rec["link"]["error"]) if x})
    gold = {"id": bar_id, "bar_name": entry["bar_name"], "has_happy_hour": has, "input_ok": rec["input_ok"],
            "source_url": url if has else "", "windows": final_windows,
            "deals_labeled": rec["deals_labeled"], "deals": final_deals,
            "notes": ("Reviewed from " + subject + ". " + rec["note"])[:500], "verified": rec["verified"],
            "labeled_at": rec["reviewed_at"]}
    return rec, gold


def save_review(ctx, body):
    rec, gold = build_review(ctx, body)
    rows = [r for r in B.read_jsonl(B.P("review.jsonl")) if not (r["id"] == rec["id"] and r["subject"] == rec["subject"])]
    B.write_jsonl(B.P("review.jsonl"), rows + [rec])
    if rec["verified"]:
        grows = [g for g in B.read_jsonl(B.P("gold.jsonl")) if g["id"] != gold["id"]]
        B.write_jsonl(B.P("gold.jsonl"), grows + [gold])
    write_lessons()
    return rec


# ── the form the page shows ──────────────────────────────────────────────────────────────────
def form_for(ctx, bar_id, subject):
    orig = answer_for(ctx, bar_id, subject)
    rev = ctx["reviews"].get((bar_id, subject))
    g = ctx["gold"].get(bar_id)
    if rev:
        wins = [{"idx": r["idx"], "orig": r["orig"], "line": r["final"] or "", "note": r.get("note") or ""} for r in rev["windows"]]
        deals = [{"idx": r["idx"], "orig": r["orig"], "line": r["final"] or "", "note": r.get("note") or "",
                  "reason": r.get("reason") or "not_a_deal"} for r in rev["deals"]]
        return {"has": rev["verdict"]["final"], "url": rev["link"]["final"], "input_ok": rev["input_ok"],
                "deals_labeled": rev["deals_labeled"], "verified": rev["verified"], "note": rev["note"],
                "rule": rev["rule"], "windows": wins, "deals": deals, "saved": True, "problems": orig["problems"],
                "orig_has": orig["has"], "orig_url": orig["url"]}
    return {"has": orig["has"], "url": orig["url"], "input_ok": orig["input_ok"],
            "deals_labeled": orig["deals_labeled"] or bool(orig["deals"]), "verified": False, "note": "", "rule": "",
            "windows": [{"idx": i, "orig": B.format_window_line(w), "line": B.format_window_line(w), "note": ""}
                        for i, w in enumerate(orig["windows"])],
            "deals": [{"idx": i, "orig": B.format_deal_line(d), "line": B.format_deal_line(d), "note": "", "reason": "not_a_deal"}
                      for i, d in enumerate(orig["deals"])],
            "saved": False, "problems": orig["problems"], "orig_has": orig["has"], "orig_url": orig["url"],
            "answer_note": orig["notes"], "gold_verified": bool(g and g.get("verified"))}


def bar_detail(ctx, bar_id):
    e = ctx["by_id"][bar_id]
    subjects = {}
    for s in subject_names(ctx, bar_id):
        a = answer_for(ctx, bar_id, s)
        subjects[s] = {"summary": one_line(a), "form": form_for(ctx, bar_id, s),
                       "reviewed": (bar_id, s) in ctx["reviews"]}
    return {"id": bar_id, "bar_name": e["bar_name"], "website": e.get("website"), "source_url": e.get("source_url"),
            "stratum": e["stratum"], "text": e.get("text") or "", "text_source": e.get("text_source"),
            "hh_hint": e.get("hh_hint"), "subjects": subjects,
            "gold": ctx["gold"].get(bar_id) and {"verified": bool(ctx["gold"][bar_id].get("verified"))}}


def bar_list(ctx):
    out = []
    for e in ctx["sample"]:
        names = subject_names(ctx, e["id"])
        revs = [ctx["reviews"][(e["id"], s)] for s in names if (e["id"], s) in ctx["reviews"]]
        out.append({"id": e["id"], "bar_name": e["bar_name"], "stratum": e["stratum"],
                    "subjects": names, "reviewed": [r["subject"] for r in revs],
                    "errors": sorted({x for r in revs for x in r["errors"]}),
                    "verified": bool((ctx["gold"].get(e["id"]) or {}).get("verified"))})
    # bars that have a draft or a model result come first: they are the ones with something to review
    out.sort(key=lambda b: 0 if len(b["subjects"]) > 1 else 1)
    return out


# ── lessons ──────────────────────────────────────────────────────────────────────────────────
def build_lessons(reviews):
    """reviews: list of review records -> markdown."""
    L = ["# Lessons from review", "",
         "Written by review.py after every save. Read this file, then fold the rules into hh_knowledge.md and the",
         "few-shot examples. Corrections are what Louie fixed; arrows show before -> after.", ""]
    if not reviews:
        return "\n".join(L + ["No reviews saved yet."]) + "\n"
    by_subject = collections.defaultdict(list)
    for r in reviews:
        by_subject[r["subject"]].append(r)
    L += ["## Scoreboard (what was right as first written)", "",
          "| Answer | Bars | Verdict right | Windows right | Deals right | Deals missed | Link right |", "|---|---|---|---|---|---|---|"]
    for s, rs in sorted(by_subject.items()):
        vr = sum(1 for r in rs if not r["verdict"]["error"])
        wr = sum(1 for r in rs for w in r["windows"] if w["change"] == "same")
        wn = sum(1 for r in rs for w in r["windows"] if w["change"] != "added")
        dr = sum(1 for r in rs for d in r["deals"] if d["change"] == "same")
        dn = sum(1 for r in rs for d in r["deals"] if d["change"] != "added")
        dm = sum(1 for r in rs for d in r["deals"] if d["change"] == "added")
        lr = sum(1 for r in rs if not r["link"]["error"])
        L.append(f"| {s} | {len(rs)} | {vr}/{len(rs)} | {wr}/{wn} | {dr}/{dn} | {dm} | {lr}/{len(rs)} |")
    counts = collections.Counter()
    for r in reviews:
        for e in r["errors"]:
            counts[e] += 1
    L += ["", "## Error types (bars affected)", ""]
    for e, n in counts.most_common():
        L.append(f"- **{e}**: {n}  ({ERROR_HELP.get(e, '')})")
    if not counts:
        L.append("- none: every reviewed answer was right as written.")

    def lines_for(err):
        out = []
        for r in sorted(reviews, key=lambda x: x["bar_name"]):
            if err in ("wrong_verdict_false_positive", "wrong_verdict_false_negative") and r["verdict"]["error"] == err:
                out.append(f"- {r['bar_name']} ({r['subject']}): said {'yes' if r['verdict']['orig'] else 'no'}, truth "
                           f"{'yes' if r['verdict']['final'] else 'no'}" + (f". Note: {r['note']}" if r["note"] else ""))
            elif err == "wrong_link" and r["link"]["error"]:
                out.append(f"- {r['bar_name']} ({r['subject']}): {r['link']['orig'] or '(none)'} -> {r['link']['final'] or '(none)'}")
            for row in r["windows"] + r["deals"]:
                if err in row["errors"]:
                    out.append(f"- {r['bar_name']} ({r['subject']}): {row['orig'] or '(none)'} -> {row['final'] or '(removed)'}"
                               + (f". Note: {row['note']}" if row["note"] else ""))
        return out

    L += ["", "## Corrections by type", ""]
    for e, _n in counts.most_common():
        L += [f"### {e}", ""] + lines_for(e) + [""]
    rules = [(r["bar_name"], r["subject"], r["rule"]) for r in reviews if r["rule"].strip()]
    L += ["## Rules Louie wrote (what should happen next time)", ""]
    L += [f"- {n} ({s}): {t}" for n, s, t in sorted(rules)] or ["- none yet"]
    notes = [(r["bar_name"], r["subject"], r["note"]) for r in reviews if r["note"].strip()]
    L += ["", "## Bar notes", ""] + ([f"- {n} ({s}): {t}" for n, s, t in sorted(notes)] or ["- none yet"])
    return "\n".join(L) + "\n"


def write_lessons():
    md = build_lessons(B.read_jsonl(B.P("review.jsonl")))
    B.write_atomic(B.P("lessons.md"), md)
    return md


# ── the page ─────────────────────────────────────────────────────────────────────────────────
PAGE = r"""<!doctype html><html><head><meta charset="utf-8"><title>Review happy hour answers</title>
<style>
*{box-sizing:border-box}body{margin:0;font:14px/1.4 system-ui,Segoe UI,sans-serif;color:#1d2330;background:#f4f5f8}
header{background:#1d2330;color:#fff;padding:8px 14px;display:flex;gap:16px;align-items:center}
header h1{font-size:15px;margin:0}header .tab{cursor:pointer;padding:4px 10px;border-radius:5px;opacity:.7}
header .tab.on{background:#3a4560;opacity:1}#stats{margin-left:auto;font-size:12px;opacity:.85}
#wrap{display:flex;height:calc(100vh - 42px)}
#list{width:270px;border-right:1px solid #d6d9e0;background:#fff;overflow:auto}
#filters{padding:8px;border-bottom:1px solid #e3e5ea;position:sticky;top:0;background:#fff}
#filters input,#filters select{width:100%;margin-bottom:4px;padding:4px}
.bar{padding:6px 10px;border-bottom:1px solid #f0f1f4;cursor:pointer}.bar:hover{background:#f4f6fb}.bar.sel{background:#e3ebff}
.bar small{color:#667;display:block}.chip{display:inline-block;font-size:11px;padding:0 6px;border-radius:9px;margin-right:3px;background:#e8eaf0}
.chip.ok{background:#d6f1de}.chip.bad{background:#fbdcdc}.chip.ver{background:#cfe0ff}
#main{flex:1;display:flex;min-width:0}#textpane{width:42%;border-right:1px solid #d6d9e0;display:flex;flex-direction:column;background:#fff}
#textpane h3{margin:0;padding:8px 12px;font-size:13px;background:#eef0f5}#links{padding:6px 12px;font-size:13px}
#text{flex:1;overflow:auto;padding:10px 12px;white-space:pre-wrap;font:12.5px/1.45 Consolas,monospace}
#form{flex:1;overflow:auto;padding:12px 16px}#lessons{flex:1;overflow:auto;padding:16px 24px;white-space:pre-wrap;font:13px/1.5 Consolas,monospace;background:#fff;display:none}
.subtabs{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px}.subtab{padding:4px 10px;border:1px solid #c5cad6;border-radius:6px;cursor:pointer;background:#fff}
.subtab.on{background:#1d2330;color:#fff}.subtab.done::after{content:" \2713";color:#2a9d55}.subtab.on.done::after{color:#7ee0a0}
.compare{font-size:12px;color:#445;background:#fff;border:1px solid #dde0e8;border-radius:6px;padding:6px 8px;margin-bottom:8px}
.compare div{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sec{background:#fff;border:1px solid #dde0e8;border-radius:8px;padding:10px 12px;margin-bottom:10px}
.sec h4{margin:0 0 6px;font-size:13px}label{font-size:12px;color:#445;display:block;margin:4px 0 2px}
input[type=text],textarea,select{width:100%;padding:5px;border:1px solid #c5cad6;border-radius:5px;font:inherit}
textarea{min-height:46px}
.drow{display:grid;grid-template-columns:14px minmax(100px,1.4fr) 82px 54px 82px minmax(110px,1.3fr) 64px;gap:4px;align-items:center;margin-bottom:5px}
.drow input,.drow select,.wrow input{padding:4px 3px;font-size:13px}.btns .x{font-size:11px}
.drow.hd{font-size:11px;color:#667;margin-bottom:2px}
.wrow{display:grid;grid-template-columns:14px 1fr 96px 96px 78px;gap:5px;align-items:center;margin-bottom:6px}
.drow .note,.wrow .note{grid-column:2 / -1;display:none}.drow.show .note,.wrow.show .note{display:block}
.rm{color:#a33;text-decoration:line-through;font-size:13px}
.chips{display:flex;gap:3px;flex-wrap:wrap;align-items:center}
.chip2{border:1px solid #c5cad6;border-radius:5px;padding:2px 6px;cursor:pointer;font-size:12px;background:#fff;user-select:none}
.chip2.on{background:#2f6fed;color:#fff;border-color:#2f6fed}.chip2.pre{border-style:dashed;color:#556}
.btns{display:flex;gap:3px}.btns .x{flex:1;font-size:12px}
.paste{margin-top:6px}.paste textarea{font:12.5px Consolas,monospace;min-height:90px}
.dot{width:12px;height:12px;border-radius:50%;background:#2a9d55}.dot.edited{background:#e8a317}.dot.removed{background:#d33}.dot.added{background:#2f6fed}
.x{cursor:pointer;border:1px solid #c5cad6;background:#fff;border-radius:5px;padding:1px 0;text-align:center}
.mono{font-family:Consolas,monospace}.rowlines{font-size:11px;color:#778;margin:-2px 0 6px 24px}
button.primary{background:#2f6fed;color:#fff;border:0;border-radius:6px;padding:8px 16px;font-size:14px;cursor:pointer}
button.small{border:1px solid #c5cad6;background:#fff;border-radius:5px;padding:3px 8px;cursor:pointer}
#msg{margin-left:10px}.warn{background:#fff6dd;border:1px solid #ecd48a;padding:6px 8px;border-radius:6px;font-size:12px;margin-bottom:8px}
.hint{font-size:12px;color:#667}.err{color:#b00}.good{color:#0a6b2c}
</style></head><body>
<header><h1>Review happy hour answers</h1><span class="tab on" id="t_review">Review</span><span class="tab" id="t_lessons">Lessons</span><span id="stats"></span></header>
<div id="wrap">
 <div id="list"><div id="filters"><input id="q" placeholder="Search bars"><select id="flt">
  <option value="all">All bars</option><option value="todo">Not reviewed yet</option><option value="fixed">Has corrections</option>
  <option value="verified">Verified (gold)</option></select></div><div id="bars"></div></div>
 <div id="main"><div id="textpane"><h3>What the page said (captured text)</h3><div id="links"></div><div id="text"></div></div>
  <div id="form"></div><div id="lessons"></div></div>
</div>
<script>
const $=id=>document.getElementById(id);
let bars=[],cur=null,subj=null,detail=null,state=null;
const REASONS=[["not_a_deal","not a happy-hour deal"],["other_location","other location"],["invented","not on the page"],["duplicate","duplicate"],["other","other"]];
function el(tag,cls,txt){const e=document.createElement(tag);if(cls)e.className=cls;if(txt!==undefined)e.textContent=txt;return e;}
async function api(path,opts){const r=await fetch(path,opts);const j=await r.json();if(!r.ok)throw new Error(j.error||('HTTP '+r.status));return j;}
async function loadList(keep){bars=await api('/api/bars');renderStats();renderList();if(!keep&&bars.length&&!cur)pick(bars[0].id);}
function renderStats(){const rev=bars.filter(b=>b.reviewed.length).length,ver=bars.filter(b=>b.verified).length;
 $('stats').textContent=bars.length+' bars | '+rev+' reviewed | '+ver+' verified as gold';}
function renderList(){const box=$('bars');box.textContent='';const q=$('q').value.toLowerCase(),f=$('flt').value;
 bars.filter(b=>b.bar_name.toLowerCase().includes(q)&&(f==='all'||(f==='todo'&&!b.reviewed.length)||(f==='fixed'&&b.errors.length)||(f==='verified'&&b.verified))).forEach(b=>{
  const d=el('div','bar'+(b.id===cur?' sel':''));d.appendChild(el('div','',b.bar_name));const s=el('small');
  s.appendChild(el('span','chip',b.stratum));
  if(b.reviewed.length)s.appendChild(el('span','chip '+(b.errors.length?'bad':'ok'),b.errors.length?b.errors.length+' error type'+(b.errors.length>1?'s':''):'all right'));
  if(b.verified)s.appendChild(el('span','chip ver','gold'));
  d.appendChild(s);d.onclick=()=>pick(b.id);box.appendChild(d);});}
async function pick(id){cur=id;renderList();detail=await api('/api/bar?id='+encodeURIComponent(id));
 const first=detail.subjects.draft?'draft':Object.keys(detail.subjects)[0];subj=(subj&&detail.subjects[subj])?subj:first;showBar();}
function safeLink(u,l){if(!/^https?:\/\//i.test(u||''))return null;const a=el('a','',l);a.href=u;a.target='_blank';a.rel='noopener noreferrer';return a;}
function showBar(){$('text').textContent=detail.text||'(no captured text for this bar)';const L=$('links');L.textContent='';
 [[detail.website,'website'],[detail.source_url,'stored source page']].forEach(([u,l])=>{const a=safeLink(u,l);if(a){L.appendChild(a);L.appendChild(document.createTextNode('   '));}});
 const hh=(detail.hh_hint||'none').replace(/\s+/g,' ');L.appendChild(el('div','hint','stored times: '+(hh.length>140?hh.slice(0,140)+'...':hh)+'   |   text from: '+detail.text_source));renderForm();}
function renderForm(){const F=$('form');F.textContent='';const S=detail.subjects[subj];state=JSON.parse(JSON.stringify(S.form));
 F.appendChild(el('h2','',detail.bar_name));F.lastChild.style.cssText='margin:0 0 6px;font-size:17px';
 const tabs=el('div','subtabs');Object.keys(detail.subjects).forEach(k=>{const t=el('div','subtab'+(k===subj?' on':'')+(detail.subjects[k].reviewed?' done':''),
  k==='draft'?'Claude draft':k==='db'?'Database now':k.replace('run:','Model: '));t.onclick=()=>{subj=k;renderForm();};tabs.appendChild(t);});F.appendChild(tabs);
 const cmp=el('div','compare');Object.keys(detail.subjects).forEach(k=>cmp.appendChild(el('div','mono',(k==='draft'?'draft':k==='db'?'db':k.replace('run:',''))+':  '+detail.subjects[k].summary)));F.appendChild(cmp);
 S.form.problems.forEach(p=>F.appendChild(el('div','warn',p)));
 if(S.form.answer_note)F.appendChild(el('div','warn','Note that came with this answer: '+S.form.answer_note));
 if(S.form.saved)F.appendChild(el('div','hint','You saved a review of this answer before. Showing your corrected version.'));
 // verdict + link
 const a=el('div','sec');a.appendChild(el('h4','','1. Is there a happy hour, and where is it?'));
 const yn=el('div');['yes','no'].forEach(v=>{const l=el('label');l.style.display='inline-block';l.style.marginRight='16px';const r=document.createElement('input');r.type='radio';r.name='has';r.checked=(state.has===(v==='yes'));
  r.onchange=()=>{state.has=(v==='yes');};l.appendChild(r);l.appendChild(document.createTextNode(' '+v));yn.appendChild(l);});a.appendChild(yn);
 a.appendChild(el('div','hint','This answer said: '+(state.orig_has?'yes':'no')+(state.orig_url?'  |  link: '+state.orig_url:'')));
 a.appendChild(el('label','','Correct happy-hour link (blank if none)'));const u=document.createElement('input');u.type='text';u.value=state.url||'';u.oninput=()=>state.url=u.value;a.appendChild(u);
 const c1=el('label');const i1=document.createElement('input');i1.type='checkbox';i1.checked=state.input_ok;i1.onchange=()=>state.input_ok=i1.checked;c1.appendChild(i1);
 c1.appendChild(document.createTextNode(' the captured text on the left actually shows the happy hour (untick for thin pages, image menus, blocked pages)'));a.appendChild(c1);F.appendChild(a);
 // windows
 const w=el('div','sec');w.appendChild(el('h4','','2. Days and hours'));w.appendChild(el('div','hint','Click the days, set the times. The dashed buttons fill in common day sets. Use "note" to explain a change.'));
 const wbox=el('div');w.appendChild(wbox);const wb=el('button','small','+ add a missed window');wb.onclick=()=>{state.windows.push({idx:null,orig:null,line:'',note:''});drawWindows(wbox,state.windows);};w.appendChild(wb);F.appendChild(w);drawWindows(wbox,state.windows);
 // deals
 const d=el('div','sec');d.appendChild(el('h4','','3. Deals'));d.appendChild(el('div','hint','One row per deal. Drink type is WHAT it is, not the brand (Lager, Margarita, Red); suggestions appear as you type. Two items at one price are two rows.'));
 const dbox=el('div');d.appendChild(dbox);const bar=el('div');
 const db=el('button','small','+ add a missed deal');db.onclick=()=>{state.deals.push({idx:null,orig:null,line:'',note:'',reason:'not_a_deal'});drawDeals(dbox,state.deals);const last=[...dbox.querySelectorAll('.drow:not(.hd)')].pop();if(last){const f=last.querySelector('input');if(f)f.focus();}};
 const pb=el('button','small','Paste several deals');pb.style.marginLeft='6px';bar.appendChild(db);bar.appendChild(pb);d.appendChild(bar);
 const pasteBox=el('div','paste');pasteBox.style.display='none';
 pasteBox.appendChild(el('div','hint','One deal per line. Either the full form  name | type | value | category | drink type  or just  name price  (like "Stateside 7"). Then fix the category and drink type in the rows.'));
 const pta=document.createElement('textarea');pta.placeholder='Merlot | fixed | 7 | wine | Merlot\nStateside 7\nSpicy Margarita 9';pasteBox.appendChild(pta);
 const pgo=el('button','small','Add these as rows');pgo.onclick=()=>{const lines=pta.value.split(/\r?\n/).map(s=>s.replace(/^[\s\-\u2022*]+/,'').trim()).filter(Boolean);
  lines.forEach(s=>{state.deals.push({idx:null,orig:null,line:looseLine(s),note:'',reason:'not_a_deal'});});pta.value='';pasteBox.style.display='none';drawDeals(dbox,state.deals);};
 pasteBox.appendChild(pgo);pb.onclick=()=>{pasteBox.style.display=pasteBox.style.display==='none'?'block':'none';if(pasteBox.style.display==='block')pta.focus();};d.appendChild(pasteBox);
 const c2=el('label');const i2=document.createElement('input');i2.type='checkbox';i2.checked=state.deals_labeled;i2.onchange=()=>state.deals_labeled=i2.checked;c2.appendChild(i2);
 c2.appendChild(document.createTextNode(' this list is COMPLETE (untick if the deals are not on the page, so deal scoring skips this bar)'));d.appendChild(c2);F.appendChild(d);drawDeals(dbox,state.deals);
 // notes
 const n=el('div','sec');n.appendChild(el('h4','','4. What should the model learn?'));
 n.appendChild(el('label','','What was wrong, in plain words (optional)'));const nt=document.createElement('textarea');nt.value=state.note||'';nt.oninput=()=>state.note=nt.value;n.appendChild(nt);
 n.appendChild(el('label','','A rule for next time ("If X, then Y")'));const rl=document.createElement('textarea');rl.value=state.rule||'';rl.oninput=()=>state.rule=rl.value;n.appendChild(rl);
 const c3=el('label');const i3=document.createElement('input');i3.type='checkbox';i3.checked=state.verified;i3.onchange=()=>state.verified=i3.checked;c3.appendChild(i3);
 c3.appendChild(document.createTextNode(' I checked this against the real site (saves my corrected version as the gold answer that models are graded on)'));n.appendChild(c3);
 const sv=el('button','primary','Save review');sv.onclick=save;n.appendChild(sv);n.appendChild(el('span','','')).id='msg';F.appendChild(n);}
function status(r,isDeal){if(r.idx===null)return 'added';if(!r.line.trim())return 'removed';return r.line.trim()===(r.orig||'')?'same':'edited';}
// ---- split-field rows (a row's `line` string is still what the server receives) ----
const CATS=['beer','wine','cocktail','seltzer','cider','spirit','food','other'];
const KINDS=[['fixed','fixed price'],['off','$ off'],['pct','% off'],['bogo','BOGO']];
const KALIAS={fixed_price:'fixed',price:'fixed',dollars_off:'off',dollar_off:'off',percent:'pct',percent_off:'pct'};
const DAYS=['mon','tue','wed','thu','fri','sat','sun'];
const SUGGEST={beer:['Lager','Pilsner','IPA','Ale','Dark Lager','Stout','Wheat','Sour','Beer'],
 wine:['Red','White','Ros\u00e9','Sparkling','Prosecco','Sangria','Pinot Grigio','Chardonnay','Sauvignon Blanc','Cabernet Sauvignon','Merlot','Pinot Noir','Wine'],
 cocktail:['Margarita','Old Fashioned','Mule','Mojito','Martini','Cosmopolitan','Lemon Drop','Gin & Tonic','Spritz','Manhattan','Negroni','Punch','Signature Cocktail'],
 seltzer:['Hard Seltzer'],cider:['Cider'],spirit:['Well Drink','Vodka','Gin','Rum','Tequila','Whiskey','Bourbon','Scotch','Shot'],
 food:['Wings','Tacos','Pizza','Nachos','Fries','Sliders','Burger','Dumplings','Appetizer'],other:['Mocktail','Soda','Non-alcoholic']};
function ensureLists(){CATS.forEach(c=>{if($('dl_'+c))return;const dl=document.createElement('datalist');dl.id='dl_'+c;(SUGGEST[c]||[]).forEach(s=>{const o=document.createElement('option');o.value=s;dl.appendChild(o);});document.body.appendChild(dl);});}
function parseDeal(line){const p=(line||'').split('|').map(s=>s.trim());let k=(p[1]||'fixed').toLowerCase();k=KALIAS[k]||k;if(!KINDS.some(x=>x[0]===k))k='fixed';
 const c=(p[3]||'other').toLowerCase();return{name:p[0]||'',kind:k,val:(p[2]||'').replace(/^\$/,'').replace(/%$/,''),cat:CATS.includes(c)?c:'other',norm:p[4]||''};}
function composeDeal(f){const name=f.name.replace(/\|/g,'/').trim(),norm=f.norm.replace(/\|/g,'/').trim(),val=(f.kind==='bogo'?'':f.val.trim());
 if(!name&&!val&&!norm)return '';return [name,f.kind,val,f.cat,norm].join(' | ').replace(/[ |]+$/,'');}
function looseLine(s){if(s.includes('|'))return s;const m=s.match(/^(.*\S)\s+\$?(\d+(?:\.\d{1,2})?)$/);return m?(m[1]+' | fixed | '+m[2]+' | other'):(s+' | fixed |  | other');}
function pad2(t){const q=t.split(':');return (q[0]||'').padStart(2,'0')+':'+(q[1]||'00');}
function parseWin(line){const m=(line||'').trim().match(/^(\S+)\s+(\d{1,2}:\d{2})-(\d{1,2}:\d{2})$/);if(!m)return{days:[],start:'',end:''};
 return{days:m[1].split(',').filter(d=>DAYS.includes(d)),start:pad2(m[2]),end:pad2(m[3])};}
function composeWin(w){if(!w.days.length&&!w.start&&!w.end)return '';return DAYS.filter(d=>w.days.includes(d)).join(',')+' '+w.start+'-'+w.end;}
function mkInput(val,ph,cls){const i=document.createElement('input');i.type='text';i.value=val;if(ph)i.placeholder=ph;if(cls)i.className=cls;return i;}
function mkSelect(opts,val){const s=document.createElement('select');opts.forEach(([v,t])=>{const o=document.createElement('option');o.value=v;o.textContent=t;s.appendChild(o);});s.value=val;return s;}
function removedRow(r,isDeal,redraw){const row=el('div','drow');row.style.gridTemplateColumns='14px 1fr 200px 78px';row.appendChild(el('div','dot removed'));
 row.appendChild(el('div','rm mono',r.orig||''));
 if(isDeal){const rs=mkSelect(REASONS.map(([v,t])=>[v,'removed: '+t]),r.reason||'not_a_deal');rs.onchange=()=>r.reason=rs.value;row.appendChild(rs);}else row.appendChild(el('span'));
 const b=el('div','x','\u21ba restore');b.onclick=()=>{r.line=r._keep||r.orig||'';r.f=null;r.w=null;redraw();};row.appendChild(b);return row;}
function noteAndX(r,row,rows,i,redraw){const bx=el('div','btns');const nb=el('div','x',r.note?'note \u2022':'note');nb.title='add a note about this line';nb.onclick=()=>row.classList.toggle('show');bx.appendChild(nb);
 const x=el('div','x','\u00d7');x.title=r.idx===null?'delete this new row':'remove this row (it should not be there)';
 x.onclick=()=>{if(r.idx===null){rows.splice(i,1);}else{r._keep=r.line;r.line='';}redraw();};bx.appendChild(x);row.appendChild(bx);
 const nt=mkInput(r.note||'','note on this line (optional)','note');nt.oninput=()=>{r.note=nt.value;nb.textContent=r.note?'note \u2022':'note';};row.appendChild(nt);}
function drawDeals(box,rows){box.textContent='';const redraw=()=>drawDeals(box,rows);
 if(rows.length){const hd=el('div','drow hd');['','Item as printed','Type','Value','Category','Drink type',''].forEach(t=>hd.appendChild(el('div','',t)));box.appendChild(hd);}
 rows.forEach((r,i)=>{
  if(r.idx!==null&&!r.line.trim()){box.appendChild(removedRow(r,true,redraw));return;}
  if(!r.f)r.f=parseDeal(r.line);const f=r.f;
  const row=el('div','drow'+(r.note?' show':''));const dot=el('div','dot '+status(r));dot.title=status(r);row.appendChild(dot);
  const sync=()=>{r.line=composeDeal(f);const s=status(r);dot.className='dot '+s;dot.title=s;};
  const name=mkInput(f.name,'item name');name.oninput=()=>{f.name=name.value;sync();};row.appendChild(name);
  const kind=mkSelect(KINDS,f.kind);row.appendChild(kind);
  const val=mkInput(f.val,'');val.inputMode='decimal';row.appendChild(val);
  const setVal=()=>{val.disabled=(f.kind==='bogo');val.placeholder=f.kind==='off'?'$ off':f.kind==='pct'?'% off':f.kind==='bogo'?'':'price';};setVal();
  kind.onchange=()=>{f.kind=kind.value;setVal();sync();};val.oninput=()=>{f.val=val.value;sync();};
  const cat=mkSelect(CATS.map(c=>[c,c]),f.cat);row.appendChild(cat);
  const norm=mkInput(f.norm,'drink type');norm.setAttribute('list','dl_'+f.cat);norm.oninput=()=>{f.norm=norm.value;sync();};row.appendChild(norm);
  cat.onchange=()=>{f.cat=cat.value;norm.setAttribute('list','dl_'+f.cat);sync();};
  noteAndX(r,row,rows,i,redraw);
  box.appendChild(row);if(r.orig&&r.line.trim()&&r.line.trim()!==r.orig){box.appendChild(el('div','rowlines mono','was: '+r.orig));}});}
function drawWindows(box,rows){box.textContent='';const redraw=()=>drawWindows(box,rows);
 rows.forEach((r,i)=>{
  if(r.idx!==null&&!r.line.trim()){box.appendChild(removedRow(r,false,redraw));return;}
  if(!r.w)r.w=parseWin(r.line);const w=r.w;
  const row=el('div','wrow'+(r.note?' show':''));const dot=el('div','dot '+status(r));dot.title=status(r);row.appendChild(dot);
  const sync=()=>{r.line=composeWin(w);const s=status(r);dot.className='dot '+s;dot.title=s;};
  const chips=el('div','chips');
  DAYS.forEach(d=>{const c=el('span','chip2'+(w.days.includes(d)?' on':''),d[0].toUpperCase()+d.slice(1));
   c.onclick=()=>{w.days=w.days.includes(d)?w.days.filter(x=>x!==d):w.days.concat([d]);sync();redraw();};chips.appendChild(c);});
  [['M-F',['mon','tue','wed','thu','fri']],['Daily',DAYS],['Sat+Sun',['sat','sun']]].forEach(([t,ds])=>{const b=el('span','chip2 pre',t);b.onclick=()=>{w.days=ds.slice();sync();redraw();};chips.appendChild(b);});
  row.appendChild(chips);
  const st=document.createElement('input');st.type='time';st.value=w.start;st.title='start time';st.oninput=()=>{w.start=st.value;sync();};row.appendChild(st);
  const en=document.createElement('input');en.type='time';en.value=w.end;en.title='end time';en.oninput=()=>{w.end=en.value;sync();};row.appendChild(en);
  noteAndX(r,row,rows,i,redraw);
  box.appendChild(row);if(r.orig&&r.line.trim()&&r.line.trim()!==r.orig){box.appendChild(el('div','rowlines mono','was: '+r.orig));}});}
async function save(){const m=$('msg');m.textContent='';
 const body={id:cur,subject:subj,has:state.has,url:state.url,input_ok:state.input_ok,deals_labeled:state.deals_labeled,verified:state.verified,note:state.note,rule:state.rule,
  windows:state.windows.map(r=>({idx:r.idx,line:r.line,note:r.note})),deals:state.deals.map(r=>({idx:r.idx,line:r.line,note:r.note,reason:r.reason}))};
 try{await api('/api/review',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});}
 catch(e){m.textContent='NOT saved: '+e.message;m.className='err';return;}
 await loadList(true);const keep=subj;detail=await api('/api/bar?id='+encodeURIComponent(cur));subj=keep;renderForm();
 $('msg').textContent='saved (lessons.md updated)';$('msg').className='good';
 const nxt=bars.find(b=>!b.reviewed.length);if(nxt&&state.verified){const mm=$('msg');mm.textContent+='. Next unreviewed: '+nxt.bar_name;}}
async function showLessons(){const j=await api('/api/lessons');$('lessons').textContent=j.markdown;}
$('t_review').onclick=()=>{$('t_review').className='tab on';$('t_lessons').className='tab';$('textpane').style.display='';$('form').style.display='';$('lessons').style.display='none';};
$('t_lessons').onclick=async()=>{$('t_lessons').className='tab on';$('t_review').className='tab';$('textpane').style.display='none';$('form').style.display='none';$('lessons').style.display='block';await showLessons();};
$('q').oninput=renderList;$('flt').onchange=renderList;
ensureLists();loadList(false);
</script></body></html>
"""


def make_server(port):
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    lock = threading.Lock()

    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def _ok_host(self):
            return (self.headers.get("Host") or "") in (f"127.0.0.1:{self.server.server_port}", f"localhost:{self.server.server_port}")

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
            u = urlparse(self.path)
            try:
                with lock:
                    if u.path == "/":
                        return self._send(200, PAGE, "text/html")
                    ctx = load_ctx()
                    if u.path == "/api/bars":
                        return self._send(200, json.dumps(bar_list(ctx)))
                    if u.path == "/api/bar":
                        bid = (parse_qs(u.query).get("id") or [""])[0]
                        if bid not in ctx["by_id"]:
                            return self._send(404, json.dumps({"error": "unknown bar"}))
                        return self._send(200, json.dumps(bar_detail(ctx, bid)))
                    if u.path == "/api/lessons":
                        return self._send(200, json.dumps({"markdown": build_lessons(B.read_jsonl(B.P("review.jsonl")))}))
            except Exception as e:
                return self._send(500, json.dumps({"error": f"{type(e).__name__}: {e}"}))
            self._send(404, "{}")

        def do_POST(self):
            if not self._ok_host() or self.path != "/api/review":
                return self._send(403, "{}")
            n = int(self.headers.get("Content-Length") or 0)
            if n <= 0 or n > MAX_BODY:
                return self._send(400, json.dumps({"error": "bad size"}))
            try:
                body = json.loads(self.rfile.read(n).decode("utf-8"))
                with lock:
                    rec = save_review(load_ctx(), body)
            except ValueError as e:
                return self._send(400, json.dumps({"error": str(e)}))
            except Exception:
                return self._send(400, json.dumps({"error": "bad request"}))
            self._send(200, json.dumps({"ok": True, "errors": rec["errors"]}))

    return ThreadingHTTPServer(("127.0.0.1", port), H)


# ── self-test ────────────────────────────────────────────────────────────────────────────────
def self_test():
    global DRAFT_FILE
    import urllib.request
    saved_dir, saved_draft = B.DATA_DIR, DRAFT_FILE
    with tempfile.TemporaryDirectory() as tmp:
        B.DATA_DIR = tmp
        DRAFT_FILE = "teacher_draft.jsonl"
        try:
            def S(i, name, stratum, **kw):
                e = {"id": i, "bar_name": name, "website": "https://x.example", "source_url": "https://x.example/hh",
                     "source_type": "html", "stratum": stratum, "text": "Happy hour Mon-Fri 4-6pm. Merlot $7. Wings $8.",
                     "text_source": "stored", "hh_hint": "", "db_windows": [], "db_items": [], "home_text": "", "home_links": []}
                e.update(kw)
                return e
            B.write_jsonl(os.path.join(tmp, "sample.jsonl"), [
                S("a-1", "Alpha Tavern", "found", db_windows=[{"days": ["mon", "tue"], "start": "16:00", "end": "18:00"}],
                  db_items=[{"name": "Merlot", "deal_type": "fixed_price", "price": 8.0, "amount": None, "category": "wine", "normalized_item": "Merlot"}]),
                S("b-2", "Beta Bar", "no_happy_hour")])
            B.write_jsonl(os.path.join(tmp, "teacher_draft.jsonl"), [
                {"id": "a-1", "bar_name": "Alpha Tavern", "has_happy_hour": True, "input_ok": True, "source_url": "https://x.example/hh",
                 "windows": [B.parse_window_line("mon-fri 4pm-6pm")], "deals_labeled": True, "verified": False, "notes": "",
                 "deals": [B.parse_deal_line("Merlot | fixed | 7 | wine | Merlot"), B.parse_deal_line("Wings | fixed | 8 | wine | Wings"),
                           B.parse_deal_line("Lunch Special | fixed | 12 | food | Lunch")]}])
            os.makedirs(os.path.join(tmp, "runs"))
            B.write_atomic(os.path.join(tmp, "runs", "stub.json"), json.dumps({"b-2": {
                "source": {"has_hh": True, "source_url": "https://x.example/menu", "source_type": "html", "error": None},
                "windows": {"skipped": "no_text"}, "deals": {"skipped": "no_section"}}}))

            # 1. subjects: draft + db for a-1; run + db for b-2
            ctx = load_ctx()
            assert subject_names(ctx, "a-1") == ["draft", "db"] and subject_names(ctx, "b-2") == ["run:stub", "db"]
            assert answer_for(ctx, "b-2", "run:stub")["has"] and "windows was not run: no_text" in answer_for(ctx, "b-2", "run:stub")["problems"]
            print("PASS answers: draft, model run and database all load; skipped model tasks are explained")

            # 2. untouched save: nothing wrong, nothing to learn
            f = form_for(ctx, "a-1", "draft")
            body = {"id": "a-1", "subject": "draft", "has": True, "url": "https://x.example/hh", "input_ok": True, "deals_labeled": True,
                    "windows": [{"idx": r["idx"], "line": r["line"]} for r in f["windows"]],
                    "deals": [{"idx": r["idx"], "line": r["line"]} for r in f["deals"]]}
            rec, _ = build_review(ctx, body)
            assert rec["errors"] == [] and all(r["change"] == "same" for r in rec["deals"] + rec["windows"]), rec["errors"]
            print("PASS an unedited answer produces no errors")

            # 3. edits become typed errors: price, category, removed extra, added miss, window time, link, note and rule
            body["deals"][0]["line"] = "Merlot | fixed | 9 | wine | Merlot"                 # wrong_price
            body["deals"][1]["line"] = "Wings | fixed | 8 | food | Wings"                  # wrong_category
            body["deals"][2]["line"] = ""
            body["deals"][2]["reason"] = "not_a_deal"                                        # extra_not_a_deal
            body["deals"].append({"idx": None, "line": "Pinot Grigio | fixed | 6 | wine | Pinot Grigio"})  # missed_deal
            body["windows"][0]["line"] = "mon-fri 5pm-7pm"                                   # wrong_time
            body["windows"].append({"idx": None, "line": "sat 12:00-15:00"})                # missed_window
            body["url"] = "https://x.example/other"                                          # wrong_link
            body["rule"] = "A lunch special is not a happy hour deal."
            rec, gold = build_review(ctx, body)
            assert set(rec["errors"]) == {"wrong_price", "wrong_category", "extra_not_a_deal", "missed_deal", "wrong_time",
                                          "missed_window", "wrong_link"}, rec["errors"]
            assert [d["change"] for d in rec["deals"]] == ["edited", "edited", "removed", "added"]
            assert gold["verified"] is False and len(gold["deals"]) == 3 and gold["windows"][0]["start"] == "17:00"
            print("PASS edits are typed: wrong price, wrong category, extra, missed deal, wrong time, missed window, wrong link")

            # 4. verdict errors and refusals
            b2 = {"id": "b-2", "subject": "run:stub", "has": False, "url": "", "windows": [], "deals": []}
            rec, _ = build_review(ctx, b2)
            assert rec["verdict"]["error"] == "wrong_verdict_false_positive" and "wrong_link" not in rec["errors"]
            for bad, why in (({"has": False, "windows": [{"idx": None, "line": "mon 4pm-6pm"}]}, "no happy hour but"),
                             ({"has": True, "url": "javascript:alert(1)"}, "http"),
                             ({"has": True, "deals": [{"idx": None, "line": "nonsense"}]}, "deal row 1"),
                             ({"has": True, "deals": [{"idx": 9, "line": "x | fixed | 1"}]}, "does not match"),
                             ({"subject": "nope", "has": True}, "unknown answer")):
                try:
                    build_review(ctx, dict(id="a-1", subject="draft", **bad) if "subject" not in bad else dict(id="a-1", **bad))
                    raise AssertionError("accepted a bad review: " + str(bad))
                except ValueError as e:
                    assert why in str(e), (why, str(e))
            print("PASS a wrong verdict is typed; contradictions, javascript: links, bad lines and stale rows are refused")

            # 5. saving: review + lessons written, gold only when verified
            save_review(ctx, body)
            assert not os.path.exists(os.path.join(tmp, "gold.jsonl")) or not B.read_jsonl(os.path.join(tmp, "gold.jsonl"))
            body["verified"] = True
            save_review(load_ctx(), body)
            g = B.read_jsonl(os.path.join(tmp, "gold.jsonl"))
            assert len(g) == 1 and g[0]["verified"] and g[0]["id"] == "a-1" and len(B.read_jsonl(os.path.join(tmp, "review.jsonl"))) == 1
            md = open(os.path.join(tmp, "lessons.md"), encoding="utf-8").read()
            assert "wrong_price" in md and "Merlot | fixed | 7" in md and "A lunch special is not a happy hour deal." in md
            assert "\u2014" not in md and "\u2013" not in md
            ctx2 = load_ctx()
            f2 = form_for(ctx2, "a-1", "draft")
            assert f2["saved"] and f2["verified"] and f2["rule"].startswith("A lunch") and f2["deals"][2]["line"] == ""
            assert bar_list(ctx2)[0]["errors"] and bar_list(ctx2)[0]["verified"] and bar_list(ctx2)[1]["reviewed"] == []
            assert [b["id"] for b in bar_list(ctx2)] == ["a-1", "b-2"]      # bars with something to review sort first
            print("PASS saving: review + lessons.md written; gold written only when verified; reopening shows the correction")

            # 6. the web server: page, JSON, bad host, oversized body, hostile text stays inert
            srv = make_server(0)
            port = srv.server_port
            t = threading.Thread(target=srv.serve_forever, daemon=True)
            t.start()
            try:
                def get(path, host=None):
                    req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", headers={"Host": host} if host else {})
                    try:
                        with urllib.request.urlopen(req, timeout=10) as r:
                            return r.status, r.read().decode("utf-8")
                    except urllib.error.HTTPError as e:
                        return e.code, e.read().decode("utf-8")

                def post(obj, raw=None):
                    data = raw if raw is not None else json.dumps(obj).encode("utf-8")
                    req = urllib.request.Request(f"http://127.0.0.1:{port}/api/review", data=data, method="POST",
                                                 headers={"Content-Type": "application/json"})
                    try:
                        with urllib.request.urlopen(req, timeout=10) as r:
                            return r.status, r.read().decode("utf-8")
                    except urllib.error.HTTPError as e:
                        return e.code, e.read().decode("utf-8")
                assert get("/")[0] == 200 and "Review happy hour answers" in get("/")[1]
                code, txt = get("/api/bars")
                assert code == 200 and [b["id"] for b in json.loads(txt)] == ["a-1", "b-2"]
                code, txt = get("/api/bar?id=b-2")
                d = json.loads(txt)
                assert code == 200 and set(d["subjects"]) == {"run:stub", "db"} and d["subjects"]["run:stub"]["form"]["problems"]
                assert get("/api/bar?id=nope")[0] == 404
                assert get("/api/bars", host="evil.example")[0] == 403
                assert post({"id": "b-2", "subject": "run:stub", "has": False, "windows": [], "deals": []})[0] == 200
                assert post({"id": "b-2", "subject": "run:stub", "has": True, "deals": [{"idx": None, "line": "nope"}]})[0] == 400
                assert post(None, raw=b"x" * (MAX_BODY + 1))[0] == 400
                code, txt = get("/api/lessons")
                assert code == 200 and "false_positive" in json.loads(txt)["markdown"]
                # the page builds with textContent only, never innerHTML on scraped text
                assert "innerHTML" not in PAGE
            finally:
                srv.shutdown()
                srv.server_close()
            print("PASS web server: page and API respond; wrong Host, bad rows and oversized bodies are refused; no innerHTML in the page")
        finally:
            B.DATA_DIR, DRAFT_FILE = saved_dir, saved_draft
    print("\nOK (review self-test: offline; temp folder; nothing touched Mongo, the network or the real bakeoff/ folder).")


def main():
    global DRAFT_FILE
    ap = argparse.ArgumentParser(description="Review happy-hour answers in a local page and turn corrections into lessons.")
    ap.add_argument("--port", type=int, default=PORT)
    ap.add_argument("--data-dir", default=None, help="Folder holding sample.jsonl, gold.jsonl, runs/ (default: Happy Hour/bakeoff).")
    ap.add_argument("--draft", default=DRAFT_FILE, help="Draft answers file (default: teacher_draft.jsonl in the data folder).")
    ap.add_argument("--lessons", action="store_true", help="Rewrite bakeoff/lessons.md from review.jsonl and exit.")
    ap.add_argument("--self-test", action="store_true", help="Offline checks; temp folder; no DB, no model.")
    args = ap.parse_args()
    if args.self_test:
        return self_test()
    if args.data_dir:
        B.DATA_DIR = os.path.abspath(args.data_dir)
    DRAFT_FILE = args.draft
    if args.lessons:
        write_lessons()
        print("wrote", B.P("lessons.md"))
        return
    if not B.read_jsonl(B.P("sample.jsonl")):
        sys.exit("No sample yet. Run:  python bakeoff.py sample --fetch")
    srv = make_server(args.port)
    print(f"Review dashboard at http://127.0.0.1:{args.port}/   (Ctrl+C to stop).")
    print(f"Reads {B.DATA_DIR}.  Writes review.jsonl and lessons.md there; gold.jsonl only for bars you tick verified.")
    print("Do not run the labeler at the same time: both write gold.jsonl.")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nstopped")


if __name__ == "__main__":
    main()
