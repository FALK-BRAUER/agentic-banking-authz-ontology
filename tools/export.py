"""Public export of the reference ontology: reads the release files, writes filtered copies to ontology/.

Deterministic and rerunnable. The release folder is passed on the command line (never stored in the repository):

    python3 -I tools/export.py --release <release folder> [--report <file outside the repo>]

Steps (each reported in the export report):
  1. classes evidenced only by a withdrawn source are dropped with everything bound to them (rule, not a list);
     subclasses are re-parented to the dropped class's superclasses; tools/exclude.csv drops further IRIs
  2. evidence of a `drop` source is removed (quote nodes, axioms, obligations, sequence rows, merge records, definitions)
  3. quote text of a `ref-only` source is removed (record id, section and link stay); BCBS is capped at 400 words
  4. any remaining literal equal to, containing or contained in removed quote text is removed
  5. local-path locators become "<source id> · <section> · <public URL>"
  6. IRIs whose local name carries a forbidden token are renamed after their label
  7. the namespace moves to https://w3id.org/agentic-banking-authz/
Policies come from tools/sources.csv (id, title, issuer, url, licence, policy, attribution, ...).
"""
import argparse, collections, csv, hashlib, json, re, sys, time
from pathlib import Path

import rdflib
from rdflib import BNode, Literal, URIRef
from rdflib.collection import Collection
from rdflib.namespace import OWL, RDF, RDFS, SKOS

sys.path.insert(0, str(Path(__file__).resolve().parent))
import forbidden  # noqa: E402

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
SH = rdflib.Namespace("http://www.w3.org/ns/shacl#")
NEW = "https://w3id.org/agentic-banking-authz/"
INPUTS = {"owl": "build/reference.owl.ttl", "shacl": "build/reference.shacl.ttl",
          "obligations": "obligations/obligations.ttl", "process": "process/process.ttl"}
OUTPUTS = {"owl": "reference.owl.ttl", "shacl": "reference.shacl.ttl", "obligations": "obligations.ttl", "process": "process.ttl"}
QUOTE_PREDS = {"quote", "verbQuote"}
TEXT_PREDS = {"definition", "comment", "description", "quote", "verbQuote", "scopeNote", "editorialNote", "note", "value",
              "mergeReason", "provenance", "scopeReason", "relevanceRule", "openIssue"}
LOCATOR_PREDS = {"locator", "recordId", "definitionRecord", "verbLocator", "sectionKey"}
BCBS_ID, BCBS_CAP = "BCBS-OPRES", 400
MIN_MATCH = 30                                   # characters: shorter literals are not compared with removed quotes

ap = argparse.ArgumentParser()
ap.add_argument("--release", required=True, help="release folder (holds build/, obligations/, process/)")
ap.add_argument("--out", default=str(ROOT / "ontology"))
ap.add_argument("--report", default=None, help="export report (JSON); keep it outside the repository")
A = ap.parse_args()
REL, OUT = Path(A.release).resolve(), Path(A.out).resolve()
REPORT = collections.OrderedDict()
T0 = time.time()


def step(msg):
    print(f"[{time.time() - T0:6.1f}s] {msg}", file=sys.stderr, flush=True)


def local(u):
    return re.split(r"[#/]", str(u).rstrip("/#"))[-1]


def ln(p):
    return local(p)


def h(x):
    return "sha256:" + hashlib.sha256(x.encode()).hexdigest()


# ------------------------------------------------------------------ sources and policies
SRC = {r["id"]: r for r in csv.DictReader(open(HERE / "sources.csv", encoding="utf-8"))}


def base_id(raw):
    """Source id of a record or source reference: exact, else without a round suffix (-C08, -C08R2), else without -SPEC/-ROW.
    Returns (id as listed in sources.csv, or None)."""
    raw = re.split(r"[#@]", str(raw).strip())[0].strip()
    raw = re.split(r"[#/]", raw)[-1] if raw.startswith("http") else raw
    for cand in (raw, re.sub(r"-C08R?\d*$", "", raw)):
        for c in (cand, re.sub(r"-(SPEC|ROW)$", "", cand)):
            if c in SRC:
                return c
            if h(c) in SRC:
                return h(c)
    return None


def policy(sid):
    return SRC[sid]["policy"] if sid in SRC else "ref-only"     # anything not listed: reference only


UNLISTED = collections.Counter()

# ------------------------------------------------------------------ load
G = {k: rdflib.Graph(bind_namespaces="none") for k in INPUTS}
for k, f in INPUTS.items():
    G[k].parse(REL / f)
OLD_NS = {}
for k, g in G.items():
    for p, n in g.namespaces():
        OLD_NS[str(p)] = str(n)
g, sh, ob, pr = G["owl"], G["shacl"], G["obligations"], G["process"]
REPORT["input_triples"] = {k: len(x) for k, x in G.items()}


def pred(graph, s, name):
    return [o for p, o in graph.predicate_objects(s) if ln(p) == name]


def first(graph, s, name):
    x = pred(graph, s, name)
    return x[0] if x else None


