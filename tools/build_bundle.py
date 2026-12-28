"""Build one data file per explorer instance (<id>/data.js) from the instance config (instances.json).

Each instance is pinned to one ontology (its current release). Ontology content (classes, properties, value lists, states,
transitions, hierarchy, areas) is read generically by ontomodel.py from the files the config lists; nothing here names a
class or expects a count of the ontology. Cross-links between the instances (skos:closeMatch where stated, else the same
name) are computed here and written into each instance's data file. Fixed numbers live only in golden_test.py.

Run:   tools/build.sh                     writes site/<id>/data.js, build/stamp.json, build/build-report.json
       tools/build.sh --selftest          every check family must go red on a broken copy
       python3 -I tools/build_bundle.py --config X.json --out DIR      build from another config into another folder
"""
import argparse, collections, copy, csv, datetime, hashlib, json, os, re, subprocess, sys
from pathlib import Path
import rdflib
from rdflib.namespace import RDF, RDFS, SKOS
sys.path.insert(0, str(Path(__file__).resolve().parent))   # python -I does not put the script folder on the path
import ontomodel as om

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
APP = ROOT / "site" / "app"                     # explorer code (model.js, app.js)
ap = argparse.ArgumentParser()
ap.add_argument("--config", default=str(HERE / "instances.json"))
ap.add_argument("--out", default=str(ROOT / "site"))
ap.add_argument("--report-dir", default=str(ROOT / "build"))
ap.add_argument("--selftest", action="store_true")
ARGS = ap.parse_args()
CFG_PATH = Path(ARGS.config).resolve()
CFG = json.load(open(CFG_PATH, encoding="utf-8"))
MB = CFG_PATH.parent
OUT = Path(ARGS.out).resolve(); OUT.mkdir(parents=True, exist_ok=True)
REP = Path(ARGS.report_dir).resolve(); REP.mkdir(parents=True, exist_ok=True)
WARN = []


def warn(kind, **kw):
    WARN.append(dict(kind=kind, **kw))


def rows(p):
    return list(csv.DictReader(open(p, encoding="utf-8")))


def title(spec):
    return f"{spec['name']} {spec['release']}".strip()


# ------------------------------------------------------------------ instances (generic)
P = om.Prefixes()
RULES = CFG.get("rules", {})
SPECS = CFG["instances"]
IDS = list(SPECS)
INST = {}
for iid, spec in SPECS.items():
    INST[iid] = om.extract(dict(spec, id=iid, label=title(spec), kind=iid), MB, RULES, P)
    _mu, _ti = INST[iid].pop("_marksUnused"), INST[iid].pop("_transIncomplete")
    if _mu:
        warn("state-mark-not-on-a-state", instance=iid, count=len(_mu), marks=_mu[:50])
    if _ti:
        warn("transition-node-incomplete", instance=iid, count=len(_ti), nodes=_ti[:50])
short = P.curie

# areas: an instance with its own area annotation is placed by it and the overrides only; any other instance by the
# overrides, the area file, its taxonomy and closeMatch to a placed class of an instance placed before it
AR = CFG.get("areas", {})
cols = AR.get("file_columns", {})
T_OVR = om.read_area_table(MB / AR["overrides"], P, "class_iri", "area", "area_name", ("reason",)) if AR.get("overrides") else {}
T_FILE = om.read_area_table(MB / AR["file"], P, cols.get("iri", "iri"), cols.get("area", "area"), cols.get("name"), ("rule", "reason")) if AR.get("file") else {}
if AR.get("file") and not (MB / AR["file"]).exists():
    warn("area-file-missing", path=AR["file"], effect="classes without override, taxonomy or closeMatch are Unplaced")
TABLES = [("override", T_OVR), ("area file", T_FILE)]
ANN, PLACEMENT = {}, {}
for iid in sorted(IDS, key=lambda i: not SPECS[i].get("area_annotation")):
    v, spec = INST[iid], SPECS[iid]
    own = bool(spec.get("area_annotation"))
    ANN[iid] = om.read_area_annotation(v, spec["area_annotation"]) if own else {}
    vt = [("annotation", ANN[iid]), ("override", T_OVR)] if own else TABLES
    use_tax, use_cm = (False, False) if own else (AR.get("use_taxonomy", True), AR.get("use_closematch", True))
    PLACEMENT[iid] = dict(tables=[t for t, _ in vt], taxonomy=bool(use_tax), closeMatch=bool(use_cm))
    placed = [INST[o] for o in IDS if o != iid and "areas" in INST[o]]
    v["areas"] = om.assign_areas(v, vt, placed[0] if placed else None, use_tax, use_cm, AR.get("catalogue"))
CAT = {a["id"]: a["name"] for a in AR.get("catalogue", [])}
if CAT:
    for tname, tab in TABLES + [("annotation", t) for t in ANN.values() if t]:
        for k, r in tab.items():
            if CAT.get(r["areaId"]) != r["areaName"]:
                warn("area-not-in-catalogue", table=tname, iri=k, area=r["areaId"], name=r["areaName"])

