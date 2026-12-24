"""
p2_merge.py - load every teacher output, check it is valid, and measure how much the two independent drafts (A and B)
agree. Where they disagree is where the real policy calls are. Read-only; writes swarm/teacher_merged.json.

  python p2_merge.py <HappyHourDir> <scratchpad>
"""
import collections
import glob
import json
import os
import sys

sys.stdout.reconfigure(encoding="utf-8")
HH, SP = sys.argv[1], sys.argv[2]
sys.path.insert(0, HH)
import bakeoff as B  # noqa: E402

SW = os.path.join(SP, "swarm")
inputs = {}
for l in open(os.path.join(SW, "inputs.jsonl"), encoding="utf-8"):
    r = json.loads(l)
    inputs[r["id"]] = r


def load(prefix):
    out, bad = {}, []
    for f in sorted(glob.glob(os.path.join(SW, f"teach_out_{prefix}*.jsonl"))):
        for n, line in enumerate(open(f, encoding="utf-8"), 1):
            line = line.strip()
            if not line:
                continue
            try:
                r = json.loads(line)
            except Exception as e:
                bad.append((os.path.basename(f), n, str(e)[:60]))
                continue
            out[r.get("id")] = r
    return out, bad


A, badA = load("A")
Bm, badB = load("B")
N, badN = load("N")
print(f"teacher A {len(A)}  B {len(Bm)}  no-section audit {len(N)}  bad lines: {badA + badB + badN}")
sec_ids = [i for i, r in inputs.items() if r["scope"] != "none"]
print("section bars missing from A:", len([i for i in sec_ids if i not in A]), " from B:", len([i for i in sec_ids if i not in Bm]))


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


merged, tot = {}, collections.Counter()
for i in sec_ids:
    a, b = A.get(i), Bm.get(i)
    if not a or not b:
        continue
    da, db_ = parse(a.get("deals")), parse(b.get("deals"))
    c = B.match_deals(da, db_)
    agree = c["tp"]
    tot.update({"tp": c["tp"], "fa": len(da), "fb": len(db_), "val_ok": c.get("value_ok", 0), "cat_ok": c.get("cat_ok", 0)})
    merged[i] = {"bar_name": inputs[i]["bar_name"], "neighborhood": inputs[i]["neighborhood"],
                 "A": a, "B": b, "agree_tp": agree, "nA": len(da), "nB": len(db_),
                 "only_A": len(da) - agree, "only_B": len(db_) - agree,
                 "has_deals_agree": bool(a.get("has_deals")) == bool(b.get("has_deals"))}
print(f"\nA vs B on {len(merged)} bars: matched {tot['tp']} of A's {tot['fa']} / B's {tot['fb']} deals; "
      f"price agree {tot['val_ok']}/{tot['tp']}  category agree {tot['cat_ok']}/{tot['tp']}")
print("has_deals disagreements:", [m["bar_name"] for m in merged.values() if not m["has_deals_agree"]])
tags = collections.Counter()
for m in merged.values():
    for side in ("A", "B"):
        for t in m[side].get("tags") or []:
            tags[t] += 1
print("tags (A+B):", tags.most_common(25))
sec_bad = sum(1 for m in merged.values() if (m["A"].get("section_ok") is False) or (m["B"].get("section_ok") is False))
print("bars where either teacher says the section is wrong:", sec_bad)
json.dump({"merged": merged, "audit": N}, open(os.path.join(SW, "teacher_merged.json"), "w", encoding="utf-8"),
          ensure_ascii=False, indent=1)
miss = collections.Counter(r.get("why_missed") for r in N.values())
print("no-section audit:", dict(miss))
print("section missed:", [(inputs[i]["bar_name"], len(parse(r.get("deals")))) for i, r in N.items() if r.get("why_missed") == "deals_present_section_missed"])