def src_of(graph, s):
    """Source id of an evidence node: dct:source, else recordId, else definitionSource."""
    for name in ("source", "recordId", "definitionSource"):
        v = first(graph, s, name)
        if v is not None:
            b = base_id(local(v) if isinstance(v, URIRef) else v)
            if b is None:
                UNLISTED[str(v)] += 1
            return b
    return None


def drop_node(graph, n):
    """Remove a node: every triple with it as subject or object."""
    graph.remove((n, None, None))
    graph.remove((None, None, n))


# ------------------------------------------------------------------ record ids per class (all graphs)
ALLG = list(G.values())
idrx = re.compile(r"^[A-Za-z0-9][A-Za-z0-9-]*[#@]")


def class_records():
    classes = {c for c in g.subjects(RDF.type, OWL.Class) if isinstance(c, URIRef)}
    recs = collections.defaultdict(list)
    for c in classes:
        for o in pred(g, c, "definitionRecord"):
            if idrx.match(str(o)):
                recs[c].append(str(o))
            else:
                recs[c] += [str(d) + "#" for d in pred(g, c, "definitionSource")]
        for name in ("hasSource", "mergedRecord", "hasTransition"):
            for n in pred(g, c, name):
                recs[c] += [str(r) for r in pred(g, n, "recordId")]
    for a in g.subjects(RDF.type, OWL.Axiom):
        s = g.value(a, OWL.annotatedSource)
        recs[s] += [str(r) for r in pred(g, a, "recordId")]
    for o in {s for s, p, _ in ob if ln(p) == "boundConcept"}:
        for c in pred(ob, o, "boundConcept"):
            recs[c] += [str(r) for r in pred(ob, o, "recordId")]
    return classes, recs


CLASSES, RECS = class_records()
DROP_SRC = {i for i, r in SRC.items() if r["policy"] == "drop"}
REPORT["evidence_before"] = {str(c): len(RECS.get(c, [])) for c in CLASSES if RECS.get(c)}

step("drop rule")
# ------------------------------------------------------------------ 1. drop classes evidenced only by a withdrawn source
D = {c for c in CLASSES if RECS.get(c) and all(base_id(r) in DROP_SRC for r in RECS[c])}
REPORT["drop_rule_classes"] = sorted(local(c) for c in D)
for r in csv.DictReader(open(HERE / "exclude.csv", encoding="utf-8")):
    if (r.get("iri") or "").strip():
        iri = r["iri"].strip()
        D.add(URIRef(iri.replace(NEW + "ref/", OLD_NS.get("ref", NEW + "ref/"))))
named_sup = lambda c: [o for o in g.objects(c, RDFS.subClassOf) if isinstance(o, URIRef)]


def owners(x):
    """Classes that refer to x: directly, through a restriction / union / list node, or through a property's domain."""
    out, seen, todo = set(), set(), [x]
    while todo:
        n = todo.pop()
        for s, p in g.subject_predicates(n):
            if s in seen:
                continue
            seen.add(s)
            if isinstance(s, URIRef) and s in CLASSES:
                if not (p == RDFS.subClassOf and n == x):          # a member of x is not an owner of x
                    out.add(s)
            elif isinstance(s, URIRef) and ((s, RDF.type, OWL.ObjectProperty) in g or (s, RDF.type, OWL.DatatypeProperty) in g):
                out |= {d for d in g.objects(s, RDFS.domain) if isinstance(d, URIRef)}
            elif isinstance(s, BNode) or p in (RDF.first, RDF.rest):
                todo.append(s)
    return out


# dependents: classes with no record of their own that only dropped classes refer to (value lists), and their members
changed = True
while changed:
    changed = False
    for c in sorted(CLASSES - D):
        if RECS.get(c):
            continue
        sup = named_sup(c)
        own = owners(c)
        if (sup and all(s in D for s in sup)) or (own and own <= D):
            D.add(c); changed = True
DEP = sorted(local(c) for c in D if local(c) not in REPORT["drop_rule_classes"])
REPORT["drop_dependent_classes"] = DEP
# individuals typed with a dropped class, transition nodes owned by one, properties whose every domain is dropped
for c in list(D):
    D |= {i for i in g.subjects(RDF.type, c) if isinstance(i, URIRef)}
    D |= {t for t in pred(g, c, "hasTransition")}
    D |= {v for v in pred(g, c, "permissible_values") if isinstance(v, URIRef) and not (set(g.subjects(None, v)) - {c} - D)}
props = {p for t in (OWL.ObjectProperty, OWL.DatatypeProperty) for p in g.subjects(RDF.type, t)}
R_OWNER = collections.defaultdict(set)              # property -> classes with a restriction on it
for c in CLASSES:
    for r in g.objects(c, RDFS.subClassOf):
        if isinstance(r, BNode) and g.value(r, OWL.onProperty) is not None:
            R_OWNER[g.value(r, OWL.onProperty)].add(c)
dprops = []
for p in sorted(props):
    doms = {d for d in g.objects(p, RDFS.domain) if isinstance(d, URIRef)} | R_OWNER.get(p, set())
    if doms and doms <= D:
        D.add(p); dprops.append(local(p))
