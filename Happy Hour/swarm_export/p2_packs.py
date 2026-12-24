"""
p2_packs.py - turn the swarm results into review packs the dashboard opens (read-only on Mongo: it never connects).
Packs written to  Happy Hour/bakeoff_swarm_<name>/ :
  sample.jsonl         the bars (full stored text + what the pipeline stored)
  teacher_draft.jsonl  teacher A's deals as the draft, with B's disagreements and both teachers' judgement calls in notes
  runs/ollama-<tag>.json  the local model's answer for the same bars (when a student file exists)
Open one with:  python review.py --data-dir bakeoff_swarm_<name> --port 8771

  python p2_packs.py <HappyHourDir> <scratchpad> [--student TAG]
"""
import json
import os
import re
import sys

sys.stdout.reconfigure(encoding="utf-8")
HH, SP = sys.argv[1], sys.argv[2]
TAG = sys.argv[sys.argv.index("--student") + 1] if "--student" in sys.argv else ""
sys.path.insert(0, HH)
import bakeoff as B  # noqa: E402

SW = os.path.join(SP, "swarm")
inputs = {}
for l in open(os.path.join(SW, "inputs.jsonl"), encoding="utf-8"):
    r = json.loads(l)
    inputs[r["id"]] = r
tm = json.load(open(os.path.join(SW, "teacher_merged.json"), encoding="utf-8"))
merged, audit = tm["merged"], tm["audit"]
student = {}
if TAG and os.path.exists(os.path.join(SW, f"student_{TAG}.json")):
    student = json.load(open(os.path.join(SW, f"student_{TAG}.json"), encoding="utf-8"))

PACKS = {"rittenhouse": lambda h: h == "Rittenhouse",
         "washington_square_west": lambda h: h == "Washington Square West",
         "other_neighborhoods": lambda h: h not in ("Rittenhouse", "Washington Square West")}


def parse(lines):
    out = []
    for x in lines or []:
        try:
            d = B.parse_deal_line(x)
        except Exception:
            d = None
        if d:
            out.append(d)
    return out


def sample_entry(r):
    return {"id": r["id"], "bar_name": r["bar_name"], "website": r["website"], "source_url": r["source_url"],
            "source_type": r["source_type"], "stratum": "found", "text": r["text"][:B.PAGE_TEXT_CAP],
            "text_source": r["text_source"], "hh_hint": r["hh_times_raw"], "db_windows": r["hh_windows"],
            "db_items": [], "home_text": "", "home_links": []}


def draft_for_section_bar(i):
    m = merged[i]
    a, b = m["A"], m["B"]
    da, db_ = parse(a.get("deals")), parse(b.get("deals"))
    c = B.match_deals(da, db_)
    notes = ["TEACHER DRAFT (Claude, two independent reads)."]
    if not m["has_deals_agree"]:
        notes.append("The two teachers DISAGREE on whether this bar has deals.")
    if m["only_A"] or m["only_B"]:
        notes.append(f"Teacher disagreements: {m['only_A']} deal(s) only in A, {m['only_B']} only in B"
                     f" (draft shown is A; B listed {len(db_)}).")
    if a.get("note"):
        notes.append("Note: " + a["note"])
    uns = list(dict.fromkeys((a.get("unsure") or []) + (b.get("unsure") or [])))
    if uns:
        notes.append("Judgement calls: " + " | ".join(uns)[:900])
    if a.get("section_ok") is False or b.get("section_ok") is False:
        notes.append("SECTION TEXT is mixed with non-happy-hour text (scope problem).")
    tags = sorted(set((a.get("tags") or []) + (b.get("tags") or [])))
    return {"id": i, "bar_name": m["bar_name"], "has_happy_hour": bool(a.get("has_deals") or b.get("has_deals")),
            "input_ok": True, "source_url": inputs[i]["source_url"], "windows": inputs[i]["hh_windows"],
            "deals_labeled": True, "deals": da, "notes": " ".join(notes) + (f" Tags: {', '.join(tags)}." if tags else ""),
            "verified": False, "labeled_at": "teacher-draft-swarm"}


def draft_for_audit_bar(i, r):
    why = r.get("why_missed") or ""
    notes = [f"NO-SECTION AUDIT: pass 2 skipped this bar (section finder found nothing). Teacher says: {why}."]
    if r.get("note"):
        notes.append(r["note"])
    if r.get("section_hint"):
        notes.append(f"Deal list starts at: {r['section_hint']}")
    uns = r.get("unsure") or []
    if uns:
        notes.append("Judgement calls: " + " | ".join(uns)[:700])
    return {"id": i, "bar_name": inputs[i]["bar_name"], "has_happy_hour": bool(r.get("has_deals")), "input_ok": True,
            "source_url": inputs[i]["source_url"], "windows": inputs[i]["hh_windows"], "deals_labeled": True,
            "deals": parse(r.get("deals")), "notes": " ".join(notes), "verified": False, "labeled_at": "teacher-draft-swarm"}


def student_run(ids):
    run = {}
    for i in ids:
        s = student.get(i)
        if not s:
            continue
        src = {"has_hh": True, "source_url": inputs[i]["source_url"]}
        if s["status"] in ("ok", "empty", "held"):
            d = {"deals": [{"name": x["name"], "deal_type": x["deal_type"], "price": x["price"] or 0,
                            "amount": x["amount"] or 0, "category": x["category"],
                            "normalized_item": x["normalized_item"]} for x in s["deals"]]}
            if s.get("hold"):
                d["error"] = f"would be HELD by the replace guard ({s['hold']})"
        elif s["status"] == "error":
            d = {"error": s["error"]}
        else:
            d = {"skipped": "no happy-hour section found"}
        run[i] = {"source": src, "windows": {"skipped": "pass 1 owns days and times"}, "deals": d}
    return run


for name, pick in PACKS.items():
    ids = [i for i, m in merged.items() if pick(m["neighborhood"])]
    out = os.path.join(HH, "bakeoff_swarm_" + name)
    os.makedirs(os.path.join(out, "runs"), exist_ok=True)
    B.write_jsonl(os.path.join(out, "sample.jsonl"), [sample_entry(inputs[i]) for i in ids])
    B.write_jsonl(os.path.join(out, "teacher_draft.jsonl"), [draft_for_section_bar(i) for i in ids])
    json.dump({"population": {"found": len(ids)}, "seed": 0, "quotas": {}, "drawn": "2026-12-23",
               "note": f"swarm teacher pack: {name}"}, open(os.path.join(out, "sample_meta.json"), "w", encoding="utf-8"), indent=2)
    if student:
        json.dump(student_run(ids), open(os.path.join(out, "runs", f"ollama-{TAG}.json"), "w", encoding="utf-8"),
                  ensure_ascii=False, indent=1)
    print(f"{name:<24} {len(ids):>3} bars -> {out}")

ids = list(audit)
out = os.path.join(HH, "bakeoff_swarm_no_section_audit")
os.makedirs(os.path.join(out, "runs"), exist_ok=True)
B.write_jsonl(os.path.join(out, "sample.jsonl"), [sample_entry(inputs[i]) for i in ids])
B.write_jsonl(os.path.join(out, "teacher_draft.jsonl"), [draft_for_audit_bar(i, audit[i]) for i in ids])
json.dump({"population": {"found": len(ids)}, "seed": 0, "quotas": {}, "drawn": "2026-12-23",
           "note": "bars pass 2 skipped: the section finder found nothing"},
          open(os.path.join(out, "sample_meta.json"), "w", encoding="utf-8"), indent=2)
print(f"{'no_section_audit':<24} {len(ids):>3} bars -> {out}")