# process files: stage set (rules.stage_fields) and sequence evidence (rules.sequence_fields)
SF, QF, OF = RULES.get("stage_fields", {}), RULES.get("sequence_fields", {}), RULES.get("obligation_fields", {})


def nodes(g, typ):
    """Named individuals typed with a class of local name `typ`, with {local predicate name: first object}."""
    out = []
    for s_, t in g.subject_objects(RDF.type):
        if isinstance(s_, rdflib.URIRef) and om.local(t) == typ:
            out.append((s_, {om.local(p_): o for p_, o in g.predicate_objects(s_)}))
    return out


def read_process(paths):
    g = om.parse(paths)
    stages = [dict(id=om.local(s_), label=str(g.value(s_, RDFS.label) or om.local(s_)),
                   order=int(f[SF["order"]]) if str(f.get(SF.get("order"), "")).isdigit() else None,
                   definition=str(g.value(s_, SKOS.definition) or ""))
              for s_, f in nodes(g, SF.get("type"))] if SF else []
    stages.sort(key=lambda d: (d["order"] is None, d["order"] or 0, d["id"]))
    seq = sorted([dict(src=om.local(f.get(QF["source"], "")), a=om.local(f.get(QF["first"], "")), b=om.local(f.get(QF["then"], "")),
                       q=str(f.get(QF["quote"], "")), rec=str(f.get(QF["record"], "")))
                  for _, f in nodes(g, QF.get("type"))], key=lambda d: d["rec"]) if QF else []
    return stages, seq


for iid, spec in SPECS.items():
    v = INST[iid]
    v["stages"], v["sequence"] = read_process([(MB / f).resolve() for f in spec["process"]]) if spec.get("process") else ([], [])

# obligations: rv:Obligation nodes bound to a class IRI; a row whose IRI is not a class of the instance is reported
OBL_COUNTS, OBL_MAPPED, OBL_BYCONCEPT = {}, {}, {}


def obl_conditions(g, s):
    """Condition nodes of one obligation (rules.obligation_fields.condition): [{t: text, loc: locator}] in stated order."""
    out = []
    for n in (o_ for p_, o_ in g.predicate_objects(s) if om.local(p_) == OF["condition"]):
        f = {om.local(p_): o for p_, o in g.predicate_objects(n)}
        o_ = str(f.get(OF.get("condition_order", ""), ""))
        t = str(n) if isinstance(n, rdflib.Literal) else str(f.get(OF.get("condition_text", ""), ""))
        out.append((int(o_) if o_.isdigit() else 0, str(n), dict(t=t, loc=str(f.get(OF["locator"], "")))))
    return [x[2] for x in sorted(out, key=lambda x: (x[0], x[1]))]


for iid, spec in SPECS.items():
    v, obl = INST[iid], []
    if spec.get("obligations"):
        g = om.parse([(MB / f).resolve() for f in spec["obligations"]])
        # an IRI map (old_iri -> new_iri) of the release, when the instance names one: a bound IRI the release renamed is
        # read under its new IRI; a merged class (owl:deprecated + isReplacedBy) is still followed in the explorer
        imap = {r["old_iri"]: r["new_iri"] for f_ in spec.get("obligation_iri_map", []) for r in rows((MB / f_).resolve())
                if r.get("new_iri") and r["new_iri"] != r["old_iri"]}
        OBL_MAPPED[iid] = 0
        OBL_BYCONCEPT[iid] = 0
        for s_, f in nodes(g, OF["type"]):
            # release 0.4: rv:boundConcept = the current class the release binds the row to (merges already followed); it
            # wins when stated. Else rv:boundEntity, renamed through the IRI map.
            if OF.get("concept") and f.get(OF["concept"]) is not None:
                cls = str(f[OF["concept"]]); OBL_BYCONCEPT[iid] += 1
            else:
                cls = str(f.get(OF["entity"], ""))
                if cls in imap:
                    cls = imap[cls]; OBL_MAPPED[iid] += 1
            o = dict(cls=cls, v=str(f.get(OF["verb"], "")), st=om.local(f.get(OF["stage"], "")) if f.get(OF["stage"]) else "",
                     q=str(f.get(OF["quote"], "")), loc=str(f.get(OF["locator"], "")), rec=str(f.get(OF["record"], "")),
                     src=om.local(f.get(OF["source"], "")) if f.get(OF["source"]) else "")
            # where the verb was read when it is not in the quote (verb sentence, its locator, from which part); conditions
            for k, fk in (("vq", "verb_quote"), ("vloc", "verb_locator"), ("vfrom", "verb_from"), ("sk", "section_key")):
                if OF.get(fk) and f.get(OF[fk]) is not None:
                    o[k] = str(f[OF[fk]])
            if OF.get("condition"):
                cd = obl_conditions(g, s_)
                if cd:
                    o["cond"] = cd
            obl.append(o)
        obl.sort(key=lambda d: (d["rec"], d["cls"]))
        cnt = lambda q: int(next(iter(g.query(q)))[0])
        OBL_COUNTS[iid] = cnt('SELECT (COUNT(DISTINCT ?s) AS ?n) WHERE { ?s a ?t FILTER(STRENDS(STR(?t), "%s")) }' % OF["type"])
        # second derivation of the new row fields: condition and verb-quote triples on obligation nodes
        per = lambda ln: cnt('SELECT (COUNT(*) AS ?n) WHERE { ?s a ?t ; ?p ?o FILTER(STRENDS(STR(?t), "%s") && REGEX(STR(?p), "[#/]%s$")) }' % (OF["type"], ln)) if ln else 0
        OBL_COUNTS[iid + ":cond"], OBL_COUNTS[iid + ":vq"] = per(OF.get("condition")), per(OF.get("verb_quote"))
        OBL_COUNTS[iid + ":sk"], OBL_COUNTS[iid + ":concept"] = per(OF.get("section_key")), per(OF.get("concept"))
    v["obligations"] = obl
    cl = {c["iri"] for c in v["classes"]}
    lost = collections.Counter(o["cls"] for o in obl if o["cls"] not in cl)
    if lost:
        warn("obligation-entity-not-a-class", instance=iid, rows=sum(lost.values()), iris=sorted(lost)[:50])