REPORT["drop_properties"] = dprops
REPORT["drop_individuals_and_transitions"] = sorted(local(x) for x in D if x not in CLASSES and local(x) not in dprops)

# re-parent subclasses of a dropped class
def live_sup(c, seen=()):
    out = []
    for s in named_sup(c):
        if s in D and s not in seen:
            out += live_sup(s, seen + (s,))
        elif s not in D:
            out.append(s)
    return out


REPARENT = []
for c in sorted(CLASSES - D):
    for s in named_sup(c):
        if s in D:
            new = sorted(set(live_sup(s)))
            g.remove((c, RDFS.subClassOf, s))
            for n in new:
                g.add((c, RDFS.subClassOf, n))
            REPARENT.append(dict(cls=local(c), dropped_parent=local(s), new_parents=[local(n) for n in new]))
REPORT["reparented"] = REPARENT

LISTREF = {RDF.first}
BREAKS = {SH["class"], SH.path, SH.targetClass, OWL.someValuesFrom, OWL.allValuesFrom, OWL.onClass, OWL.onProperty,
          OWL.annotatedSource, OWL.annotatedTarget, RDF.first}


def rebuild_list(graph, head, bad):
    items = list(Collection(graph, head))
    keep = [i for i in items if i not in bad]
    if len(keep) == len(items):
        return True
    Collection(graph, head).clear()
    if not keep:
        return False
    c = Collection(graph, head)
    for i in keep:
        c.append(i)
    return True


def list_head(graph, node):
    """Head of the RDF list containing node (a list cell)."""
    while True:
        prev = list(graph.subjects(RDF.rest, node))
        if not prev:
            return node
        node = prev[0]


def gc(graph):
    """Remove blank / dangling structure left behind: axioms that lost their triple, restriction / shape nodes without
    their target, unreferenced blank nodes. Repeats until stable."""
    n = 0
    while True:
        dead = set()
        for a in set(graph.subjects(RDF.type, OWL.Axiom)):
            s_, p_, t_ = graph.value(a, OWL.annotatedSource), graph.value(a, OWL.annotatedProperty), graph.value(a, OWL.annotatedTarget)
            # the annotated target of an axiom over a restriction is a copy of the restriction node, so the annotated
            # triple itself is not in the graph: the axiom stays while its source, property and target still exist
            has = lambda x: any(True for _ in graph.triples((x, None, None)))
            if None in (s_, p_, t_) or not has(s_) or not has(t_) or (isinstance(t_, URIRef) and (s_, p_, t_) not in graph):
                dead.add(a)
        for b in {s for s in graph.subjects() if isinstance(s, BNode)}:
            if (b, RDF.type, OWL.Axiom) in graph:
                continue
            if (b, OWL.onProperty, None) in graph and not any((b, k, None) in graph for k in (OWL.someValuesFrom, OWL.allValuesFrom, OWL.onClass, OWL.onDataRange, OWL.minCardinality, OWL.maxCardinality, OWL.cardinality, OWL.hasValue)):
                dead.add(b)
            if (b, RDF.type, OWL.Restriction) in graph and (b, OWL.onProperty, None) not in graph:
                dead.add(b)
            if (b, SH.path, None) not in graph and (None, SH.property, b) in graph:
                dead.add(b)
            if (b, OWL.unionOf, RDF.nil) in graph:
                dead.add(b)
            if not any(True for _ in graph.subjects(None, b)) and (b, RDF.first, None) not in graph and (b, RDF.type, OWL.Axiom) not in graph:
                dead.add(b)
            if (b, RDF.first, None) in graph and not any(True for _ in graph.subjects(None, b)):
                dead.add(b)
        if not dead:
            return n
        for x in dead:
            graph.remove((x, None, None))
            for s, p in list(graph.subject_predicates(x)):
                graph.remove((s, p, x))
        n += len(dead)


def remove_iris(bad):
    """Remove IRIs in `bad` from every graph: their own triples, list membership, and nodes that need them."""
    stats = collections.Counter()
    for k, graph in G.items():
        for x in bad:
            stats[k + ":subject"] += len(list(graph.triples((x, None, None))))
            graph.remove((x, None, None))
        for x in bad:
            for s, p in list(graph.subject_predicates(x)):
                if p == RDF.first:
                    head = list_head(graph, s)
                    owners_ = list(graph.subject_predicates(head))
                    if not rebuild_list(graph, head, bad):
                        for o_s, o_p in owners_:
                            graph.remove((o_s, o_p, head))
                            if isinstance(o_s, BNode):
                                graph.remove((o_s, None, None)); stats[k + ":broken-node"] += 1
                    stats[k + ":list-member"] += 1
                    continue
                graph.remove((s, p, x)); stats[k + ":object"] += 1
                if (isinstance(s, BNode) and p in BREAKS) or (isinstance(s, URIRef) and ln(p) in ("boundConcept", "boundEntity")):
                    drop_node(graph, s); stats[k + ":broken-node"] += 1
        stats[k + ":gc"] += gc(graph)
    return dict(stats)


