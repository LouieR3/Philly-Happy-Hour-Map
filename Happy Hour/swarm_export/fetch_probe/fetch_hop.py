import sys, site
sys.path.append(site.getusersitepackages())   # -I hides user packages (PyMuPDF)
"""One hop: follow each problem bar's happy/menu/PDF/iframe links (and a few usual paths) and run the real section finder."""
import json, re, sys, time
from urllib.parse import urljoin, urlparse
HH, sp = sys.argv[1], sys.argv[2]
sys.path.insert(0, HH)
import requests
from bs4 import BeautifulSoup
import hh_section, pdf_text
sys.stdout.reconfigure(encoding="utf-8")
UA = {"User-Agent": "Mozilla/5.0 (compatible; MappyHourBot/1.0; +happy-hour discovery)"}
probe = json.load(open(sp + r"\fetch_probe.json", encoding="utf-8"))
rows = {r["bar_name"]: r for r in map(json.loads, open(sp + r"\swarm\inputs.jsonl", encoding="utf-8"))}

def get(url):
    if ".pdf" in url.lower():
        return "pdf", pdf_text.fetch_layout_text(url) or "", []
    g = requests.get(url, headers=UA, timeout=20)
    if g.status_code != 200:
        return "html", "", []
    if "pdf" in g.headers.get("Content-Type", "").lower():
        return "pdf", pdf_text.fetch_layout_text(url) or "", []
    s = BeautifulSoup(g.text, "html.parser")
    links = [(a.get_text(" ", strip=True), urljoin(g.url, a["href"])) for a in s.find_all("a", href=True)]
    for tag in s(["script", "style", "noscript"]):
        tag.decompose()
    return "html", s.get_text("\n", strip=True), links

res = []
for p in probe:
    base = p["url"]
    host = urlparse(base).netloc.replace("www.", "")
    r = rows.get(p["bar"], {})
    cands = list(p.get("hh_links", [])) + list(p.get("pdf", [])) + list(p.get("menu_links", [])) + list(p.get("iframes", []))
    root = "{0.scheme}://{0.netloc}".format(urlparse(base))
    cands += [root + x for x in ("/happy-hour", "/menu", "/menus", "/drinks", "/specials")]
    seen, hits, tried = {base.split("#")[0].rstrip("/")}, [], 0
    for u in cands:
        k = u.split("#")[0].rstrip("/")
        if not u.startswith("http") or k in seen or tried >= 8:
            continue
        if host not in urlparse(u).netloc and ".pdf" not in u.lower() and u not in p.get("iframes", []):
            continue
        seen.add(k)
        tried += 1
        try:
            kind, text, links = get(u)
        except Exception as e:
            continue
        sec = hh_section.isolate(text, source_url=u, source_type=kind, hh_times_raw=r.get("hh_times_raw", ""))
        if sec["scope"] != "none":
            n = len(re.findall(r"\$\s?\d|(?:\.\.|^|\s)\d{1,2}(?:\.\d\d)?\s*$", sec["text"], re.M))
            if n >= 2:
                hits.append({"url": u, "kind": kind, "scope": sec["scope"], "prices": n, "head": sec["text"][:500]})
        time.sleep(0.3)
    hits.sort(key=lambda h: (-("happy" in h["url"].lower()), -h["prices"]))
    res.append({"bar": p["bar"], "why": p["why"], "tried": tried, "hits": hits})
    best = hits[0] if hits else None
    print(f'{p["bar"][:28]:<28} {p["why"][:10]:<10} tried={tried} ' + (f'FOUND {best["prices"]:>3} price lines  {best["url"][:80]}' if best else "nothing"), flush=True)
json.dump(res, open(sp + r"\fetch_hop.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print("bars with a priced happy-hour section one hop away:", sum(1 for x in res if x["hits"]), "of", len(res))