# label of a scope marker value, when the ontology states one: a node whose skos:notation is the value, with a label
for v in INST.values():
    g_ = v["graphs"][0]
    v["scopeLabels"] = {}
    for val in sorted({x for c in v["classes"] for x in c["annotations"].get("scope", [])}):
        for n in g_.subjects(SKOS.notation, rdflib.Literal(val)):
            lab = g_.value(n, SKOS.prefLabel) or g_.value(n, RDFS.label)
            if lab is not None:
                v["scopeLabels"][val] = str(lab); break

# warnings: overrides / area-file rows pointing at IRIs no instance has; unplaced classes; closeMatch targets nowhere
ALLC = {iid: {c["iri"] for c in v["classes"]} for iid, v in INST.items()}
every = set().union(*ALLC.values())
for k, r in T_OVR.items():
    if k not in every:
        warn("override-iri-missing", iri=k, area=r["areaName"])
missing_af = sorted(k for k in T_FILE if k not in every)
if missing_af:
    warn("area-file-iri-missing", count=len(missing_af), iris=missing_af[:50])
for iid, v in INST.items():
    un = [c["iri"] for c in v["classes"] if c["areaSource"] == "unplaced" and not c["annotations"].get("scope")]
    if un:
        warn("unplaced-classes", instance=iid, count=len(un), iris=un[:50])
    for c in v["classes"]:
        for t in c["closeMatch"]:
            if t not in every:
                warn("closeMatch-target-missing", instance=iid, **{"from": c["iri"]}, to=t)

# ------------------------------------------------------------------ cross-links between the instances
# For each class: the classes of the other instance linked by skos:closeMatch (stated on either side); without one, the
# classes of the other instance with the same name (shown name without qualifier, case-insensitive). A merged class
# (owl:deprecated + isReplacedBy) is followed to its replacement and is never a link target itself.


def first(c, k):
    x = c["annotations"].get(k) or []
    return x[0] if x else ""


def live(v):
    by = {c["iri"]: c for c in v["classes"]}

    def f(iri):
        seen = set()
        c = by.get(iri)
        while c and first(c, "deprecated") == "true" and c["iri"] not in seen:
            seen.add(c["iri"]); c = by.get(first(c, "replacedBy"))
        return c if c and first(c, "deprecated") != "true" else None
    return f


def name_key(c):
    return om.label_stem(first(c, "prefLabel") or c["label"])


def cross_links(a, b):
    """iri of a class of instance a -> [dict(iri, key, label, how)] in instance b."""
    va, vb = INST[a], INST[b]
    la, lb = live(va), live(vb)
    stated = collections.defaultdict(set)
    for c in va["classes"]:
        for t in c["closeMatch"]:
            x = lb(t)
            if x:
                stated[c["iri"]].add(x["iri"])
    for c in vb["classes"]:
        for t in c["closeMatch"]:
            x = la(t)
            if x and lb(c["iri"]):
                stated[x["iri"]].add(lb(c["iri"])["iri"])
    by_name = collections.defaultdict(list)
    for c in vb["classes"]:
        if first(c, "deprecated") != "true":
            by_name[name_key(c)].append(c)
    byb = {c["iri"]: c for c in vb["classes"]}
    out = {}
    for c in va["classes"]:
        if stated.get(c["iri"]):
            hits, how = [byb[i] for i in sorted(stated[c["iri"]])], "closeMatch"
        else:
            hits, how = by_name.get(name_key(c), []), "name"
        if hits:
            out[c["iri"]] = [dict(iri=x["iri"], key=om.local(x["iri"]), label=first(x, "prefLabel") or x["label"], how=how)
                             for x in sorted(hits, key=lambda x: x["iri"])]
    return out


XLINK = {a: {b: cross_links(a, b) for b in IDS if b != a} for a in IDS}