# the clean-up must remove nothing from an untouched graph (else it would delete content, not leftovers)
_cp = {}
for k_, g_ in G.items():
    c_ = rdflib.Graph(bind_namespaces="none")
    for t_ in g_:
        c_.add(t_)
    _cp[k_] = gc(c_)
REPORT["gc_on_unchanged_input"] = _cp
assert not any(_cp.values()), ("clean-up removes content from an unchanged graph", _cp)

# obligations bound to a dropped class (reported by source)
obl_bound = collections.Counter()
for o in {s for s, p, v in ob if ln(p) == "boundConcept" and v in D}:
    obl_bound[src_of(ob, o) or "?"] += 1
    for cnd in pred(ob, o, "condition"):
        drop_node(ob, cnd)
    drop_node(ob, o)
REPORT["drop_obligations_bound_to_dropped_classes"] = {("withdrawn source" if k in DROP_SRC else k): n for k, n in obl_bound.items()}
REPORT["drop_iri_removal"] = remove_iris(D)
# second round: a record left only by the removal above (e.g. an axiom over a restriction to a dropped class) does not keep
# a class; the rule runs again on what remains, until nothing more falls under it
while True:
    CL2, RECS2 = class_records()
    more = {c for c in CL2 if RECS2.get(c) and all(base_id(r) in DROP_SRC for r in RECS2[c])}
    if not more:
        break
    grow = True
    while grow:
        grow = False
        for c in CL2 - more - D:
            sup = named_sup(c)
            if not RECS2.get(c) and sup and all(x in more or x in D for x in sup):
                more.add(c); grow = True
    for c in list(more):
        more |= {i for i in g.subjects(RDF.type, c) if isinstance(i, URIRef)} | set(pred(g, c, "hasTransition"))
    for o in {s_ for s_, p_, v in ob if ln(p_) == "boundConcept" and v in more}:
        obl_bound["second round"] += 1
        for cnd in pred(ob, o, "condition"):
            drop_node(ob, cnd)
        drop_node(ob, o)
    REPORT.setdefault("drop_rule_second_round", []).extend(sorted(local(c) for c in more))
    remove_iris(more)
    D |= more
REPORT["dropped_total_iris"] = len(D)

STAGE_IN = {(st, len(pred(pr, st, "evidence"))) for st in pr.subjects(RDF.type, None)
            if first(pr, st, "recordCount") is not None and int(first(pr, st, "recordCount")) == len(pred(pr, st, "evidence"))}
step("evidence by policy")
# ------------------------------------------------------------------ 2.+3. evidence by source policy
Q = collections.defaultdict(collections.Counter)     # source -> kept / removed / dropped quote counts
REMOVED_TEXT = []                                    # quote literals removed (for the catch-all)
KEPT = collections.defaultdict(list)                 # source -> kept quote texts (record id, text)


def note_removed(txt):
    REMOVED_TEXT.append(str(txt))


def handle_quote_node(graph, n, kind, keep_node_on_drop=False):
    """One evidence node with a quote. Returns the action."""
    sid = src_of(graph, n)
    pol = policy(sid)
    quotes = [(p, o) for p, o in graph.predicate_objects(n) if ln(p) in QUOTE_PREDS and isinstance(o, Literal)]
    conds = pred(graph, n, "condition")
    if pol == "drop":
        for _, o in quotes:
            note_removed(o)
        for c in conds:
            for v in pred(graph, c, "value"):
                note_removed(v)
            drop_node(graph, c)
        Q["withdrawn source"]["dropped"] += len(quotes)
        if keep_node_on_drop:                        # transition: keep the transition, drop its evidence
            for p, o in list(graph.predicate_objects(n)):
                if ln(p) in QUOTE_PREDS | {"locator", "recordId"}:
                    graph.remove((n, p, o))
        else:
            drop_node(graph, n)
        return "drop"
    if pol == "ref-only":
        for p, o in quotes:
            note_removed(o); graph.remove((n, p, o))
        for c in conds:
            for v in pred(graph, c, "value"):
                note_removed(v)
            drop_node(graph, c)
        Q[sid or "unlisted"]["removed"] += len(quotes)
        return "ref-only"
    for p, o in quotes:
        KEPT[sid].append((n, p, o, graph))
    for c in conds:                                  # condition items complete the quote: quoted text of the same source
        for p, o in graph.predicate_objects(c):
            if ln(p) == "value" and isinstance(o, Literal):
                KEPT[sid].append((c, p, o, graph))
    Q[sid]["kept"] += len(quotes)
    return "quote"


ACTIONS = collections.Counter()
# OWL: source nodes (hasSource), axioms, transition nodes, merge records
for n in sorted({s for s, p, o in g if ln(p) in QUOTE_PREDS}, key=str):
    is_tr = first(g, n, "toState") is not None
    kind = "transition" if is_tr else "axiom" if (n, RDF.type, OWL.Axiom) in g else "source node"
    ACTIONS[kind + ":" + handle_quote_node(g, n, "owl", keep_node_on_drop=is_tr)] += 1
for n in sorted({s for s, p, o in g if ln(p) == "mergeReason"}, key=str):
    if policy(src_of(g, n)) == "drop":
        drop_node(g, n); ACTIONS["merge record:drop"] += 1
