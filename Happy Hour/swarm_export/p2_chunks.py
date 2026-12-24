"""Split the swarm inputs into teacher work files. Section bars: two independent copies (A and B) so disagreements
show which calls are ambiguous. No-section bars: one copy, with the full stored text (capped)."""
import json
import os
import random
import sys

sys.stdout.reconfigure(encoding="utf-8")
SP = sys.argv[1]
SW = os.path.join(SP, "swarm")
rows = [json.loads(l) for l in open(os.path.join(SW, "inputs.jsonl"), encoding="utf-8")]
sec = [r for r in rows if r["scope"] != "none"]
non = [r for r in rows if r["scope"] == "none"]


def slim(r, full):
    return {"id": r["id"], "bar_name": r["bar_name"], "neighborhood": r["neighborhood"], "source_url": r["source_url"],
            "source_type": r["source_type"], "hh_times_raw": r["hh_times_raw"][:300], "scope": r["scope"],
            "text": (r["text"][:3500] if full else r["scope_text"])}


def write(name, items):
    with open(os.path.join(SW, name), "w", encoding="utf-8") as f:
        for r in items:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")


made = []
for copy, seed in (("A", 1), ("B", 2)):
    order = sec[:]
    random.Random(seed).shuffle(order)
    n = 6
    size = -(-len(order) // n)
    for i in range(n):
        part = order[i * size:(i + 1) * size]
        if part:
            fn = f"teach_in_{copy}{i + 1}.jsonl"
            write(fn, [slim(r, False) for r in part])
            made.append((fn, len(part), sum(len(r["scope_text"]) for r in part)))
size = -(-len(non) // 3)
for i in range(3):
    part = non[i * size:(i + 1) * size]
    if part:
        fn = f"teach_in_N{i + 1}.jsonl"
        write(fn, [slim(r, True) for r in part])
        made.append((fn, len(part), sum(min(len(r["text"]), 3500) for r in part)))
for m in made:
    print(m)