# concept groups: label stem (the release ships no validated duplicate list)
pairs = []
for v in INST.values():
    v["conceptGroups"] = om.concept_groups(v, pairs)

for iid, v in INST.items():
    st_iris = {x["iri"] for x in v["states"] if x["iri"]}
    cls_iris = {c["iri"] for c in v["classes"]}
    for x in v["transitions"]:
        for end in ("from", "to"):
            if x[end] and x[end] not in st_iris:
                warn("transition-state-not-in-ontology", instance=iid, end=end, iri=x[end], origin=x["origin"])
        if x.get("owner") and x["owner"] not in cls_iris:
            warn("transition-owner-not-in-ontology", instance=iid, iri=x["owner"], origin=x["origin"])

# ------------------------------------------------------------------ sources (registry, shared by both instances)
SRC_CFG = CFG.get("sources", {})
# sources.csv: one row per source with its quote policy; a withdrawn source (policy drop) is not listed
REG = [r for r in rows(MB / SRC_CFG["registry"]) if r.get("policy") != "drop"] if SRC_CFG.get("registry") else []
sources = [dict(id=r["id"], title=r["title"], issuer=r["issuer"], version=r["version"], date=r["date"], force=r["force"],
                j=r["jurisdiction"], url=r["url"], fam=r.get("family", ""), licence=r["licence"], policy=r["policy"],
                attribution=r["attribution"]) for r in REG]


# ------------------------------------------------------------------ checks: bundle vs the source files of THIS build
AUDIT_JS = ("const EM=require(process.argv[1]);let s='';process.stdin.setEncoding('utf8');"
            "process.stdin.on('data',x=>s+=x).on('end',()=>process.stdout.write(JSON.stringify(EM.audit(JSON.parse(s)))))")
KNOWN_AREA_SOURCES = {"catalogue", "annotation", "taxonomy", "closeMatch", "unplaced"}   # ids stated by the config or the ontology


def run_audit(d):
    """Ask the explorer's own model code (site/app/model.js, EM.audit) what it cannot place in one instance's data `d`."""
    r = subprocess.run(["node", "-e", AUDIT_JS, str(APP / "model.js")], input=json.dumps(d), capture_output=True, text=True)
    if r.returncode:
        print("BUILD FAILED: model audit did not run:", r.stderr[-800:]); sys.exit(1)
    return json.loads(r.stdout)


def domain_bad(iid, d, au):
    """Values in the data the code has no place for: stage values outside the stage set, area ids neither in the catalogue
    nor stated by the ontology, class areas the model had to append, scope values other than the marker, source forces
    without a source type, strengths without a label."""
    out = [(f"[{iid}] stage value not in the stage set", x, "") for x in au["stages"]]
    out += [(f"[{iid}] class area not in the area list", x, "") for x in au["areas"]]
    out += [(f"[{iid}] scope value the model does not know", x, "") for x in au["scopes"]]
    out += [(f"[{iid}] source force without a source type (model.js KIND_BY_FORCE)", x, "") for x in au["forces"]]
    out += [(f"[{iid}] strength without a label (model.js STRENGTHS)", x, "") for x in au["strengths"]]
    out += [(f"[{iid}] area id not in the catalogue and not stated by the ontology", a["id"], a.get("source"))
            for a in d["ontology"]["areas"] if a.get("source") not in KNOWN_AREA_SOURCES]
    return out