# obligations, sequence evidence, stage evidence
for graph, name in ((ob, "obligation"), (pr, "process")):
    for n in sorted({s for s, p, o in graph if ln(p) == "quote"}, key=str):
        ACTIONS[name + ":" + handle_quote_node(graph, n, name)] += 1

# class (and property / value) definitions quoted from a source: definitionSource marks them; a definition with a
# locator and a single listed source is read from that source
DEF_ACT = collections.Counter()
for s in sorted({s for s, p, o in g if ln(p) in ("definitionSource", "locator") and isinstance(s, URIRef)}, key=str):
    srcs = [base_id(x) for x in pred(g, s, "definitionSource")]
    if not srcs:
        ls = [x.strip() for v in pred(g, s, "sources") for x in str(v).split(",")]
        srcs = [base_id(ls[0])] if len(ls) == 1 else []
    if not srcs:
        continue
    pol = policy(srcs[0])
    defs = [(p, o) for p, o in g.predicate_objects(s) if p in (SKOS.definition, RDFS.comment)]
    if not defs and pol != "drop":
        continue
    if pol == "quote":
        for p, o in defs:
            KEPT[srcs[0]].append((s, p, o, g))
        DEF_ACT[srcs[0] + ":kept"] += 1
        continue
    for p, o in defs:
        note_removed(o); g.remove((s, p, o))
    if pol == "drop":
        for p in ("definitionSource", "definitionRecord"):
            for o in pred(g, s, p):
                g.remove((s, URIRef(OLD_NS["ref"] + p), o))
    DEF_ACT[("withdrawn source" if pol == "drop" else srcs[0]) + ":" + ("dropped" if pol == "drop" else "removed")] += 1
REPORT["definitions"] = dict(sorted(DEF_ACT.items()))

# ref:sources lists: withdrawn ids leave the list
for s, p, o in list(g):
    if ln(p) == "sources" and isinstance(o, Literal):
        ids = [x.strip() for x in str(o).split(",") if x.strip()]
        keep = [x for x in ids if base_id(x) not in DROP_SRC]
        if keep != ids:
            g.remove((s, p, o))
            if keep:
                g.add((s, p, Literal(", ".join(keep))))
            ACTIONS["sources list:withdrawn id removed"] += 1

# Caps on the amount quoted from one document (distinct texts, quotes and definitions together, in record order; the rest
# becomes reference only): BCBS at most 400 words (BIS terms); IETF documents at most 19% of the document's words (the
# IETF legends are required above 1/5; tools/ietf-words.csv holds the document lengths)
CAPS = {BCBS_ID: BCBS_CAP}
for r in csv.DictReader(open(HERE / "ietf-words.csv", encoding="utf-8")):
    CAPS[r["id"]] = int(int(r["words"]) * 0.19)
nat = lambda x: [int(t) if t.isdigit() else t for t in re.split(r"(\d+)", x)]
CAPPED = {}
for sid, cap in sorted(CAPS.items()):
    items = sorted(KEPT.get(sid, []), key=lambda t: (nat(str(first(t[3], t[0], "recordId") or first(t[3], t[0], "definitionRecord") or "")), str(t[2])))
    used, keep = 0, set()
    for n, p, o, graph in items:
        t = str(o)
        if t in keep:
            continue
        w = len(t.split())
        if used + w <= cap:
            used += w; keep.add(t)
    cut = 0
    for n, p, o, graph in items:
        if str(o) not in keep and (n, p, o) in graph:
            graph.remove((n, p, o)); note_removed(o); Q[sid]["capped"] += 1; cut += 1
            if ln(p) == "value":                     # a condition item without its text: the item goes
                drop_node(graph, n)
    total = len(" ".join(sorted({str(o) for _, _, o, _ in items})).split())
    CAPPED[sid] = dict(cap=cap, words_before=total, words_kept=used, literals_removed=cut)
REPORT["caps"] = CAPPED
REPORT["bcbs_words_kept"] = CAPPED[BCBS_ID]["words_kept"]

step("catch-all")
# ------------------------------------------------------------------ 4. catch-all: literals that repeat removed quote text
norm = lambda t: re.sub(r"\s+", " ", str(t)).strip().lower()
REM = {norm(t) for t in REMOVED_TEXT if len(norm(t)) >= MIN_MATCH}
KEPT_TXT = {norm(o) for v in KEPT.values() for _, _, o, _ in v}
REM -= KEPT_TXT                                       # same words quoted from a quote-policy source stay
W = MIN_MATCH
win = collections.defaultdict(set)                    # window of a removed text -> removed texts
for t in REM:
    for i in range(0, len(t) - W + 1, 1):
        win[t[i:i + W]].add(t)
pre = collections.defaultdict(set)
for t in REM:
    pre[t[:W]].add(t)
