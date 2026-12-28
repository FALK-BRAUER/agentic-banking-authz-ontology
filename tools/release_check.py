#!/usr/bin/env python3
"""Release check: exits non-zero on any hit. Runs over every file git tracks or would track (git ls-files -co --exclude-standard).

Checks
  1. forbidden tokens (tools/forbidden.py), case-insensitive; the owner name only in LICENSE, LICENSE-DATA, NOTICE and
     the copyright line of README.md; whitelisted occurrences only as forbidden.WHITELIST states (with its reason)
  2. every quote in ontology/ and in the site data (site/ref/data.js, site/api/, site/download/) belongs to a source
     whose policy in tools/sources.csv is `quote`; no definition of a non-`quote` source; BCBS <= 400 words;
     IETF: quoted words per document <= 1/5 of the document (tools/ietf-words.csv)
  3. no withdrawn IRI (tools/withdrawn-iris.sha256) in any file
  4. no file over 20 MB; no secret patterns
Run from the repository root: python3 -I tools/release_check.py      (needs rdflib)
"""
import csv, hashlib, json, re, subprocess, sys
from pathlib import Path

try:
    import rdflib
except ImportError:  # run under the Python named by PY (one with rdflib), e.g. PY=.venv/bin/python
    import os
    if os.environ.get("PY") and os.path.realpath(os.environ["PY"]) != os.path.realpath(sys.executable):
        os.execv(os.environ["PY"], [os.environ["PY"], "-I", *sys.argv])
    sys.exit("rdflib is missing: pip install -r tools/requirements.txt, or set PY to a Python that has it")
from rdflib.namespace import SKOS

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
import forbidden  # noqa: E402

MAX = 20 * 1024 * 1024
BINARY = {".wasm", ".png", ".jpg", ".ico", ".gif", ".woff", ".woff2"}
OWNER_FILES = {"LICENSE", "LICENSE-DATA", "NOTICE"}
NS = "https://w3id.org/agentic-banking-authz/"
SECRETS = [re.compile(x) for x in (r"AKIA[0-9A-Z]{16}", r"-----BEGIN [A-Z ]*PRIVATE KEY-----", r"\bghp_[A-Za-z0-9]{30,}", r"\bsk-[A-Za-z0-9-]{20,}",
                                   r"\bxox[abpr]-[A-Za-z0-9-]{10,}", r"(?i)(api[_-]?key|secret|password|token)\s*[:=]\s*['\"][A-Za-z0-9/+_-]{16,}['\"]")]
FAIL = []


def fail(kind, where, detail):
    FAIL.append((kind, where, detail))


def files():
    out = subprocess.run(["git", "ls-files", "-co", "--exclude-standard"], cwd=ROOT, capture_output=True, text=True, check=True).stdout
    return sorted(set(x for x in out.splitlines() if x and (ROOT / x).is_file()))


FILES = files()
SKIPPED = []

# ---------------------------------------------------------------- 1, 3, 4: per file
TOK = forbidden.tokens()
WL = [(t, re.compile(rx), pre, why) for t, rx, pre, why in forbidden.WHITELIST]
OWNER = re.compile(re.escape(forbidden.OWNER), re.I)
WITHDRAWN = set((ROOT / "tools" / "withdrawn-iris.sha256").read_text().split()) if (ROOT / "tools" / "withdrawn-iris.sha256").exists() else set()
IRI = re.compile(re.escape(NS) + r"[^\s\"'<>\\)\],;]+")
WL_USED = {}
for f in FILES:
    p = ROOT / f
    size = p.stat().st_size
    if size > MAX:
        fail("size", f, f"{size / 1e6:.1f} MB > 20 MB")
    if p.suffix in BINARY:
        SKIPPED.append(f)
        continue
    text = p.read_text(encoding="utf-8", errors="replace")
    for i, line in enumerate(text.splitlines(), 1):
        for t, rx in TOK:
            for m in rx.finditer(line):
                ok = [why for wt, wrx, pre, why in WL if wt == t and f.startswith(pre) and any(w.start() <= m.start() and m.end() <= w.end() for w in wrx.finditer(line))]
                if ok:
                    WL_USED[(t, ok[0])] = WL_USED.get((t, ok[0]), 0) + 1
                else:
                    fail("token", f"{f}:{i}", f"{t!r}: …{line[max(0, m.start() - 50):m.end() + 50]}…")
        if OWNER.search(line) and not (f in OWNER_FILES or (f == "README.md" and line.lstrip().startswith("Copyright"))):
            fail("owner name", f"{f}:{i}", line.strip()[:120])
        for rx in SECRETS:
            if rx.search(line):
                fail("secret pattern", f"{f}:{i}", rx.pattern)
    if WITHDRAWN:
        for iri in set(IRI.findall(text)):
            if hashlib.sha256(iri.encode()).hexdigest() in WITHDRAWN:
                fail("withdrawn IRI", f, iri)

