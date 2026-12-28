#!/usr/bin/env python3
"""Independent recount of the exported ontology (rdflib over ontology/, no explorer code, no bundle).

The explorer tests (tests/model_test.js) compare the explorer's model of site/ref/data.js with these numbers: two
derivations of one fact. Prints JSON; tests/run.sh writes it to build/recount.json.
Run from the repository root: python3 -I tools/recount.py
"""
import collections, csv, json, re, sys
from pathlib import Path

try:
    import rdflib
except ImportError:  # run under the Python named by PY (one with rdflib), e.g. PY=.venv/bin/python
    import os
    if os.environ.get("PY") and os.path.realpath(os.environ["PY"]) != os.path.realpath(sys.executable):
        os.execv(os.environ["PY"], [os.environ["PY"], "-I", *sys.argv])
    sys.exit("rdflib is missing: pip install -r tools/requirements.txt, or set PY to a Python that has it")
from rdflib import BNode, Literal, URIRef
from rdflib.namespace import OWL, RDF, RDFS, SKOS

ROOT = Path(__file__).resolve().parent.parent
ONT = ROOT / "ontology"
REF = "https://w3id.org/agentic-banking-authz/ref/"
RV = "https://w3id.org/agentic-banking-authz/vocab/"
LINKML_PV = URIRef("https://w3id.org/linkml/permissible_values")
DCT_SOURCE = URIRef("http://purl.org/dc/terms/source")
R = lambda x: URIRef(REF + x)
V = lambda x: URIRef(RV + x)

g = rdflib.Graph(bind_namespaces="none"); g.parse(ONT / "reference.owl.ttl")
ob = rdflib.Graph(bind_namespaces="none"); ob.parse(ONT / "obligations.ttl")
SRC = {r["id"]: r for r in csv.DictReader(open(ROOT / "tools" / "sources.csv", encoding="utf-8"))}


def base(raw):
    raw = re.split(r"[#@]", str(raw))[0]
    raw = raw.rsplit("/", 1)[-1]
    for c in (raw, re.sub(r"-C08R?\d*$", "", raw)):
        for x in (c, re.sub(r"-(SPEC|ROW)$", "", c)):
            if x in SRC:
                return x
    return raw


pol = lambda sid: SRC[sid]["policy"] if sid in SRC else "ref-only"

# ---- classes: named class, or subject of rdfs:subClassOf; not a member or owner of a value enumeration; not external
ext = ("http://www.w3.org/", "https://w3id.org/linkml/")
values = set(g.objects(None, LINKML_PV)) | {m for l in g.objects(None, OWL.oneOf) for m in rdflib.collection.Collection(g, l)}
enums = set(g.subjects(LINKML_PV, None)) | set(g.subjects(OWL.oneOf, None))
cand = {c for c in g.subjects(RDF.type, OWL.Class)} | {c for c in g.subjects(RDF.type, RDFS.Class)} | {c for c in g.subjects(RDFS.subClassOf, None)}
classes = {c for c in cand if isinstance(c, URIRef) and c not in values and c not in enums and not str(c).startswith(ext)}
first = lambda s, p: next(iter(g.objects(s, p)), None)
deprecated = {c for c in classes if str(first(c, OWL.deprecated) or "") == "true"}
out_scope = {c for c in classes - deprecated if first(c, R("scope")) is not None}
listed = classes - deprecated - out_scope
area_of = {}
for c in listed:
    a = first(c, R("area"))
    n = first(a, SKOS.notation) if a is not None else None
    area_of[c] = str(n) if n is not None else "unplaced"
areas = collections.Counter(area_of.values())

# ---- obligations
obls = set(ob.subjects(RDF.type, V("Obligation")))
o_src = {o: base(str(ob.value(o, DCT_SOURCE))) for o in obls}
with_q = {o for o in obls if ob.value(o, V("quote")) is not None}
verbs = collections.Counter(str(ob.value(o, V("verb"))) for o in obls if ob.value(o, V("verb")) is not None)

# ---- lifecycle
trans = set(g.objects(None, R("hasTransition")))
initial = {t for t in trans if str(first(t, R("initialTransition")) or "").lower() == "true"}
terminal = list(g.subject_objects(R("terminalState")))
not_state = list(g.subject_objects(R("notAState")))

# ---- axioms and evidence quotes
axioms = set(g.subjects(RDF.type, OWL.Axiom))
ax_q = {a for a in axioms if first(a, R("quote")) is not None}
ax_prov = {a for a in axioms if first(a, R("provenance")) is not None}
quote_by_policy = collections.Counter()
for s, p, o in list(g) + list(ob):
    if isinstance(o, Literal) and str(p) in (REF + "quote", RV + "quote", RV + "verbQuote"):
        src = (g if (s, p, o) in g else ob).value(s, DCT_SOURCE) or (g if (s, p, o) in g else ob).value(s, R("recordId") if (s, p, o) in g else V("recordId"))
        quote_by_policy[pol(base(src))] += 1
ref_only_rows = sum(1 for o in obls if pol(o_src[o]) == "ref-only")
used = {base(r) for r in g.objects(None, R("recordId"))} | set(o_src.values())

# ---- one class, read the long way: Grant
grant = R("Grant")
out = dict(
    classes=len(classes), deprecated=len(deprecated), outOfScope=len(out_scope), listed=len(listed),
    areas=dict(sorted(areas.items())),
    objectProperties=len({p for p in g.subjects(RDF.type, OWL.ObjectProperty) if isinstance(p, URIRef)}),
    datatypeProperties=len({p for p in g.subjects(RDF.type, OWL.DatatypeProperty) if isinstance(p, URIRef)}),
    obligations=len(obls), obligationsWithQuote=len(with_q), obligationsRefOnly=ref_only_rows, obligationsMUST=verbs.get("MUST", 0),
    conditions=sum(1 for _ in ob.subject_objects(V("condition"))), verbQuotes=sum(1 for _ in ob.subject_objects(V("verbQuote"))),
    sectionKeys=sum(1 for _ in ob.subject_objects(V("sectionKey"))),
    transitions=len(trans), initialTransitions=len(initial), terminalMarks=len(terminal), notAStateMarks=len(not_state),
    transitionActor=sum(1 for t in trans if first(t, R("transitionActor")) is not None),
    axioms=len(axioms), axiomsWithQuote=len(ax_q), axiomsWithProvenance=len(ax_prov),
    quotesByPolicy=dict(sorted(quote_by_policy.items())),
    sourcesByPolicy=dict(sorted(collections.Counter(r["policy"] for r in SRC.values()).items())),
    sourcesUsedByPolicy=dict(sorted(collections.Counter(pol(s) for s in used).items())), sourcesUsed=len(used),
    grant=dict(obligations=sum(1 for o in obls if ob.value(o, V("boundConcept")) == grant),
               definitionRecord=str(first(grant, R("definitionRecord")) or ""), area=area_of.get(grant)),
)
json.dump(out, sys.stdout, indent=1)
print()