CATCH = collections.Counter()
for k, graph in G.items():
    for s, p, o in list(graph):
        if not isinstance(o, Literal) or ln(p) not in TEXT_PREDS:
            continue
        t = norm(o)
        if len(t) < W or t in KEPT_TXT:
            continue
        hit = t in REM
        if not hit:                                   # literal inside a removed quote
            hit = any(t in r for r in win.get(t[:W], ()))
        if not hit:                                   # a removed quote inside the literal
            hit = any(r in t for i in range(len(t) - W + 1) for r in pre.get(t[i:i + W], ()))
        if hit:
            graph.remove((s, p, o)); CATCH[k + ":" + ln(p)] += 1
REPORT["catch_all_removed"] = dict(sorted(CATCH.items()))

step("locators")
# ------------------------------------------------------------------ 5. locators that point at local files
PATH = re.compile(r"(?:@?(?:[\w.-]+/)+[\w.-]+\.(?:md|txt|csv|json|pdf|html?|ttl|proto)|\b[\w.-]+\.(?:md|txt|csv|json))(?::\d+(?:-\d+)?|#line \d+)?")
INTERNAL = re.compile(r"\s*\((?:[A-Z]+-T\d+;\s*)?LS\d+ candidate C\d+\)")


def public_ref(sid, section):
    url = SRC.get(sid, {}).get("url", "") if sid else ""
    return " · ".join(x for x in ((sid if sid and not sid.startswith("sha256:") else ""), section, url) if x)


LOC = collections.Counter()
for k, graph in G.items():
    for s, p, o in list(graph):
        if not isinstance(o, Literal):
            continue
        t, name = str(o), ln(p)
        new = t
        if name in QUOTE_PREDS | {"value", "definition", "comment", "description"}:
            continue                                   # quoted text is never edited (verbatim, no derivatives)
        if name == "recordId" and "@" in t:
            new = t.split("@", 1)[0]
        elif INTERNAL.search(t):
            new = INTERNAL.sub("", t)
        elif PATH.search(re.sub(r"https?://\S+", "", t)):
            sid = src_of(graph, s)
            if sid is None:                            # file name stem as source id
                m = PATH.search(t)
                sid = base_id(Path(m.group(0).split(":")[0].split("#")[0]).stem.upper())
            if name in LOCATOR_PREDS:
                sec = PATH.sub("", t).strip(" :#·-")
                sec = "" if re.fullmatch(r"(line )?\d+(-\d+)?", sec) else sec
                new = public_ref(sid, sec)
            else:
                new = PATH.sub(lambda m: public_ref(sid, ""), t)
        if new != t:
            graph.remove((s, p, o))
            if new:
                graph.add((s, p, Literal(new, lang=o.language, datatype=o.datatype)))
            LOC[k + ":" + name] += 1
REPORT["locators_rewritten"] = dict(sorted(LOC.items()))

# working notes of the release process (not ontology content)
for s, p, o in list(pr):
    if ln(p) == "openIssue":
        pr.remove((s, p, o)); ACTIONS["process:working note removed"] += 1

# stage counts follow the evidence that remains (checked against the input formula below)
STAGE_FIX = []
for st in pr.subjects(RDF.type, None):
    ev = pred(pr, st, "evidence")
    if first(pr, st, "recordCount") is None:
        continue
    rc, nsrc = len(ev), len({src_of(pr, e) for e in ev})
    old = (int(first(pr, st, "recordCount")), int(first(pr, st, "sourceCount")))
    if (st, rc) not in STAGE_IN:                   # the input counts are not a count of the evidence listed: left as stated
        STAGE_FIX.append(dict(stage=local(st), stated=old, listed_after_export=(rc, nsrc), action="kept as stated (counts the whole corpus, not the listed rows)"))
        continue
    if old != (rc, nsrc):
        for name, v in (("recordCount", rc), ("sourceCount", nsrc)):
            pp = next(p for p, _ in pr.predicate_objects(st) if ln(p) == name)
            dt = first(pr, st, name).datatype
            pr.set((st, pp, Literal(v, datatype=dt)))
        STAGE_FIX.append(dict(stage=local(st), old=old, new=(rc, nsrc)))
REPORT["stage_counts_updated"] = STAGE_FIX

step("rename")
# ------------------------------------------------------------------ 6. rename IRIs with a forbidden token in the local name
WT = forbidden.word_tokens()


def camel(label):
    words_ = re.findall(r"[A-Za-z0-9]+", re.sub(r"\([^)]*\)|\[[^\]]*\]", "", label))
    return "".join(w[:1].upper() + w[1:] for w in words_)


all_iris = {x for graph in G.values() for t in graph for x in t if isinstance(x, URIRef)}
RENAME = {}
for x in sorted(all_iris, key=str):
    if not str(x).startswith(OLD_NS["ref"]):
        continue
    loc = str(x)[len(OLD_NS["ref"]):]
    if any(re.search(re.escape(t), loc, re.I) for t in WT):
        head, _, frag = loc.partition("#")
        lab = g.value(URIRef(OLD_NS["ref"] + head), RDFS.label) or head
        nh = camel(str(lab)) or "Concept"
        if any(re.search(re.escape(t), nh, re.I) for t in WT):
            nh = re.sub("|".join(re.escape(t) for t in WT), "", head, flags=re.I) or "Concept"
        if (x, RDF.type, OWL.ObjectProperty) in g or (x, RDF.type, OWL.DatatypeProperty) in g:
            nh = nh[:1].lower() + nh[1:]
        while URIRef(OLD_NS["ref"] + nh) in all_iris and nh != head:
            nh += "2"
        RENAME[x] = URIRef(OLD_NS["ref"] + nh + ("#" + frag if frag else ""))
