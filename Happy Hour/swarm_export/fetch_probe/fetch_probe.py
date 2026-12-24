"""Static probe: what does each problem bar's page hold BEFORE any browser rendering? Read-only GETs, one at a time."""
import json, re, sys
from urllib.parse import urljoin
import requests
from bs4 import BeautifulSoup
sys.stdout.reconfigure(encoding="utf-8")
sp = sys.argv[1]
rows = {r["id"]: r for r in map(json.loads, open(sp + r"\swarm\inputs.jsonl", encoding="utf-8"))}
aud = json.load(open(sp + r"\swarm\teacher_merged.json", encoding="utf-8"))["audit"]
want = [(rows[k], v["why_missed"]) for k, v in aud.items() if k in rows and v.get("why_missed") in ("menu_behind_click_or_image", "times_only")]
want += [(r, "known_" + r["bar_name"][:6]) for r in rows.values() if r["bar_name"] in ("Harper's Garden", "Veda - Modern Indian Bistro", "El Rey")]
UA = {"User-Agent": "Mozilla/5.0 (compatible; MappyHourBot/1.0; +happy-hour discovery)"}
PLAT = {"squarespace": "squarespace", "wix": "wixstatic", "elementor": "elementor", "wordpress": "wp-content",
        "bentobox": "getbento", "toast": "toasttab", "spothopper": "spothopper", "popmenu": "popmenu", "canva": "canva.com",
        "singleplatform": "singleplatform", "untappd": "untappd"}
out = []
for r, why in want:
    url = r["source_url"]
    d = {"bar": r["bar_name"], "why": why, "url": url}
    try:
        g = requests.get(url, headers=UA, timeout=20)
        d["status"] = g.status_code
        h = g.text
        s = BeautifulSoup(h, "html.parser")
        d["iframes"] = [f.get("src") or f.get("data-src") or "" for f in s.find_all("iframe")]
        d["iframes"] = [x[:90] for x in d["iframes"] if x and not re.search(r"googletagmanager|recaptcha|youtube|maps\.google|google\.com/maps|facebook|doubleclick|vimeo", x)]
        links = [(a.get_text(" ", strip=True)[:40], urljoin(g.url, a["href"])) for a in s.find_all("a", href=True)]
        d["pdf"] = sorted({u for t, u in links if ".pdf" in u.lower()})[:5]
        d["hh_links"] = sorted({u for t, u in links if re.search(r"happy[\s\-_]*hour|happy|specials", t + " " + u, re.I)})[:5]
        d["menu_links"] = sorted({u for t, u in links if re.search(r"menu|drink", t + " " + u, re.I)})[:5]
        d["hh_imgs"] = [urljoin(g.url, i.get("src") or i.get("data-src") or "")[:110] for i in s.find_all("img")
                        if re.search(r"happy|hh[_\-]|specials|menu", (i.get("src") or i.get("data-src") or "") + " " + (i.get("alt") or ""), re.I)][:4]
        d["buttons"] = [b.get_text(" ", strip=True)[:30] for b in s.find_all(["button"]) + s.find_all(attrs={"role": "tab"})
                        if re.search(r"happy|drink|menu", b.get_text(" ", strip=True), re.I)][:5]
        low = h.lower()
        d["plat"] = [k for k, v in PLAT.items() if v in low]
        for tag in s(["script", "style", "noscript"]):
            tag.decompose()
        txt = s.get_text("\n", strip=True)
        d["chars"] = len(txt)
        d["prices"] = len(re.findall(r"\$\s?\d", txt))
    except Exception as e:
        d["status"] = type(e).__name__
    out.append(d)
    print(f'{d["bar"][:28]:<28} {why[:10]:<10} {str(d.get("status")):<6} chars={d.get("chars",0):>6} $={d.get("prices",0):>3} '
          f'iframe={len(d.get("iframes",[]))} pdf={len(d.get("pdf",[]))} hhlink={len(d.get("hh_links",[]))} menu={len(d.get("menu_links",[]))} '
          f'img={len(d.get("hh_imgs",[]))} btn={len(d.get("buttons",[]))} {",".join(d.get("plat",[]))}', flush=True)
json.dump(out, open(sp + r"\fetch_probe.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
