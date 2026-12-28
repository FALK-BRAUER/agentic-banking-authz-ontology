"""Static downloads and query endpoints, generated from ontology/ and the explorer bundle site/ref/data.js.

Writes:
  site/download/   the Turtle files of ontology/ (byte copies), iri-map.csv, reference.owl.jsonld (JSON-LD of the OWL file)
  site/api/index.json                    every class: iri, localName, label, area, url
  site/api/concept/<LocalName>.json      label, definition, superclasses, relations out/in, fields, evidence
  site/api/source/<ID>.json              source row (licence, policy, attribution) and the concepts citing it
A quote appears in the API only when its source's policy is `quote` (second guard after tools/export.py).
Run from the repository root: python3 -I tools/build_static.py   (tools/build.sh runs it)
"""
import csv, json, re, shutil
from pathlib import Path

import rdflib

ROOT = Path(__file__).resolve().parent.parent
ONT, SITE = ROOT / "ontology", ROOT / "site"
DL, API = SITE / "download", SITE / "api"
NS = "https://w3id.org/agentic-banking-authz/ref/"

# ---------------------------------------------------------------- downloads
DL.mkdir(parents=True, exist_ok=True)
for f in sorted(ONT.glob("*")):
    if f.suffix in (".ttl", ".csv"):
        shutil.copyfile(f, DL / f.name)
g = rdflib.Graph(bind_namespaces="none")
g.parse(ONT / "reference.owl.ttl")


def stable_bnodes(graph):
    """Rename blank nodes by a hash of their content (4 rounds, so nested nodes count), so the JSON-LD is reproducible:
    the Turtle parser gives blank nodes fresh random ids on every run."""
    from rdflib import BNode
    import hashlib
    label = {b: "" for b in set(graph.subjects()) | set(graph.objects()) if isinstance(b, BNode)}
    key = lambda t: label.get(t, None) if isinstance(t, BNode) else t.n3()
    for _ in range(4):
        new = {}
        for b in label:
            out = sorted(f"{p.n3()} {key(o)}" for p, o in graph.predicate_objects(b))
            inn = sorted(f"{key(x)} {p.n3()}" for x, p in graph.subject_predicates(b))
            new[b] = hashlib.sha256("\n".join(out + ["<-"] + inn).encode()).hexdigest()[:16]
        label = new
    seen, out = {}, rdflib.Graph(bind_namespaces="none")
    for pfx, ns in graph.namespaces():
        out.bind(pfx, ns)
    for b, h in sorted(label.items(), key=lambda x: x[1]):
        seen[b] = BNode("b" + h + ("" if h not in {v[1:17] for v in seen.values()} else f"x{len(seen)}"))
    for t in graph:
        out.add(tuple(seen.get(x, x) for x in t))
    return out


g = stable_bnodes(g)
ctx = {p: str(n) for p, n in g.namespaces()}
jl = json.loads(g.serialize(format="json-ld", context=ctx, auto_compact=True))


def norm(x, key=""):
    """Sort multi-value arrays (sets in RDF; JSON-LD keeps parser order); @list arrays keep their order."""
    if isinstance(x, dict):
        return {k: norm(v, k) for k, v in x.items()}
    if isinstance(x, list):
        v = [norm(i) for i in x]
        return v if key == "@list" else sorted(v, key=lambda i: json.dumps(i, sort_keys=True, ensure_ascii=False))
    return x


jl = norm(jl)
nodes = jl.get("@graph", [])
nodes.sort(key=lambda n: json.dumps(n, sort_keys=True, ensure_ascii=False))      # stable order (blank node ids are canonical)
jl["@graph"] = nodes
(DL / "reference.owl.jsonld").write_text(json.dumps(jl, indent=1, ensure_ascii=False, sort_keys=True) + "\n", encoding="utf-8")

# ---------------------------------------------------------------- API from the explorer bundle
s = (SITE / "ref" / "data.js").read_text(encoding="utf-8")
D = json.loads(s[len("window.D="):s.index(";\nwindow.D.build.stamp")])
V = D["ontology"]
SRC = {r["id"]: r for r in csv.DictReader(open(ROOT / "tools" / "sources.csv", encoding="utf-8")) if r["policy"] != "drop"}


def name(iri):
    return iri[len(NS):].replace("#", ".") if iri.startswith(NS) else re.split(r"[#/]", iri)[-1]


def src_id(rec):
    raw = re.split(r"[#@]", rec or "")[0]
    for c in (raw, re.sub(r"-C08R?\d*$", "", raw)):
        for x in (c, re.sub(r"-(SPEC|ROW)$", "", c)):
            if x in SRC:
                return x
    return raw or None


def ev(kind, rec, src=None, section="", quote=""):
    sid = src or src_id(rec)
    row = SRC.get(sid, {})
    out = dict(kind=kind, record=rec, source=sid, section=section or None, url=row.get("url") or None)
    if quote and row.get("policy") == "quote":
        out["quote"] = quote
    return out