REPORT["renamed"] = {local(a) if "#" not in str(a) else str(a)[len(OLD_NS["ref"]):]: str(b)[len(OLD_NS["ref"]):] for a, b in RENAME.items()}

step("text fixes")
# ------------------------------------------------------------------ 6b. text that names a withdrawn class or carries a forbidden token
DROPPED_LOCAL = {str(x)[len(OLD_NS["ref"]):] for x in D if str(x).startswith(OLD_NS["ref"])}
TOK = forbidden.tokens()
WL = [(t, re.compile(rx), pre_) for t, rx, pre_, _ in forbidden.WHITELIST]


def residual(text):
    """Forbidden tokens in text that no whitelist entry for data files covers."""
    out = []
    for t, rx in TOK:
        for m in rx.finditer(text):
            if not any(t == wt and any(w.start() <= m.start() and m.end() <= w.end() for w in wrx.finditer(text)) for wt, wrx, _ in WL):
                out.append(t)
    return out


HEADER = {  # the ontology headers: the release's internal working name and build note give way to a public title
    "label": "agentic_banking_authz_reference",
    "definition": "Reference ontology for the authorisation of software agents in banking, generated from public standards and regulations.",
    "versionInfo": "0.4", "version": "0.4",
}
TXT = collections.Counter()
RESIDUAL = []
for k, graph in G.items():
    onts = set(graph.subjects(RDF.type, OWL.Ontology))
    for s, p, o in list(graph):
        if not isinstance(o, Literal):
            continue
        t = str(o)
        new = t
        if s in onts and ln(p) in HEADER:
            new = HEADER[ln(p)]
        # a list of IRIs in prose that names a withdrawn class: the name leaves the list
        new = re.sub(r",?\s*ref:(\w+)", lambda m: "" if m.group(1) in DROPPED_LOCAL else m.group(0), new)
        new = re.sub(r"\(\s*,\s*", "(", new)
        # a qualifier in brackets that names a withdrawn family
        new = re.sub(r"\s*\[[^\]]*\]", lambda m: "" if any(rx.search(m.group(0)) for _, rx in TOK) else m.group(0), new)
        if new != t:
            graph.remove((s, p, o)); graph.add((s, p, Literal(new, lang=o.language, datatype=o.datatype)))
            TXT[k + ":" + ln(p)] += 1
            t = new
        r = residual(t)
        if r and ln(p) not in QUOTE_PREDS | {"value"}:
            RESIDUAL.append(dict(graph=k, subject=str(s)[len(OLD_NS.get("ref", "")):], predicate=ln(p), tokens=r, text=t[:200]))
REPORT["text_fixes"] = dict(sorted(TXT.items()))
REPORT["residual_token_hits_outside_quotes"] = RESIDUAL

step("namespaces")
# ------------------------------------------------------------------ 7. namespaces
NSMAP = []
for p, n in sorted(OLD_NS.items(), key=lambda t: -len(t[1])):
    if "example.org" not in n:
        continue
    rest = n.split("example.org/", 1)[1]
    parts = rest.split("/", 1)
    sub = parts[1] if len(parts) > 1 else ""
    sub = sub.rstrip("#/")
    new = NEW + ("ref/" if not sub else {"vocab": "vocab/", "obl": "obligation/"}.get(sub, sub + "/"))
    NSMAP.append((n, new, p))
    if sub == "":                                    # obligation IRIs sit under the ref namespace without a prefix
        NSMAP.append((n + "obl/", NEW + "obligation/", "obl"))
REPORT["namespace_map"] = [dict(prefix=p, old=o, new=n) for o, n, p in NSMAP]   # in the report only, not in the repo
# the bare ref namespace last (longest first)
NSMAP.sort(key=lambda t: -len(t[0]))


def rw(x):
    if isinstance(x, URIRef):
        x = RENAME.get(x, x)
        s = str(x)
        for o, n, _ in NSMAP:
            if s.startswith(o):
                return URIRef(n + s[len(o):].lstrip("#/") if o.endswith("#") and n.endswith("/") else n + s[len(o):])
        return x
    if isinstance(x, Literal) and "example.org" in str(x):
        s = str(x)
        for o, n, _ in NSMAP:
            s = s.replace(o, n)
        return Literal(s, lang=x.language, datatype=x.datatype)
    return x