def run_checks(B, audits=None):
    """B = {instance id: data}. Returns (checks [(name, bundle, source)], bad rows)."""
    chk, bad = [], []
    for iid, d in B.items():
        v, cnt = d["ontology"], SRC_COUNTS[iid]
        chk += [
            (f"[{iid}] classes (bundle vs SPARQL)", len(v["classes"]), cnt["classes"]),
            (f"[{iid}] object properties", len({p["iri"] for p in v["properties"] if "ObjectProperty" in p["rdfTypes"]}), cnt["objectProperties"]),
            (f"[{iid}] datatype properties", len({p["iri"] for p in v["properties"] if "DatatypeProperty" in p["rdfTypes"]}), cnt["datatypeProperties"]),
            (f"[{iid}] subClassOf links", sum(len(c["superclasses"]) for c in v["classes"]), cnt["subClassLinks"]),
            (f"[{iid}] classes with an area", sum(1 for c in v["classes"] if c.get("areaId")), len(v["classes"])),
            (f"[{iid}] area sizes sum", sum(a["n"] for a in v["areas"]), len(v["classes"])),
            (f"[{iid}] classes in a listed area", sum(1 for c in v["classes"] if c["areaId"] in {a["id"] for a in v["areas"]}), len(v["classes"])),
            (f"[{iid}] obligations (bundle vs obligation nodes in the files)", len(v["obligations"]), OBL_COUNTS.get(iid, 0)),
            (f"[{iid}] obligation conditions (bundle vs condition triples)", sum(len(o.get("cond", [])) for o in v["obligations"]), OBL_COUNTS.get(iid + ":cond", 0)),
            (f"[{iid}] obligation verb quotes (bundle vs verb-quote triples)", sum(1 for o in v["obligations"] if "vq" in o), OBL_COUNTS.get(iid + ":vq", 0)),
            (f"[{iid}] obligation section keys (bundle vs section-key triples)", sum(1 for o in v["obligations"] if "sk" in o), OBL_COUNTS.get(iid + ":sk", 0)),
            (f"[{iid}] obligations bound by concept (build vs bound-concept triples)", OBL_BYCONCEPT.get(iid, 0), OBL_COUNTS.get(iid + ":concept", 0)),
            (f"[{iid}] states marked terminal (bundle vs terminal-mark SPARQL)", sum(1 for s in v["states"] if s.get("terminal")), cnt["terminal"]),
            (f"[{iid}] values marked not a state (bundle vs not-a-state SPARQL)", len(v.get("notStates", [])), cnt["notAState"]),
            (f"[{iid}] restriction targets with their own property row (bundle vs SPARQL, classes of the bundle)",
             len({(c, p, t) for c, p, t in cnt["restrictionTargets"] if c in {x["iri"] for x in v["classes"]}} & {(x["domain"], x["iri"], x["range"]) for x in v["properties"]}),
             sum(1 for c, p, t in cnt["restrictionTargets"] if c in {x["iri"] for x in v["classes"]})),
            # (rows with evidence on a (source, property, target) an axiom states, rows with evidence) vs (rows with evidence,
            # rows whose (class, property, target) an axiom states): evidence sits on its own target's row and on each such row
            (f"[{iid}] property rows with axiom evidence on their own target (bundle vs restriction-axiom SPARQL)",
             (sum(1 for x in v["properties"] if x.get("evidence") and [x["domain"], x["iri"], x["range"]] in AX_KEYS[iid]),
              sum(1 for x in v["properties"] if x.get("evidence"))),
             (sum(1 for x in v["properties"] if x.get("evidence")),
              sum(1 for x in v["properties"] if [x["domain"], x["iri"], x["range"]] in AX_KEYS[iid]))),
            (f"[{iid}] relation evidence with a provenance (bundle vs provenance-axiom SPARQL)",
             sum(1 for p in v["properties"] for e in p.get("evidence", []) if e.get("provenance")) + sum(1 for a in v.get("axioms", []) if a.get("provenance")), cnt["provenanceAxioms"]),
        ]
        if v.get("axiomStats"):
            st_ = v["axiomStats"]
            chk += [(f"[{iid}] axioms (bundle accounted vs SPARQL)", st_.get("attached", 0) + st_.get("statement", 0) + st_.get("stateMark", 0) + st_.get("unresolved", 0), cnt["axioms"]),
                    (f"[{iid}] state-mark quotes on their state (bundle vs accounted)", sum(len(x.get("evidence", [])) for x in v["states"] + v.get("notStates", [])), st_.get("stateMark", 0)),
                    (f"[{iid}] axioms total (bundle vs SPARQL)", st_["total"], cnt["axioms"]),
                    (f"[{iid}] axiom evidence rows on property rows (+ duplicates) vs attached (+ union member rows)",
                     sum(len(p.get("evidence", [])) for p in v["properties"]) + st_.get("duplicate", 0), st_.get("attached", 0) + st_.get("unionRows", 0)),
                    (f"[{iid}] axioms that do not resolve", st_.get("unresolved", 0), 0)]
        cl = {c["iri"] for c in v["classes"]}
        own = [t for t in v["transitions"] if t.get("owner") and t["origin"] == "ontology"]
        if own:
            so = {s_["iri"]: s_["owner"] for s_ in v["states"] if s_["iri"]}
            chk += [(f"[{iid}] transitions (bundle vs hasTransition SPARQL)", len(own), cnt["hasTransition"]),
                    (f"[{iid}] creation transitions (bundle vs initial-flag SPARQL)", sum(1 for t in own if t.get("initial")), cnt["initialTransition"]),
                    (f"[{iid}] transitions whose from/to state is not on the owner class", sum(1 for t in own for e in (t["from"], t["to"]) if e and so.get(e) != t["owner"]), 0),
                    (f"[{iid}] transition owners that are not classes", sum(1 for t in own if t["owner"] not in cl), 0)]
        if any(c["annotations"].get("scope") for c in v["classes"]) or cnt["scopeMarked"]:
            chk.append((f"[{iid}] classes with a scope marker (bundle vs SPARQL)", sum(1 for c in v["classes"] if c["annotations"].get("scope")), cnt["scopeMarked"]))
        # existence checks
        bad += [(f"[{iid}] state owner not a class", s["owner"], "") for s in v["states"] if s["owner"] not in cl]
        bad += [(f"[{iid}] class area not listed", c["iri"], c.get("areaId")) for c in v["classes"] if c.get("areaId") not in {a["id"] for a in v["areas"]}]
        stage_ids = {s["id"] for s in v["stages"]}
        bad += [(f"[{iid}] sequence evidence names a stage not in the stage set", q["rec"], q["a"] + ">" + q["b"])
                for q in v["sequence"] if stage_ids and not {q["a"], q["b"]} <= stage_ids]
        # cross-links: every target is a live class of the other instance, every source a class of this one
        for oid, xl in d["xlink"]["links"].items():
            ov = B[oid]["ontology"] if oid in B else INST[oid]
            oc = {c["iri"]: c for c in ov["classes"]}
            bad += [(f"[{iid}] cross-link source not a class", k, oid) for k in xl if k not in cl]
            bad += [(f"[{iid}] cross-link target not a live class of {oid}", t["iri"], k) for k, ts in xl.items() for t in ts
                    if t["iri"] not in oc or first(oc[t["iri"]], "deprecated") == "true"]
            bad += [(f"[{iid}] cross-link target key not the IRI's local name", t["key"], t["iri"]) for ts in xl.values() for t in ts if t["key"] != om.local(t["iri"])]
        bad += domain_bad(iid, d, (audits or AUDITS)[iid])
    # stated closeMatch links agree in both directions (two derivations of one fact)
    for a in B:
        for b in B:
            if a < b:
                ab = {(k, t["iri"]) for k, ts in B[a]["xlink"]["links"].get(b, {}).items() for t in ts if t["how"] == "closeMatch"}
                ba = {(t["iri"], k) for k, ts in B[b]["xlink"]["links"].get(a, {}).items() for t in ts if t["how"] == "closeMatch"}
                chk.append((f"[{a}<->{b}] closeMatch links (from {a} vs from {b})", len(ab), len(ba)))
                bad += [(f"[{a}<->{b}] closeMatch link stated one way only", x, "") for x in sorted(ab ^ ba)]
    bad += [c for c in chk if c[1] != c[2]]
    return chk, bad


