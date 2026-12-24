"""
p2_compare.py - teacher (Claude, draft A) vs student (local model) over every swarm bar. Read-only, no model, no DB.
Groups the differences into failure patterns with counts and example bars.

  python p2_compare.py <HappyHourDir> <scratchpad> <student tag, e.g. p3.0>
Writes swarm/compare_<tag>.json and swarm/compare_<tag>_mismatches.csv
"""
import collections
import csv
import json
import os
import re
import sys

sys.stdout.reconfigure(encoding="utf-8")
HH, SP, TAG = sys.argv[1], sys.argv[2], sys.argv[3]
sys.path.insert(0, HH)
import bakeoff as B  # noqa: E402

SW = os.path.join(SP, "swarm")
merged = json.load(open(os.path.join(SW, "teacher_merged.json"), encoding="utf-8"))["merged"]
student = json.load(open(os.path.join(SW, f"student_{TAG}.json"), encoding="utf-8"))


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


def pair(gold, pred):
    pairs = sorted(((B.name_sim(g["name"], p["name"]), gi, pi) for gi, g in enumerate(gold) for pi, p in enumerate(pred)),
                   reverse=True)
    ug, up, m = set(), set(), []
    for sim, gi, pi in pairs:
        if sim < B.NAME_MATCH:
            break
        if gi in ug or pi in up:
            continue
        ug.add(gi); up.add(pi); m.append((gi, pi))
    return m, [i for i in range(len(gold)) if i not in ug], [i for i in range(len(pred)) if i not in up]


tot = collections.Counter()
patterns = collections.defaultdict(list)      # pattern -> [(bar, detail)]
cat_conf = collections.Counter()
rows_csv = []
per_bar = {}
for i, s in student.items():
    t = merged.get(i)
    if not t or s["status"] not in ("ok", "empty"):
        if t and s["status"] == "error":
            patterns["model_error_timeout"].append((s["bar_name"], s["error"][:60]))
        continue
    A = t["A"]
    gold = parse(A.get("deals"))
    pred = [{"name": d["name"], "deal_type": d["deal_type"], "price": d["price"], "amount": d["amount"],
             "category": d["category"], "normalized_item": d["normalized_item"],
             "flag": d.get("review_reason") or ""} for d in s["deals"]]
    m, fn, fp = pair(gold, pred)
    tot["bars"] += 1
    tot["gold"] += len(gold); tot["pred"] += len(pred); tot["tp"] += len(m); tot["fn"] += len(fn); tot["fp"] += len(fp)
    bar = s["bar_name"]
    bad_section = A.get("section_ok") is False or t["B"].get("section_ok") is False
    for gi, pi in m:
        g, p = gold[gi], pred[pi]
        gv, pv = B._value(g), B._value(p)
        if g["deal_type"] != p["deal_type"]:
            tot["type_bad"] += 1; patterns["wrong_deal_type"].append((bar, f"{g['name']}: {g['deal_type']} vs {p['deal_type']}"))
        elif gv is None or pv is None or abs(float(gv) - float(pv)) > 0.011:
            tot["value_bad"] += 1; patterns["wrong_price"].append((bar, f"{g['name']}: {gv} vs {pv}"))
        if (g.get("category") or "other") != (p.get("category") or "other"):
            tot["cat_bad"] += 1
            cat_conf[(g["category"], p["category"])] += 1
            patterns["category_mismatch"].append((bar, f"{p['name']}: teacher {g['category']} / model {p['category']}"))
            rows_csv.append([bar, "category", f"{g['name']} | {g['category']}", f"{p['name']} | {p['category']}"])
        elif B._name_key(g.get("normalized_item")) != B._name_key(p.get("normalized_item")):
            tot["norm_bad"] += 1
        tot["cat_n"] += 1
    for gi in fn:
        g = gold[gi]
        why = "missed_deal"
        if not pred:
            why = "missed_all_model_returned_nothing"
        rows_csv.append([bar, why, f"{g['name']} | {g['category']} | {B._value(g)}", ""])
        patterns[why].append((bar, g["name"]))
    for pi in fp:
        p = pred[pi]
        kind = "extra_deal"
        if not gold:
            kind = "extra_on_bar_teacher_says_no_deals"
        elif bad_section:
            kind = "extra_in_mixed_section"
        elif "price_from_heading" in p["flag"]:
            kind = "extra_price_from_heading"
        elif re.match(r"(?i)^\s*(choice of|with|and|or)\b", p["name"]):
            kind = "extra_description_fragment"
        patterns[kind].append((bar, p["name"]))
        rows_csv.append([bar, kind, "", f"{p['name']} | {p['category']} | {B._value(p)}"])
    per_bar[i] = {"bar": bar, "teacher": len(gold), "student": len(pred), "tp": len(m), "fn": len(fn), "fp": len(fp)}

p = tot["tp"] / (tot["tp"] + tot["fp"]) if tot["tp"] + tot["fp"] else 0
r = tot["tp"] / (tot["tp"] + tot["fn"]) if tot["tp"] + tot["fn"] else 0
print(f"student {TAG}: {tot['bars']} bars compared  teacher deals {tot['gold']}  student deals {tot['pred']}")
print(f"matched {tot['tp']}  precision {p:.0%}  recall {r:.0%}  (FP {tot['fp']}, FN {tot['fn']})")
print(f"of matched: wrong deal type {tot['type_bad']}, wrong price {tot['value_bad']}, wrong category {tot['cat_bad']}, "
      f"wrong normalized item {tot['norm_bad']}")
print("category confusion (teacher -> model):", cat_conf.most_common(10))
print("\nFAILURE PATTERNS (count, example bars)")
for k, v in sorted(patterns.items(), key=lambda kv: -len(kv[1])):
    ex = ", ".join(f"{b[:22]}" for b, _ in list(dict.fromkeys((b, 0) for b, _ in v))[:4])
    print(f"  {len(v):>4}  {k:<36} {ex}")
json.dump({"totals": dict(tot), "precision": p, "recall": r, "patterns": {k: v[:40] for k, v in patterns.items()},
           "pattern_counts": {k: len(v) for k, v in patterns.items()}, "category_confusion": {f"{a}->{b}": n for (a, b), n in cat_conf.items()},
           "per_bar": per_bar}, open(os.path.join(SW, f"compare_{TAG}.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
with open(os.path.join(SW, f"compare_{TAG}_mismatches.csv"), "w", encoding="utf-8-sig", newline="") as f:
    w = csv.writer(f); w.writerow(["bar", "kind", "teacher", "student"]); w.writerows(rows_csv)
print("wrote compare_%s.json and the mismatches csv" % TAG)
