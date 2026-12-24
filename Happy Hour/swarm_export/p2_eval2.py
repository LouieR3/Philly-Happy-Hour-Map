"""
p2_eval.py - score pass-2 prompt versions against Louie's corrected deals. Read-only: no Mongo, no writes
outside the scratchpad. Raw model answers are cached, so changing validate/canonicalize/refine re-scores instantly.

  python p2_eval2.py <HappyHourDir> <scratchpad> <versions: live,v2,v5> [--bars id1,id2]

"live" is the prompt the pipeline uses now (Happy Hour/llm_extract.py); v1-v5 are the saved copies in this folder.
The model comes from OLLAMA_MODEL. The cache is keyed on the model, the prompt file's contents and the section text.
(2026-12-24: it was keyed on the prompt's path, so it served 2.0 answers for the 3.0 prompt, and any model's answers
for any other model.)
"""
import collections
import hashlib
import importlib.util
import json
import os
import sys
import time

sys.stdout.reconfigure(encoding="utf-8")
HH, SP = sys.argv[1], sys.argv[2]
VERSIONS = sys.argv[3].split(",")
ONLY = None
if "--bars" in sys.argv:
    ONLY = set(sys.argv[sys.argv.index("--bars") + 1].split(","))
sys.path.insert(0, HH)
os.environ.setdefault("PYTHONIOENCODING", "utf-8")

import bakeoff as B          # noqa: E402
import hh_deals              # noqa: E402
import hh_section            # noqa: E402
import llm_client            # noqa: E402
from drink_normalizer import DrinkNormalizer  # noqa: E402

CACHE = os.path.join(SP, "p2cache")
os.makedirs(CACHE, exist_ok=True)
NORM = DrinkNormalizer()