SRC_COUNTS = {iid: om.source_counts(v, {**RULES, **SPECS[iid].get("rules", {})}) for iid, v in INST.items()}
AX_KEYS = {iid: [list(k) for k in cnt["axiomTargets"]] for iid, cnt in SRC_COUNTS.items()}


def strip(v):
    return {k: x for k, x in v.items() if k not in ("graphs",)}


def bundle(iid):
    spec = SPECS[iid]
    return dict(
        build=dict(instance=iid, name=spec["name"], release=spec["release"], title=title(spec), config=os.path.relpath(CFG_PATH, ROOT),
                   rules={**RULES, **spec.get("rules", {})}, prefixes=P.ns, areaPlacement=PLACEMENT[iid]),
        ontology=strip(INST[iid]),
        xlink=dict(others={o: dict(name=SPECS[o]["name"], title=title(SPECS[o]), href=f"../{o}/index.html") for o in IDS if o != iid},
                   links=XLINK[iid]),
        sources=sources, warnings=[w for w in WARN if w.get("instance") in (None, iid)],
    )


BUNDLES = {iid: bundle(iid) for iid in IDS}
AUDITS = {iid: run_audit(d) for iid, d in BUNDLES.items()}


def any_inst(cond):
    """First instance whose data satisfies cond (selftest mutations stay generic, not tied to an instance id)."""
    return next(i for i in IDS if cond(BUNDLES[i]["ontology"]))


def fake_area(B):
    i = any_inst(lambda v: any(c["areaId"] == "A1" for c in v["classes"])); v = B[i]["ontology"]
    c = next(x for x in v["classes"] if x["areaId"] == "A1" and not x["annotations"].get("scope"))
    c["areaId"] = "A99"; next(a for a in v["areas"] if a["id"] == "A1")["n"] -= 1
    v["areas"].append(dict(id="A99", name="fake", definition="", source="area file", n=1, order=len(v["areas"])))
    return i


def mut(cond, fn):
    """Mutation on the first instance whose ontology satisfies cond; returns that instance id."""
    def f(B):
        i = any_inst(cond); fn(B[i]["ontology"], B[i]); return i
    return f