# ---------------------------------------------------------------- 2: quotes by source policy
SRC = {r["id"]: r for r in csv.DictReader(open(ROOT / "tools" / "sources.csv", encoding="utf-8"))}


def base_id(raw):
    raw = re.split(r"[#@]", str(raw or "").strip())[0].strip()
    raw = re.split(r"[#/]", raw)[-1] if raw.startswith("http") else raw
    for c in (raw, re.sub(r"-C08R?\d*$", "", raw)):
        for x in (c, re.sub(r"-(SPEC|ROW)$", "", c)):
            if x in SRC:
                return x
            if "sha256:" + hashlib.sha256(x.encode()).hexdigest() in SRC:
                return "sha256:" + hashlib.sha256(x.encode()).hexdigest()
    return None


def policy(sid):
    return SRC[sid]["policy"] if sid in SRC else "ref-only"


ln = lambda u: re.split(r"[#/]", str(u).rstrip("/#"))[-1]
QUOTES = {}                       # text -> set of source ids (from ontology/)
G = rdflib.Graph(bind_namespaces="none")
for f in sorted((ROOT / "ontology").glob("*.ttl")):
    G.parse(f)


def node_src(s):
    for p, o in G.predicate_objects(s):
        if ln(p) == "source" and isinstance(o, rdflib.URIRef):
            return base_id(ln(o))
    for p, o in G.predicate_objects(s):
        if ln(p) == "recordId":
            return base_id(str(o))
    return None


parent = {o: s for s, p, o in G if ln(p) == "condition"}
for s, p, o in G:
    if not isinstance(o, rdflib.Literal):
        continue
    name = ln(p)
    if name in ("quote", "verbQuote") or (name == "value" and s in parent):
        sid = node_src(parent.get(s, s))
        QUOTES.setdefault(str(o), set()).add(sid)
        if policy(sid) != "quote":
            fail("quote of a non-quote source", "ontology/", f"{sid}: {str(o)[:100]}")
for s in set(G.subjects(SKOS.definition, None)):
    ds = [o for p, o in G.predicate_objects(s) if ln(p) == "definitionSource"]
    if ds and policy(base_id(ds[0])) != "quote":
        fail("definition of a non-quote source", "ontology/", f"{ln(s)} ({ds[0]})")
    if ds:                                       # a definition read from a source is quoted text of that source
        for o in G.objects(s, SKOS.definition):
            QUOTES.setdefault(str(o), set()).add(base_id(ds[0]))


def words_of(sid):
    return sum(len(t.split()) for t, ss in QUOTES.items() if sid in ss)


bw = words_of("BCBS-OPRES")
if bw > 400:
    fail("BCBS cap", "ontology/", f"{bw} words quoted > 400")
IETF = []
for r in csv.DictReader(open(ROOT / "tools" / "ietf-words.csv", encoding="utf-8")):
    w = words_of(r["id"])
    share = w / int(r["words"]) if int(r["words"]) else 1
    IETF.append((r["id"], w, int(r["words"]), share))
    if share > 0.2:
        fail("IETF share", r["id"], f"{w} of {r['words']} words = {share:.1%} > 20%")