cls = {c["iri"]: c for c in V["classes"]}
label = lambda iri: (cls[iri]["annotations"].get("prefLabel") or [cls[iri]["label"]])[0] if iri in cls else name(iri)
nodes_ = V.get("annotationNodes", {})
names = {}
for iri in cls:
    n = name(iri)
    assert n not in names, ("file name collision", n, iri, names.get(n))
    names[n] = iri

shutil.rmtree(API / "concept", ignore_errors=True)
shutil.rmtree(API / "source", ignore_errors=True)
(API / "concept").mkdir(parents=True)
(API / "source").mkdir(parents=True)
for sub, what in (("concept", "One JSON record per concept"), ("source", "One JSON record per source")):
    (API / sub / "README.md").write_text(
        f"# api/{sub}\n\n{what}, generated by tools/build_static.py from ontology/ (format: site/api/README.md).\n"
        "Rebuilt on every build; do not edit or add files here.\n", encoding="utf-8")
rows_out, rows_in = {}, {}
for p in V["properties"]:
    rows_out.setdefault(p["domain"], []).append(p)
    if p["range"] in cls:
        rows_in.setdefault(p["range"], []).append(p)
obl = {}
for o in V["obligations"]:
    obl.setdefault(o["cls"], []).append(o)
cites = {}
index = []
for iri, c in sorted(cls.items()):
    a = c["annotations"]
    evidence = []
    if a.get("definitionRecord") or a.get("definitionSource"):
        evidence.append(ev("definition", (a.get("definitionRecord") or [""])[0], src_id((a.get("definitionSource") or [""])[0])))
    for n in a.get("hasSource", []):
        f = nodes_.get(n, {})
        rec = (f.get("recordId") or [""])[0]
        evidence.append(ev("term", rec, quote=(f.get("quote") or [""])[0], section=(f.get("sourceTerm") or [""])[0] and "term: " + f["sourceTerm"][0]))
    for o in obl.get(iri, []):
        evidence.append(dict(ev("obligation", o["rec"], o.get("src") and src_id(o["src"]), o.get("sk") or o.get("loc"), o["q"]), verb=o["v"] or None, stage=o["st"] or None))
    rel = lambda p, tgt: dict(property=p["iri"], label=p["label"], target=tgt, targetLabel=label(tgt) if tgt else None,
                              targetUrl=f"{name(tgt)}.json" if tgt in cls else None, min=p["min"], max=p["max"],
                              evidence=[ev("relation", e["record"], quote=e.get("quote", "")) | ({"provenance": e["provenance"]} if e.get("provenance") else {})
                                        for e in p.get("evidence", [])])
    out_ = [rel(p, p["range"]) for p in rows_out.get(iri, []) if p["kind"] == "relation"]
    in_ = [dict(rel(p, p["domain"]), source=p["domain"]) for p in rows_in.get(iri, []) if p["kind"] == "relation"]
    for r in in_:
        r.pop("target"); r["from"] = r.pop("source"); r["fromLabel"] = r.pop("targetLabel"); r["fromUrl"] = r.pop("targetUrl")
    fields = [dict(property=p["iri"], label=p["label"], datatype=p["range"], min=p["min"], max=p["max"]) for p in rows_out.get(iri, []) if p["kind"] == "field"]
    for e in evidence + [x for r in out_ for x in r["evidence"]]:
        if e["source"]:
            cites.setdefault(e["source"], {}).setdefault(iri, set()).add(e["record"])
    doc = dict(iri=iri, localName=name(iri), label=label(iri), definition=c["comment"] or None,
               area=dict(id=c.get("areaId"), name=c.get("area")),
               deprecated=(a.get("deprecated") or [""])[0] == "true", replacedBy=(a.get("replacedBy") or [None])[0],
               superclasses=[dict(iri=x, label=label(x), url=f"{name(x)}.json" if x in cls else None) for x in c["superclasses"]],
               subclasses=[dict(iri=x, label=label(x), url=f"{name(x)}.json") for x in c["subclasses"] if x in cls],
               relations=dict(out=out_, **{"in": in_}), fields=fields, evidence=evidence,
               sources=sorted({e["source"] for e in evidence if e["source"]}))
    (API / "concept" / f"{name(iri)}.json").write_text(json.dumps(doc, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    index.append(dict(iri=iri, localName=name(iri), label=label(iri), area=c.get("areaId"), url=f"concept/{name(iri)}.json"))
(API / "index.json").write_text(json.dumps(dict(release=D["build"]["release"], count=len(index), concepts=index), indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
for sid, r in sorted(SRC.items()):
    used = cites.get(sid, {})
    doc = dict(id=sid, title=r["title"], issuer=r["issuer"], version=r["version"] or None, url=r["url"] or None, licence=r["licence"],
               policy=r["policy"], attribution=r["attribution"],
               concepts=[dict(iri=i, label=label(i), url=f"../concept/{name(i)}.json", records=sorted(x for x in recs if x)) for i, recs in sorted(used.items())])
    (API / "source" / f"{sid}.json").write_text(json.dumps(doc, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
print(f"api: {len(index)} concepts, {len(SRC)} sources; download: {', '.join(sorted(p.name for p in DL.iterdir() if p.name != 'README.md'))}")
