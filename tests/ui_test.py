"""Rendered-page checks of the static site (ported from the explorer's UI test): serves site/ over http on 127.0.0.1, loads
each route in headless Chrome and checks the rendered DOM for strings it must / must not contain. Also loads sparql.html,
runs each example query and requires rows, and reads the API index.

Run:  python3 -I tests/ui_test.py            (needs Google Chrome; CHROME=<path> to choose the binary)
      python3 -I tests/ui_test.py --bite     every route check must go red on a broken copy of the site
"""
import functools, http.server, json, os, re, shutil, socketserver, subprocess, sys, tempfile, threading, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CHROME = os.environ.get("CHROME") or next((p for p in ("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
                                                        shutil.which("google-chrome") or "", shutil.which("chromium") or "") if p and Path(p).exists()), None)
BRAND = '<a class="brand" href="#/">Reference ontology 0.4</a>'
FOOT = "Quoted excerpts remain © their owners"
ROUTES = {   # page -> (must contain, must not contain)
    "ref/index.html#/": ([BRAND, FOOT, "Search all areas"], ["undefined", "NaN"]),
    "ref/index.html#/e/Grant": ([BRAND, "OAUTH-GM#7", "Relations"], ["undefined", "NaN"]),
    "ref/index.html#/e/Grant/obligations": ([BRAND, "Quote not reproduced (source terms)", "OAUTH-GM"], ["undefined"]),
    "ref/index.html#/src/MAS-TRM": ([BRAND, "reference only (record id, section, link)", "https://www.mas.gov.sg/"], ["undefined"]),
    "ref/index.html#/src/RFC6749": ([BRAND, "IETF Trust Legal Provisions", "short excerpts reproduced"], ["undefined"]),
    "ref/index.html#/j": ([BRAND, "Journey"], ["undefined", "NaN"]),
    "sparql.html#ex=0": (['data-ready="1"', 'id="rows"', "ref:"], ["Query error", "Could not load"]),
    "sparql.html#ex=1": (['data-ready="1"', 'id="rows"', "ref:"], ["Query error", "Could not load"]),
    "sparql.html#ex=2": (['data-ready="1"', 'id="rows"', "ref:"], ["Query error", "Could not load"]),
}


def serve(folder):
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a):
            pass
    h = functools.partial(Quiet, directory=str(folder))
    srv = socketserver.TCPServer(("127.0.0.1", 0), h)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def dom(base, route):
    r = subprocess.run([CHROME, "--headless=new", "--disable-gpu", "--no-first-run", "--virtual-time-budget=60000", "--dump-dom", base + route],
                       capture_output=True, text=True, timeout=120)
    return r.stdout


def run(folder):
    srv = serve(folder)
    base = f"http://127.0.0.1:{srv.server_address[1]}/"
    out = []
    try:
        for route, (must, mustnot) in ROUTES.items():
            h = dom(base, route)
            miss = [m for m in must if m not in h]
            bad = [m for m in mustnot if re.search(r"(?<![A-Za-z])" + re.escape(m) + r"(?![A-Za-z])", re.sub(r"<script.*?</script>", "", h, flags=re.S))]
            rows = re.search(r'data-rows="(\d+)"', h)
            if route.startswith("sparql") and not (rows and int(rows.group(1)) > 0):
                miss.append("rows > 0")
            out.append((route, not miss and not bad, miss, bad, rows.group(1) if rows else ""))
        try:
            idx = json.load(urllib.request.urlopen(base + "api/index.json"))
            c = json.load(urllib.request.urlopen(base + "api/" + idx["concepts"][0]["url"]))
            ok = idx["count"] == len(idx["concepts"]) > 1000 and c["iri"] == idx["concepts"][0]["iri"]
            out.append(("api/index.json + first concept", ok, [], [], idx["count"]))
        except Exception as e:                      # a missing or broken file is a failed check, not a crash
            out.append(("api/index.json + first concept", False, [str(e)], [], ""))
    finally:
        srv.shutdown()
    return out


def broken_copy():
    tmp = Path(tempfile.mkdtemp(prefix="ui-bite-"))
    shutil.copytree(ROOT / "site", tmp / "site")
    s = tmp / "site"
    d = (s / "ref" / "data.js").read_text(encoding="utf-8")
    (s / "ref" / "data.js").write_text(d.replace('"title":"Reference ontology 0.4"', '"title":"Broken 0.0"'), encoding="utf-8")
    sp = (s / "sparql.html").read_text(encoding="utf-8")
    (s / "sparql.html").write_text(sp.replace('const FILES = ["reference.owl.ttl", "reference.shacl.ttl", "obligations.ttl", "process.ttl"];', "const FILES = [];"), encoding="utf-8")
    (s / "api" / "index.json").write_text(json.dumps(dict(count=1, concepts=[dict(iri="x", url="concept/none.json")])), encoding="utf-8")
    return s


def main():
    if not CHROME:
        print("ui test: no Chrome found (set CHROME)"); sys.exit(2)
    bite = "--bite" in sys.argv
    res = run(broken_copy() if bite else ROOT / "site")
    failed = 0
    for route, ok, miss, bad, n in res:
        if bite:
            print(("GREEN (dead check) " if ok else "red (bites)        ") + route)
            failed += ok
        else:
            print(("ok   " if ok else "FAIL ") + route + (f"  rows={n}" if n else "") + ("" if ok else f"  missing {miss} unwanted {bad}"))
            failed += not ok
    print(("every route check went red on the broken copy" if not failed else f"{failed} checks did not bite") if bite else ("all passed" if not failed else f"{failed} failed"))
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