for sid in SRC:
    if SRC[sid]["licence"].startswith("IETF") and sid not in {x[0] for x in IETF} and words_of(sid):
        fail("IETF share", sid, "no document length in tools/ietf-words.csv")

# site data: any non-empty quote must name a quote-policy source
QK, SK = ("quote", "q"), ("src", "source", "sourceId", "record", "rec", "recordId")


def walk(x, where, ctx=None):
    if isinstance(x, dict):
        q = next((x[k] for k in QK if isinstance(x.get(k), (str, list)) and x.get(k)), None)
        if q:
            sid = None
            for k in SK:
                v = x.get(k)
                v = v[0] if isinstance(v, list) and v else v
                if v and base_id(v):
                    sid = base_id(v); break
            qs = q if isinstance(q, list) else [q]
            if policy(sid) != "quote":
                fail("quote of a non-quote source", where, f"{sid}: {str(qs[0])[:100]}")
        for v in x.values():
            walk(v, where)
    elif isinstance(x, list):
        for v in x:
            walk(v, where)


DJ = ROOT / "site" / "ref" / "data.js"
if DJ.exists():
    s_ = DJ.read_text(encoding="utf-8")
    D = json.loads(s_[len("window.D="):s_.index(";\nwindow.D.build.stamp")])
    walk(D["ontology"], "site/ref/data.js")
    for k_, node in D["ontology"].get("annotationNodes", {}).items():     # {quote: [...], recordId: [...]}
        walk({"quote": node.get("quote"), "recordId": node.get("recordId")}, "site/ref/data.js annotationNodes")
    if "/" + "Users/" in s_ or re.search(r'"(path|config)":"/', s_):
        fail("absolute path", "site/ref/data.js", "config/path fields")
for f in sorted((ROOT / "site" / "api").rglob("*.json")):
    walk(json.loads(f.read_text(encoding="utf-8")), str(f.relative_to(ROOT)))
for f in sorted((ROOT / "site" / "download").glob("*.ttl")):
    o_ = ROOT / "ontology" / f.name
    if not o_.exists() or o_.read_bytes() != f.read_bytes():
        fail("download differs from ontology/", str(f.relative_to(ROOT)), "")
JL = ROOT / "site" / "download" / "reference.owl.jsonld"
if JL.exists():
    def jl(x):
        if isinstance(x, dict):
            for k, v in x.items():
                if k.split(":")[-1] in ("quote", "verbQuote"):
                    for it in (v if isinstance(v, list) else [v]):
                        t = it.get("@value") if isinstance(it, dict) else it
                        if t not in QUOTES or not any(policy(s) == "quote" for s in QUOTES[t]):
                            fail("JSON-LD quote not an allowed quote", "site/download/reference.owl.jsonld", str(t)[:100])
                jl(v)
        elif isinstance(x, list):
            for v in x:
                jl(v)
    jl(json.loads(JL.read_text(encoding="utf-8")))

# ---------------------------------------------------------------- report
print(f"release check: {len(FILES)} files ({len(SKIPPED)} binary, size-checked only: {', '.join(SKIPPED)})")
print(f"quotes in ontology/: {len(QUOTES)} distinct texts; BCBS {bw} words (cap 400)")
print("IETF quoted words per document (cap 20%): " + "; ".join(f"{i} {w}/{n} {s:.1%}" for i, w, n, s in sorted(IETF, key=lambda x: -x[3])))
for (t, why), n in sorted(WL_USED.items()):
    print(f"whitelisted {t!r} x{n}: {why}")
if FAIL:
    for k, w, d in FAIL[:60]:
        print(f"FAIL {k:32} {w}  {d}")
    print(f"release check FAILED: {len(FAIL)} hits")
    sys.exit(1)
print("release check passed")