has_stages = lambda v: any(c["annotations"].get("stages") for c in v["classes"])
has_scope = lambda v: any(c["annotations"].get("scope") for c in v["classes"])
AUDIT_BREAKS = {   # each must turn its own check red, run through the model code (node)
    "inject a fake stage": (mut(has_stages, lambda v, d: next(c for c in v["classes"] if c["annotations"].get("stages"))["annotations"].__setitem__("stages", ["fake-stage"])),
                            "stage value not in the stage set"),
    "inject a fake area id": (fake_area, "area id not in the catalogue and not stated by the ontology"),
    "inject an unlisted class area": (mut(lambda v: any(c["areaId"] == "A1" for c in v["classes"]),
                                          lambda v, d: next(c for c in v["classes"] if c["areaId"] == "A1").__setitem__("areaId", "A98")),
                                      "class area not in the area list"),
    "inject a fake force": (mut(lambda v: True, lambda v, d: d["sources"][0].__setitem__("force", "fake-force")), "source force without a source type"),
    "inject a fake scope value": (mut(has_scope, lambda v, d: next(c for c in v["classes"] if c["annotations"].get("scope"))["annotations"].__setitem__("scope", ["fake-scope"])),
                                  "scope value the model does not know"),
}
if ARGS.selftest:
    for name, (brk, want) in AUDIT_BREAKS.items():
        BB = copy.deepcopy(BUNDLES); i = brk(BB)
        au = dict(AUDITS, **{i: run_audit(BB[i])})
        _, bad = run_checks(BB, au)
        hit = any(want in b[0] for b in bad)
        print(f"selftest {name:32} -> {'red (ok)' if hit else 'GREEN (check is dead)'}")
        assert hit, name
    with_ax = lambda v: any(p.get("evidence") for p in v["properties"])
    with_tr = lambda v: any(t.get("owner") and t["origin"] == "ontology" for t in v["transitions"])
    breaks = {
        "drop a class": mut(lambda v: True, lambda v, d: v["classes"].pop()),
        "drop a property": mut(lambda v: v["properties"], lambda v, d: v["properties"].pop()),
        "drop a subClassOf link": mut(lambda v: any(c["superclasses"] for c in v["classes"]), lambda v, d: next(c for c in v["classes"] if c["superclasses"])["superclasses"].pop()),
        "unassign an area": mut(lambda v: True, lambda v, d: v["classes"][0].__setitem__("areaId", None)),
        "miscount an area": mut(lambda v: True, lambda v, d: v["areas"][0].__setitem__("n", v["areas"][0]["n"] + 1)),
        "orphan a state": mut(lambda v: v["states"], lambda v, d: v["states"][0].__setitem__("owner", "urn:x")),
        "drop an obligation": mut(lambda v: v["obligations"], lambda v, d: v["obligations"].pop()),
        "drop an obligation condition": mut(lambda v: any(o.get("cond") for o in v["obligations"]), lambda v, d: next(o for o in v["obligations"] if o.get("cond"))["cond"].pop()),
        "drop an obligation verb quote": mut(lambda v: any("vq" in o for o in v["obligations"]), lambda v, d: next(o for o in v["obligations"] if "vq" in o).pop("vq")),
        # one target of a (property, domain) with several, stated by a restriction and without evidence: only the target check sees it
        "collapse a multi-target row": mut(lambda v: True, lambda v, d: v["properties"].remove(next(p for p in v["properties"] if not p.get("evidence")
            and [p["domain"], p["iri"], p["range"]] in [list(x) for x in SRC_COUNTS[d["build"]["instance"]]["restrictionTargets"]]
            and any(q is not p and q["iri"] == p["iri"] and q["domain"] == p["domain"] for q in v["properties"])))),
        # evidence moved to another target of the same class and property (matching on source and property only)
        "move evidence to another target": mut(with_ax, lambda v, d: (lambda p, q: q.__setitem__("evidence", p.pop("evidence")))(*next(
            (p, q) for p in v["properties"] if p.get("evidence") for q in v["properties"]
            if q is not p and q["iri"] == p["iri"] and q["domain"] == p["domain"] and not q.get("evidence")
            and [q["domain"], q["iri"], q["range"]] not in AX_KEYS[d["build"]["instance"]]))),
        "lose an axiom evidence row": mut(with_ax, lambda v, d: next(p for p in v["properties"] if p.get("evidence")).pop("evidence")),
        "unresolve an axiom": mut(lambda v: v.get("axiomStats"), lambda v, d: v["axiomStats"].__setitem__("unresolved", 1)),
        "move a transition off its owner": mut(with_tr, lambda v, d: next(t for t in v["transitions"] if t.get("owner") and t["origin"] == "ontology").__setitem__("owner", "urn:x")),
        "drop a scope marker": mut(has_scope, lambda v, d: next(c for c in v["classes"] if c["annotations"].get("scope"))["annotations"].pop("scope")),
        "sequence row on an unknown stage": mut(lambda v: v["sequence"], lambda v, d: v["sequence"][0].__setitem__("a", "fake-stage")),
    }
    if len(IDS) > 1:                       # cross-link checks need a second instance
        breaks.update({
        "cross-link to a missing class": mut(lambda v: True, lambda v, d: next(ts for xl in d["xlink"]["links"].values() for ts in xl.values())[0].__setitem__("iri", "urn:x")),
        "cross-link with a wrong key": mut(lambda v: True, lambda v, d: next(ts for xl in d["xlink"]["links"].values() for ts in xl.values())[0].__setitem__("key", "Nope")),
        "drop a closeMatch link one way": mut(lambda v: True, lambda v, d: [xl.pop(next(k for k, ts in xl.items() if ts[0]["how"] == "closeMatch")) for xl in d["xlink"]["links"].values()]),
        })
    breaks.update({
        "drop a creation transition": mut(lambda v: any(t.get("initial") for t in v["transitions"]), lambda v, d: v["transitions"].remove(next(t for t in v["transitions"] if t.get("initial")))),
        "unmark a terminal state": mut(lambda v: any(s.get("terminal") for s in v["states"]), lambda v, d: next(s for s in v["states"] if s.get("terminal")).pop("terminal")),
        "draw a not-a-state value as a state": mut(lambda v: v.get("notStates"), lambda v, d: v["states"].append(v["notStates"].pop())),
        "drop a relation provenance": mut(lambda v: any(e.get("provenance") for p in v["properties"] for e in p.get("evidence", [])),
                                          lambda v, d: next(e for p in v["properties"] for e in p.get("evidence", []) if e.get("provenance")).pop("provenance")),
        "drop an obligation section key": mut(lambda v: any("sk" in o for o in v["obligations"]), lambda v, d: next(o for o in v["obligations"] if "sk" in o).pop("sk")),
    })
    for name, brk in breaks.items():
        BB = copy.deepcopy(BUNDLES); brk(BB)
        _, bad = run_checks(BB)
        print(f"selftest {name:32} -> {'red (ok)' if bad else 'GREEN (check is dead)'}")
        assert bad, name
    print("selftest: every check family went red on its broken copy")

