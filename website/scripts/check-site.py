#!/usr/bin/env python3
"""Sanity check for the Gatewarden website. Usage: python3 scripts/check-site.py [site_dir]
Exits non-zero on any problem. Used by CI and safe to run locally (stdlib only)."""
import os, re, sys, subprocess, tempfile


def find_site():
    if len(sys.argv) > 1:
        return sys.argv[1]
    for d in ("site", "website/site"):
        if os.path.isfile(os.path.join(d, "index.html")):
            return d
    sys.exit("FAIL: no site/index.html or website/site/index.html found")


d = find_site()
errs = []
# index.html = landing page, play.html = the game; both are checked together
html = open(os.path.join(d, "index.html"), encoding="utf-8").read()
game = os.path.join(d, "play.html")
if os.path.isfile(game):
    g = open(game, encoding="utf-8").read()
    if 'src="config.js"' not in g:
        errs.append("play.html does not load config.js")
    if 'href="play"' not in html and 'href="play.html"' not in html:
        errs.append("index.html (landing) has no link to play.html")
    html += "\n" + g

for f in ("index.html", "play.html", "config.js", "robots.txt"):
    if not os.path.isfile(os.path.join(d, f)):
        errs.append(f"missing {f}")
if "fonts.googleapis" in html or "fonts.gstatic" in html:
    errs.append("index.html still loads Google Fonts (must be local)")
if 'src="config.js"' not in html:
    errs.append("index.html does not load config.js")

# every local file referenced from index.html must exist
refs = set(re.findall(r'(?:src|href|content|poster)="((?:fonts|assets)/[^"]+)"', html))
refs |= set(re.findall(r"url\(((?:fonts|assets)/[^)]+)\)", html))
for r in sorted(refs):
    if not os.path.isfile(os.path.join(d, r)):
        errs.append(f"missing referenced file {r}")

# no external scripts/styles
for tag, m in re.findall(r'(<(?:script|link)[^>]+(?:src|href)="(https?://[^"]+)"[^>]*>)', html):
    if 'rel="canonical"' not in tag:
        errs.append(f"external resource {m}")

cfg = open(os.path.join(d, "config.js"), encoding="utf-8").read()
if "window.GW_CONFIG" not in cfg:
    errs.append("config.js does not define window.GW_CONFIG")
if re.search(r"^(?!\s*//).*\bdev\s*:\s*true", cfg, re.M):
    errs.append("config.js has dev: true (unlock-all test button would be public)")

# JS syntax check if node is available
try:
    tmp = []
    for js in re.findall(r"<script>([\s\S]*?)</script>", html):
        with tempfile.NamedTemporaryFile("w", suffix=".js", delete=False, encoding="utf-8") as t:
            t.write(js)
            tmp.append(t.name)
    for f in tmp + [os.path.join(d, "config.js")]:
        r = subprocess.run(["node", "--check", f], capture_output=True, text=True)
        if r.returncode:
            errs.append(f"JS syntax error in {os.path.basename(f) if f not in tmp else 'inline script'}: {r.stderr.strip()[:300]}")
    for p in tmp:
        os.unlink(p)
except FileNotFoundError:
    print("note: node not found, skipped JS syntax check")

if errs:
    print("FAIL")
    for e in errs:
        print(" -", e)
    sys.exit(1)

demo = "true" if re.search(r"^(?!\s*//).*\bdemo\s*:\s*true", cfg, re.M) else "false"
print(f"OK: {d} is ready to deploy ({len(refs)} local files referenced, demo={demo})")