def stable_bnodes(graph):
    """Relabel blank nodes by content (outgoing triples, recursively) plus the named subjects that refer to them, so the
    Turtle output is byte-stable between runs. Two blank nodes with the same content and the same referrers are the same
    statement twice and merge (counted in the report)."""
    memo, busy = {}, set()

    def key(b):
        if b in memo:
            return memo[b]
        if b in busy:
            return "cycle"
        busy.add(b)
        out = sorted((str(p), key(o) if isinstance(o, BNode) else o.n3()) for p, o in graph.predicate_objects(b))
        ref = sorted((s_.n3(), str(p)) for s_, p in graph.subject_predicates(b) if isinstance(s_, URIRef))
        busy.discard(b)
        memo[b] = "b" + hashlib.sha256(json.dumps([out, ref]).encode()).hexdigest()[:20]
        return memo[b]
    bn = {x for t in graph for x in t if isinstance(x, BNode)}
    lab = {b: BNode(key(b)) for b in sorted(bn, key=str)}
    ng_ = rdflib.Graph(bind_namespaces="none")
    for t in graph:
        ng_.add(tuple(lab.get(x, x) for x in t))
    REPORT.setdefault("blank_nodes_merged", {})[k] = len(bn) - len(set(lab.values()))
    return ng_


PREFIX = {"ref": NEW + "ref/", "rv": NEW + "vocab/", "ps": NEW + "process/", "src": NEW + "source/", "obl": NEW + "obligation/"}
OUT.mkdir(parents=True, exist_ok=True)
COUNTS = {}
for k, graph in G.items():
    ng = rdflib.Graph(bind_namespaces="none")
    for t in graph:
        ng.add(tuple(rw(x) for x in t))
    cg = stable_bnodes(ng)
    fg = rdflib.Graph(bind_namespaces="none")
    for p, n in graph.namespaces():
        if "example.org" not in str(n):
            fg.bind(p, n)
    for p, n in PREFIX.items():
        fg.bind(p, n)
    for p, n in (("rdf", RDF), ("rdfs", RDFS), ("owl", OWL), ("skos", SKOS), ("sh", SH), ("xsd", rdflib.XSD), ("dcterms", rdflib.DCTERMS)):
        if not any(str(n_) == str(n) for _, n_ in fg.namespaces()):
            fg.bind(p, n)
    for t in cg:
        fg.add(t)
    txt = fg.serialize(format="turtle")
    # rdflib orders subjects; blank node ids are canonical (c14n), so the output is byte-stable
    (OUT / OUTPUTS[k]).write_text(txt, encoding="utf-8")
    COUNTS[k] = len(fg)
REPORT["output_triples"] = COUNTS

step("iri map")
# withdrawn IRIs, as hashes of their public IRI: tools/release_check.py fails if any of them is still used
(HERE / "withdrawn-iris.sha256").write_text("".join(sorted(hashlib.sha256(str(rw(x)).encode()).hexdigest() + "\n" for x in D if isinstance(x, URIRef))), encoding="utf-8")

# IRI map of the release (old 0.2 IRI -> 0.3 IRI): rows naming a dropped IRI are left out, namespaces rewritten
im_rows, im_drop = [], 0
dropped_str = {str(x) for x in D}
for r in csv.DictReader(open(REL / "build" / "iri-map.csv", encoding="utf-8")):
    if r["old_iri"] in dropped_str or r["new_iri"] in dropped_str:
        im_drop += 1; continue
    r["old_iri"], r["new_iri"] = (str(rw(URIRef(v))) if v else "" for v in (r["old_iri"], r["new_iri"]))
    if any(rx.search(" ".join(r.values())) for _, rx in forbidden.tokens()):
        im_drop += 1; continue
    im_rows.append(r)
with open(OUT / "iri-map.csv", "w", newline="", encoding="utf-8") as f:
    w = csv.DictWriter(f, fieldnames=list(im_rows[0]), lineterminator="\n"); w.writeheader(); w.writerows(im_rows)
REPORT["iri_map"] = dict(rows=len(im_rows), left_out=im_drop)

step("evidence after")
# ------------------------------------------------------------------ evidence after: concepts that lost all evidence
g = G["owl"]; ob = G["obligations"]
CLASSES_AFTER, RECS_AFTER = class_records()
lost = sorted(local(c) for c in CLASSES_AFTER if REPORT["evidence_before"].get(str(c)) and not RECS_AFTER.get(c))
REPORT["concepts_losing_all_evidence"] = lost
REPORT["quotes"] = {k: dict(v) for k, v in sorted(Q.items())}
REPORT["actions"] = dict(sorted(ACTIONS.items()))
REPORT["unlisted_source_refs"] = dict(UNLISTED)
REPORT["quote_totals"] = dict(kept=sum(v["kept"] for v in Q.values()) - sum(v.get("capped", 0) for v in Q.values()),
                              removed_ref_only=sum(v["removed"] for v in Q.values()) + sum(v.get("capped", 0) for v in Q.values()),
                              dropped_withdrawn=Q["withdrawn source"]["dropped"])

if A.report:
    Path(A.report).write_text(json.dumps(REPORT, indent=1, ensure_ascii=False, default=str), encoding="utf-8")
print(json.dumps({k: REPORT[k] for k in ("output_triples", "quote_totals", "bcbs_words_kept", "iri_map")}, default=str))
print(f"dropped classes (rule): {len(REPORT['drop_rule_classes'])}, dependents: {len(DEP)}, properties: {len(dprops)}, "
      f"re-parented: {len(REPARENT)}, renamed: {len(RENAME)}, concepts losing all evidence: {len(lost)}")