chk, bad = run_checks(BUNDLES)
for name, got, want in chk:
    print(f"{name:70} {got!s:>6}  source {want!s:>6}  {'ok' if got == want else 'MISMATCH'}")
for iid, v in INST.items():
    if v["extraAnnotations"]:
        print(f"[{iid}] extra annotation keys (shown as other properties): " + ", ".join(f"{k} {n}" for k, n in v["extraAnnotations"].items()))
    if v["annotationCollisions"]:
        warn("annotation-key-collision", instance=iid, keys=v["annotationCollisions"], effect="extra annotation with the name of a whitelisted key is not carried")
    print(f"[{iid}] stages: " + (" ".join(s["id"] for s in v["stages"]) if v["stages"] else "none stated (explorer fallback list)") +
          (f" · scope labels {v['scopeLabels']}" if v["scopeLabels"] else ""))
XL_COUNTS = {a: {b: collections.Counter(ts[0]["how"] for ts in xl.values()) for b, xl in XLINK[a].items()} for a in IDS}
for a, m in XL_COUNTS.items():
    for b, n in m.items():
        print(f"[{a}] classes linked to {b}: {sum(n.values())} (closeMatch {n['closeMatch']}, same name {n['name']})")
stated = sorted({x for a in AUDITS.values() for x in a["stated"]})
print(f"verbs read as plain statements: {len(stated)} ({', '.join(stated[:12])}{' …' if len(stated) > 12 else ''})")
if bad:
    print("BUILD FAILED:", bad[:20]); sys.exit(1)

# forbidden wording in our own UI text (entry pages, app.js) and in the area override files
FORBID = re.compile(r"certified|compliant|\bannex\b|\bSOW\b|contract", re.I)
for p in [APP / "app.js", MB / AR.get("overrides", "area-overrides.csv")] + [OUT / i / "index.html" for i in IDS]:
    if p.exists():
        hits = [m.group(0) for m in FORBID.finditer(p.read_text(encoding="utf-8"))]
        if hits:
            print("BUILD FAILED: forbidden wording in", p, hits); sys.exit(1)

stamps, sizes = {}, {}
for iid, d in BUNDLES.items():
    payload = json.dumps(d, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    stamps[iid] = hashlib.sha256(payload.encode()).hexdigest()[:16]
    js = "window.D=" + payload + ";\nwindow.D.build.stamp=" + json.dumps(stamps[iid]) + ";\n"
    (OUT / iid).mkdir(exist_ok=True)
    (OUT / iid / "data.js").write_text(js, encoding="utf-8")
    sizes[iid] = len(js.encode())
(REP / "stamp.json").write_text(json.dumps(dict(stamps=stamps, built=datetime.datetime.now().isoformat(timespec="seconds"),
                                                files={f["path"]: f["sha256"] for v in INST.values() for f in v["files"]}), indent=1), encoding="utf-8")
(REP / "build-report.json").write_text(json.dumps(dict(stamps=stamps, warnings=WARN, axiomStats={i: v["axiomStats"] for i, v in INST.items() if v.get("axiomStats")},
                                                       crossLinks={a: {b: dict(n) for b, n in m.items()} for a, m in XL_COUNTS.items()},
                                                       obligations={i: dict(rows=len(INST[i]["obligations"]), notAClass=sum(1 for o in INST[i]["obligations"] if o["cls"] not in ALLC[i]),
                                                                           iriMapped=OBL_MAPPED.get(i, 0), byConcept=OBL_BYCONCEPT.get(i, 0)) for i in IDS},
                                                       checks=[dict(name=n, bundle=g, source=w) for n, g, w in chk]),
                                                  indent=1, ensure_ascii=False), encoding="utf-8")
print(" · ".join(f"{iid}/data.js {sizes[iid] / 1e6:.2f} MB stamp {stamps[iid]}: {len(v['classes'])} classes / {len({p['iri'] for p in v['properties']})} properties / "
                 f"{len(v['states'])} states / {len(v['transitions'])} transitions / {len(v['areas'])} areas / {len(v['obligations'])} obligations"
                 for iid, v in INST.items()) + f" · {len(WARN)} warnings (build-report.json)")