def load_mod(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


MODS = {"live": os.path.join(HH, "llm_extract.py"),
        "v1": os.path.join(SP, "llm_extract_v1.py"), "v2": os.path.join(SP, "llm_extract_v2_live_backup.py")}
MODS.update({k: os.path.join(SP, f"llm_extract_{k}.py") for k in ("v3", "v4", "v5") if os.path.exists(os.path.join(SP, f"llm_extract_{k}.py"))})


def gold_set():
    sample = {e["id"]: e for e in B.read_jsonl(os.path.join(HH, "bakeoff", "sample.jsonl"))}
    out = {}
    for r in B.read_jsonl(os.path.join(HH, "bakeoff", "review.jsonl")):
        if not r.get("deals_labeled") or not r.get("input_ok", True) or r["id"] not in sample:
            continue
        lines = [d["final"] for d in r["deals"] if isinstance(d.get("final"), str) and d["final"].strip()]
        out[r["id"]] = {"entry": sample[r["id"]], "gold": [B.parse_deal_line(x) for x in lines]}
    return out


def raw_for(ver, bar_id, sec_text, bar_name, hint):
    with open(MODS[ver], encoding="utf-8-sig") as src:
        prompt_file = src.read()
    key = hashlib.sha1("|".join((llm_client.model_name(), prompt_file, sec_text)).encode("utf-8")).hexdigest()[:14]
    f = os.path.join(CACHE, f"{ver}-{bar_id[:24]}-{key}.json")
    if os.path.exists(f):
        return json.load(open(f, encoding="utf-8")), 0.0, True
    mod = load_mod(MODS[ver], "llm_extract_" + ver)
    t0 = time.time()
    try:
        raw = mod.extract_deals(sec_text, bar_name, hint)
        err = None
    except Exception as e:                      # keep the run going: a timeout is a result too
        raw, err = [], f"{type(e).__name__}: {e}"[:200]
    dt = time.time() - t0
    if err is None:
        json.dump(raw, open(f, "w", encoding="utf-8"))
    return (raw if err is None else {"error": err}), dt, False


def pipeline(raw, sec_text, refine):
    deals, dropped = hh_deals.validate(raw, sec_text)
    deals = hh_deals.canonicalize(deals, NORM, trust_normalizer=False)
    if refine:
        deals, d2 = hh_deals.refine(deals)
        dropped = dropped + d2
    return deals, dropped



def name_key(n):
    import re as _re
    return " ".join(_re.findall(r"[a-z0-9]+", (n or "").lower()))


def union(model_deals, heur_deals):
    have = {name_key(d["name"]) for d in model_deals}
    return list(model_deals) + [h for h in heur_deals if name_key(h["name"]) not in have]


def main():
    gs = gold_set()
    if ONLY:
        gs = {k: v for k, v in gs.items() if k in ONLY}
    print(f"gold bars: {len(gs)}  ({sum(len(v['gold']) for v in gs.values())} corrected deals)  versions: {VERSIONS}\n")
    echo_mod = load_mod(MODS["live"], "echo")
    res = collections.defaultdict(lambda: collections.defaultdict(collections.Counter))   # [variant][bar] -> Counter
    detail = {}
    for bid, g in gs.items():
        e = g["entry"]
        sec = hh_section.isolate(e.get("text") or "", source_url=e.get("source_url") or "",
                                 source_type=e.get("source_type") or "", hh_times_raw=e.get("hh_hint") or "")
        if sec["scope"] == "none":
            print(f"{bid[:34]:<34} scope none -> no model call; counts as 'no deals'")
            sec_text = ""
        else:
            sec_text = sec["text"]
        for ver in VERSIONS:
            if not sec_text:
                raw, dt, hit = [], 0.0, True
            else:
                raw, dt, hit = raw_for(ver, bid, sec_text, e.get("bar_name") or "", e.get("hh_hint") or "")
            if isinstance(raw, dict) and raw.get("error"):
                print(f"{bid[:34]:<34} {ver}: ERROR {raw['error']}")
                continue
            for refine in (False, True):
                deals, dropped = pipeline(raw, sec_text, refine)
                c = B.match_deals(g["gold"], deals)
                c["echo"] = sum(1 for n, why in dropped if why == "name_not_in_text" and echo_mod.is_example_echo(n))
                c["dropped"] = len(dropped)
                c["pred"] = len(deals)
                c["gold"] = len(g["gold"])
                res[f"{ver}{'+refine' if refine else ''}"][bid] = c
                detail[f"{ver}{'+refine' if refine else ''}|{bid}"] = {
                    "pred": [B.format_deal_line(d) for d in deals], "dropped": dropped}
            print(f"{bid[:34]:<34} {ver}: {len(raw)} raw -> {res[ver + '+refine'][bid]['pred']} kept "
                  f"(gold {len(g['gold'])})  {'cached' if hit else f'{dt:.0f}s'}")
            if sec_text:
                hv, hdrop = hh_deals.heuristic_deals(sec_text), []
                hd = hh_deals.canonicalize(hv, NORM, trust_normalizer=True)
                mdeals, _ = pipeline(raw, sec_text, True)
                ud = union(mdeals, hd)
                c = B.match_deals(g["gold"], ud)
                c["echo"] = 0; c["dropped"] = 0; c["pred"] = len(ud); c["gold"] = len(g["gold"])
                res[f"{ver}+heur"][bid] = c
                detail[f"{ver}+heur|{bid}"] = {"pred": [B.format_deal_line(d) for d in ud], "dropped": []}
                if ver == VERSIONS[0]:
                    c2 = B.match_deals(g["gold"], hd)
                    c2["echo"] = 0; c2["dropped"] = 0; c2["pred"] = len(hd); c2["gold"] = len(g["gold"])
                    res["heur-only"][bid] = c2
                    detail[f"heur-only|{bid}"] = {"pred": [B.format_deal_line(d) for d in hd], "dropped": []}
    print("\n=== totals over the gold bars ===")
    print(f"{'pipeline':<12} {'TP':>3} {'FP':>3} {'FN':>3} {'precision':>10} {'recall':>7} {'price ok':>9} {'cat ok':>7} {'echoes':>7}")
    for variant, bars in res.items():
        t = collections.Counter()
        for c in bars.values():
            t.update(c)
        p = t["tp"] / (t["tp"] + t["fp"]) if t["tp"] + t["fp"] else float("nan")
        r = t["tp"] / (t["tp"] + t["fn"]) if t["tp"] + t["fn"] else float("nan")
        vok = t["value_ok"] / t["tp"] if t["tp"] else float("nan")
        cok = t["cat_ok"] / t["tp"] if t["tp"] else float("nan")
        print(f"{variant:<12} {t['tp']:>3} {t['fp']:>3} {t['fn']:>3} {p:>10.0%} {r:>7.0%} {vok:>9.0%} {cok:>7.0%} {t['echo']:>7}")
    json.dump(detail, open(os.path.join(SP, "p2_eval2_detail.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print("\n(details per bar: p2_eval_detail.json in the scratchpad)")


main()

