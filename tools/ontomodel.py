"""Generic reading of one ontology (one explorer instance) and its area assignment.

Nothing in this module names a class, a property, a count or an area of any particular model. Everything comes from
the files listed in the instance config (instances.json) and its rules block. Stable key everywhere: the full IRI;
labels are never used as keys.

See DATA-CONTRACT.md for the structures returned here.
"""
from __future__ import annotations

import collections
import hashlib
import os
import re
from pathlib import Path

import rdflib
from rdflib import URIRef, Literal
from rdflib.collection import Collection
from rdflib.namespace import RDF, RDFS, OWL, SKOS, XSD

SH = rdflib.Namespace("http://www.w3.org/ns/shacl#")
LINKML = rdflib.Namespace("https://w3id.org/linkml/")
CORE_PREFIXES = {"rdf": str(RDF), "rdfs": str(RDFS), "owl": str(OWL), "xsd": str(XSD), "skos": str(SKOS), "sh": str(SH)}
UNPLACED = "Unplaced"


def local(u) -> str:
    return re.split(r"[#/]", str(u).rstrip("/#"))[-1]


def slug(t: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", t.lower()).strip("-")


def sha256(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


class Prefixes:
    """Prefix table built from the @prefix lines of the parsed files (first declaration of a prefix wins)."""

    def __init__(self):
        self.ns = dict(CORE_PREFIXES)

    def add(self, g: rdflib.Graph):
        for p, n in g.namespaces():
            p, n = str(p), str(n)
            if p and p not in self.ns and n not in self.ns.values():
                self.ns[p] = n

    def curie(self, u) -> str:
        u = str(u)
        best = max(((p, n) for p, n in self.ns.items() if u.startswith(n)), key=lambda t: len(t[1]), default=None)
        return best[0] + ":" + u[len(best[1]):] if best else u


def parse(files) -> rdflib.Graph:
    g = rdflib.Graph(bind_namespaces="none")
    for f in files:
        g.parse(f)
    return g


def _txt(g, s, p, join=" "):
    return join.join(sorted(str(o) for o in g.objects(s, p) if isinstance(o, Literal)))


def _rx(pattern):
    return re.compile(pattern) if pattern else None


# ---------------------------------------------------------------------------------------------------------- extract
def extract(spec: dict, base: Path, rules: dict, P: Prefixes, clean=lambda t: t) -> dict:
    """Read one ontology. `spec` is one entry of instances.json["instances"] (plus its id); paths resolve against `base`."""
    rules = {**rules, **spec.get("rules", {})}       # an instance may override rules
    files = {role: [(base / f).resolve() for f in spec.get(role, [])] for role in ("ontology", "shapes", "examples")}
    for fl in files.values():
        for f in fl:
            if not f.exists():
                raise FileNotFoundError(f"instance {spec['id']}: {f}")
    g, sh, ex = parse(files["ontology"]), parse(files["shapes"]), parse(files["examples"])
    for x in (g, sh, ex):
        P.add(x)
    named = lambda x: isinstance(x, URIRef)
    ext = tuple(rules.get("external_namespaces", []))
    ann = rules.get("annotation_fields", {})          # output key -> local name of the annotation property

    # Predicates read elsewhere on a class (area annotation, transition owner):
    # not carried again as extra annotations.
    read_elsewhere = {local(spec["area_annotation"])} if spec.get("area_annotation") else set()
    read_elsewhere |= {x for x in (rules.get("transition_owner_predicate"),) if x}
    marks_rule = {k: v for k, v in (rules.get("state_marks") or {}).items() if k != "about" and v}   # kind -> local name (0.4)
    read_elsewhere |= set(marks_rule.values())
    own_ns = set()                                   # namespaces of this ontology's own classes (set once the classes are known)
    extra_keys = collections.Counter()               # extra annotation key -> classes carrying it
    collisions = set()
    value_nodes = set()                              # IRI values of extra annotations (described in annotationNodes)

    def annotations(s, extra=False):
        """Whitelisted keys (rules.annotation_fields) under their output names. With `extra` (class rows): every other
        predicate in the ontology's own namespace(s) with a literal or IRI value, under its local name."""
        out = {}
        for key, ln in ann.items():
            vals = sorted({clean(str(o)) if isinstance(o, Literal) else str(o) for p, o in g.predicate_objects(s) if local(p) == ln})
            if vals:
                out[key] = vals
        if extra:
            known = set(ann.values())
            by = collections.defaultdict(set)
            for p, o in g.predicate_objects(s):
                ln = local(p)
                if isinstance(o, rdflib.BNode) or ln in known or ln in read_elsewhere:
                    continue
                if str(p)[:len(str(p)) - len(ln)] not in own_ns:
                    continue
                by[ln].add(clean(str(o)) if isinstance(o, Literal) else str(o))
                if isinstance(o, URIRef):
                    value_nodes.add(o)
            for ln, vals in by.items():
                if ln in out:                        # an extra local name equal to a whitelisted output key: kept out, reported
                    collisions.add(ln)
                    continue
                out[ln] = sorted(vals)
                extra_keys[ln] += 1
        return out

    # ---- classes and value lists
    value_of = collections.defaultdict(set)          # value IRI -> value-list IRIs
    enums = set()                                    # enumerations: members given by linkml:permissible_values or owl:oneOf
    for lst, v in g.subject_objects(LINKML.permissible_values):
        if named(v) and named(lst):
            value_of[v].add(lst); enums.add(lst)
    for lst, node in g.subject_objects(OWL.oneOf):
        if named(lst):
            enums.add(lst)
            for v in Collection(g, node):
                if named(v):
                    value_of[v].add(lst)
    cand = {c for t in (OWL.Class, RDFS.Class) for c in g.subjects(RDF.type, t) if named(c)}
    cand |= {c for c in g.subjects(RDFS.subClassOf, None) if named(c)}
    classes = sorted((c for c in cand if c not in value_of and c not in enums and not str(c).startswith(ext)), key=str)
    CL = set(classes)
    own_ns.update(str(c)[:len(str(c)) - len(local(c))] for c in classes)
    # named individuals typed with a model class (ontology files only; example files are instance data)
    for i, t in g.subject_objects(RDF.type):
        if named(i) and t in CL and i not in CL:
            value_of[i].add(t)
    values = []
    by_list = collections.defaultdict(list)
    for v in sorted(value_of, key=str):
        for lst in sorted(value_of[v], key=str):
            if lst in CL or lst in enums:
                by_list[lst].append(v)
                values.append(dict(iri=str(v), curie=P.curie(v), label=str(g.value(v, RDFS.label) or local(v)),
                                   comment=clean(_txt(g, v, RDFS.comment) or _txt(g, v, SKOS.definition)), list=str(lst)))
    value_lists = [dict(iri=str(l), curie=P.curie(l), label=str(g.value(l, RDFS.label) or local(l)),
                        comment=clean(_txt(g, l, SKOS.definition) or _txt(g, l, RDFS.comment)),
                        kind="enumeration" if l in enums else "class with named individuals",
                        values=[str(v) for v in by_list[l]]) for l in sorted(by_list, key=str)]

    # ---- taxonomy (SKOS top concepts; a class is attached by rdfs:seeAlso from a concept)
    tops = {t for t in g.subjects(SKOS.topConceptOf, None)} | {t for t in g.objects(None, SKOS.hasTopConcept)}

    def top_key(t):
        n = g.value(t, SKOS.notation)
        d = re.sub(r"\D", "", local(t))
        return (int(n) if n is not None and str(n).isdigit() else int(d) if d else 10 ** 6, str(g.value(t, SKOS.prefLabel) or local(t)))

    tax_areas, tax_of = [], {}
    for t in sorted(tops, key=top_key):
        name = str(g.value(t, SKOS.prefLabel) or local(t))
        tax_areas.append(dict(name=name, definition=_txt(g, t, SKOS.definition), concept=str(t)))
        seen = set()

        def walk(c, path):
            if c in seen:
                return
            seen.add(c)
            for sa in g.objects(c, RDFS.seeAlso):
                if sa in CL and str(sa) not in tax_of:
                    tax_of[str(sa)] = dict(domain=name, path=path)
            kids = set(g.subjects(SKOS.broader, c)) | set(g.objects(c, SKOS.narrower))
            for k in sorted(kids, key=str):
                walk(k, path + [str(g.value(k, SKOS.prefLabel) or local(k))])
        walk(t, [])

    # ---- properties: one row per (property, domain, target). A target is every class or datatype the ontology states for the
    # property on that domain: each owl:someValuesFrom / allValuesFrom / onClass / onDataRange restriction target (a union
    # target counts each member), and a named rdfs:range. Only when neither states one: each sh:class / sh:datatype of the
    # domain's property shapes. Targets are never collapsed to one per property and domain.
    def members(x):                                  # a union node (owl:unionOf) stands for each of its named members
        u = g.value(x, OWL.unionOf) if isinstance(x, rdflib.BNode) else None
        return [m for m in Collection(g, u) if named(m)] if u is not None else ([x] if named(x) else [])
    restr = collections.defaultdict(list)            # class -> [(prop, target or None, min, max)]
    for c in CL:
        for r in g.objects(c, RDFS.subClassOf):
            if (r, RDF.type, OWL.Restriction) in g or g.value(r, OWL.onProperty) is not None:
                p = g.value(r, OWL.onProperty)
                rng = next((x for x in (g.value(r, k) for k in (OWL.allValuesFrom, OWL.someValuesFrom, OWL.onClass, OWL.onDataRange)) if x is not None), None)
                ex_ = g.value(r, OWL.cardinality) or g.value(r, OWL.qualifiedCardinality)
                mn = g.value(r, OWL.minCardinality) or g.value(r, OWL.minQualifiedCardinality) or ex_
                mx = g.value(r, OWL.maxCardinality) or g.value(r, OWL.maxQualifiedCardinality) or ex_
                for t in (members(rng) if rng is not None else []) or [None]:
                    restr[c].append((p, t, mn, mx))
    shape_card = collections.defaultdict(list)       # (target class, path) -> [(min, max, sh:class or sh:datatype)], one per property shape
    for ns in set(sh.subjects(SH.property, None)):
        targets = set(sh.objects(ns, SH.targetClass)) or ({ns} if ns in CL else set())
        for tc in targets:
            for ps in sh.objects(ns, SH.property):
                path = sh.value(ps, SH.path)
                if not named(path):
                    continue
                mn, mx = sh.value(ps, SH.minCount), sh.value(ps, SH.maxCount)
                rng = sh.value(ps, SH["class"]) or sh.value(ps, SH.datatype)
                shape_card[(tc, path)].append((int(mn) if mn is not None else None, int(mx) if mx is not None else None, rng))
    ptypes = {OWL.ObjectProperty: "ObjectProperty", OWL.DatatypeProperty: "DatatypeProperty", RDF.Property: "Property",
              OWL.FunctionalProperty: "FunctionalProperty", OWL.TransitiveProperty: "TransitiveProperty",
              OWL.SymmetricProperty: "SymmetricProperty", OWL.InverseFunctionalProperty: "InverseFunctionalProperty"}
    pset = {p for t in ptypes for p in g.subjects(RDF.type, t) if named(p)} | {p for p in g.subjects(RDFS.domain, None) if named(p)}
    pset |= {p for rows in restr.values() for p, *_ in rows if named(p)}
    pset = {p for p in pset if (p, RDF.type, OWL.AnnotationProperty) not in g and not str(p).startswith(ext)}
    lists = set(by_list)
    st_prop, st_list, win = _rx(rules.get("state_property_pattern")), _rx(rules.get("state_list_pattern")), _rx(rules.get("window_property_pattern"))

    def domains_of(p):
        out = []
        for d in g.objects(p, RDFS.domain):
            u = g.value(d, OWL.unionOf)
            out += [x for x in Collection(g, u)] if u is not None else [d]
        out += [c for c, rows in restr.items() for q, *_ in rows if q == p]
        out += [tc for (tc, q) in shape_card if q == p]
        return sorted({d for d in out if named(d)}, key=str)

    props = []
    for p in sorted(pset, key=str):
        types = sorted(ptypes[t] for t in ptypes if (p, RDF.type, t) in g)
        doms = domains_of(p) or [None]
        base = g.value(p, RDFS.range)
        for d in doms:
            stated = [t for q, t, *_ in restr.get(d, []) if q == p and t is not None] + ([base] if named(base) else [])
            shapes = shape_card.get((d, p), [])
            # a union rdfs:range is no statement about this domain (the union collects the ranges of all domains): no target then
            tl = sorted(set(stated or [r for *_, r in shapes if named(r)]), key=str) or [None]
            for rng in tl:
                # cardinality: the property shape stating this target (else one without a class), else a restriction counting
                # this target (qualified) or the property as such (unqualified)
                cnt = next((x for x in shapes if x[2] == rng), None) or next((x for x in shapes if x[2] is None), None)
                if cnt and (cnt[0] is not None or cnt[1] is not None):
                    mn, mx, csrc = cnt[0], cnt[1], "shacl"
                else:
                    rc = next(((a, b) for q, t, a, b in restr.get(d, []) if q == p and t in (rng, None) and (a is not None or b is not None)), None)
                    mn, mx, csrc = (int(rc[0]) if rc and rc[0] is not None else None, int(rc[1]) if rc and rc[1] is not None else None, "owl" if rc else None)
                if "ObjectProperty" in types or (rng in CL):
                    kind = "relation"
                elif "DatatypeProperty" in types or (rng is not None and (str(rng).startswith(str(XSD)) or rng == RDFS.Literal)):
                    kind = "field"
                else:
                    kind = "other"
                is_state = bool((st_prop and st_prop.search(local(p))) or (rng in lists and st_list and st_list.search(local(rng))))
                props.append(dict(iri=str(p), curie=P.curie(p), label=str(g.value(p, RDFS.label) or local(p)),
                                  comment=clean(_txt(g, p, RDFS.comment) or (_txt(g, p, SKOS.definition) if rules.get("property_definition_comment") else "")),
                                  scopeNote=clean(_txt(g, p, SKOS.scopeNote)),
                                  editorialNote=clean(_txt(g, p, SKOS.editorialNote)), kind=kind, rdfTypes=types,
                                  domain=str(d) if d is not None else None, range=str(rng) if rng is not None else None,
                                  min=mn, max=mx, cardinalitySource=csrc, inShapes=cnt is not None, isState=is_state,
                                  isWindow=bool(win and win.search(local(p))), annotations=annotations(p)))
                if rules.get("relation_labels"):
                    # a label that only repeats the property's local name is the machine identifier, not a stated label (release 0.3)
                    lab = g.value(p, RDFS.label)
                    props[-1].update(labelStated=lab is not None and str(lab) != local(p),
                                     inverseOf=sorted(str(o) for o in g.objects(p, OWL.inverseOf) if named(o)))

    # ---- relation evidence: owl:Axiom nodes (annotatedSource / annotatedProperty / annotatedTarget) carrying a quote and a record id.
    # An axiom over `subClassOf <restriction on P to T>` belongs to the property row (P, annotated source, T): the annotated target
    # is a copy of the restriction node, so its owl:onProperty and its target (someValuesFrom / allValuesFrom / onClass /
    # onDataRange; each member of a union) name the row. Never matched by source and property alone. Every other axiom
    # (hierarchy or match statement between two classes) has no property row: it stays in `axioms`.
    axioms, ax_stat, mark_axioms = [], None, []
    axr = rules.get("axiom_evidence")
    if axr:
        row_of = {(pr["iri"], pr["domain"], pr["range"]): pr for pr in props}
        ax_stat = collections.Counter()
        seen_ev = set()
        mark_kind = {ln: k for k, ln in marks_rule.items()}
        for a in g.subjects(RDF.type, OWL.Axiom):
            s_, p_, t_ = g.value(a, OWL.annotatedSource), g.value(a, OWL.annotatedProperty), g.value(a, OWL.annotatedTarget)
            lit = {local(q): str(o) for q, o in g.predicate_objects(a) if isinstance(o, Literal)}
            quote, rec = lit.get(axr["quote"], ""), lit.get(axr["record"], "")
            # ref:provenance (0.4): how a statement without a quote came about, as the ontology words it
            prov = clean(lit.get(axr.get("provenance") or "", ""))
            ax_stat["total"] += 1
            if named(p_) and local(p_) in mark_kind:      # quote of a state mark (terminal / not a state): resolved with the states below
                mark_axioms.append((str(s_), mark_kind[local(p_)], str(t_), quote, rec))
                continue
            if isinstance(t_, rdflib.BNode) and g.value(t_, OWL.onProperty) is not None:
                prop = g.value(t_, OWL.onProperty)
                rng = next((x for x in (g.value(t_, k) for k in (OWL.allValuesFrom, OWL.someValuesFrom, OWL.onClass, OWL.onDataRange)) if x is not None), None)
                tgts = members(rng) if rng is not None else []
                rows_ = [row_of.get((str(prop), str(s_), str(t))) for t in tgts]
                if not tgts or None in rows_:
                    ax_stat["unresolved"] += 1
                    axioms.append(dict(kind="restriction", source=str(s_), property=str(prop), target=str(rng) if named(rng) else None, quote=quote, record=rec,
                                       why="no property row for this source and target" if tgts else "the restriction states no target"))
                    continue
                for row in rows_:
                    k = (row["iri"], row["domain"], row["range"], quote, rec, prov)
                    if k in seen_ev:
                        ax_stat["duplicate"] += 1
                    else:
                        seen_ev.add(k); row.setdefault("evidence", []).append(dict(quote=quote, record=rec, **({"provenance": prov} if prov else {})))
                ax_stat["attached"] += 1
                ax_stat["unionRows"] += len(rows_) - 1      # a union target: one axiom, evidence on each member's row
            else:
                ok = s_ in CL and named(t_) and named(p_) and (t_ in CL)
                ax_stat["statement" if ok else "unresolved"] += 1
                axioms.append(dict(kind="statement", source=str(s_), property=str(p_), target=str(t_) if named(t_) else None, quote=quote, record=rec,
                                   **({"provenance": prov} if prov else {}), **({} if ok else dict(why="source or target is not a class of this ontology"))))
        for pr in props:
            if "evidence" in pr:
                pr["evidence"].sort(key=lambda d: (d["record"], d["quote"]))

    # ---- states (own entity type) and transitions
    prop_by_dom = collections.defaultdict(list)
    for pr in props:
        prop_by_dom[pr["domain"]].append(pr)
    ex_vals = collections.defaultdict(list)          # (class, prop) -> example values in file order of subjects
    for s, t in ex.subject_objects(RDF.type):
        if str(t) in {str(c) for c in CL}:
            for p, o in ex.predicate_objects(s):
                if p != RDF.type:
                    ex_vals[(str(t), str(p))].append((str(s), str(o)))
    states = []
    for pr in props:
        if not pr["isState"] or pr["domain"] is None:
            continue
        rng = URIRef(pr["range"]) if pr["range"] else None
        if rng in by_list:
            for v in by_list[rng]:
                states.append(dict(iri=str(v), label=str(g.value(v, RDFS.label) or local(v)), owner=pr["domain"], property=pr["iri"],
                                   list=str(rng), source="ontology: value of " + P.curie(rng), stated=True))
        else:
            for subj, val in sorted(set(ex_vals.get((pr["domain"], pr["iri"]), []))):
                states.append(dict(iri=None, label=val, owner=pr["domain"], property=pr["iri"], list=None,
                                   source="example: " + P.curie(subj), stated=False))
    # ---- state marks (release 0.4): `<owner> <mark> <value>` per kind of rules.state_marks. terminal: the state is final;
    # not_a_state: the value stays in its value list but is no state (kept apart in notStates). The quote of a mark sits on an
    # owl:Axiom over that triple and is attached to the state (or the value) it marks.
    marks = {}                                       # (owner IRI, value IRI) -> set of kinds
    if marks_rule:
        by_ln = {ln: k for k, ln in marks_rule.items()}
        for s, p, o in g:
            if local(p) in by_ln and named(s) and named(o):
                marks.setdefault((str(s), str(o)), set()).add(by_ln[local(p)])
    not_states, kept = [], []
    for st in states:
        mk = marks.get((st["owner"], st["iri"]), set()) if st["iri"] else set()
        if "not_a_state" in mk:
            not_states.append(dict(st, source=st["source"]))
        else:
            if "terminal" in mk:
                st["terminal"] = True
            kept.append(st)
    states = kept
    row_by = {(x["owner"], x["iri"], k): x for k, rows_ in (("terminal", [x for x in states if x.get("terminal")]), ("not_a_state", not_states)) for x in rows_}
    for src_, kind_, tgt_, quote, rec in mark_axioms:
        row = row_by.get((src_, tgt_, kind_))
        if row is None:
            ax_stat["unresolved"] += 1
            axioms.append(dict(kind="state mark", source=src_, property=marks_rule[kind_], target=tgt_, quote=quote, record=rec, why="no marked state of this owner"))
            continue
        ax_stat["stateMark"] += 1
        row.setdefault("evidence", []).append(dict(quote=quote, record=rec))
    for x in states + not_states:
        if "evidence" in x:
            x["evidence"].sort(key=lambda d: (d["record"], d["quote"]))
    marks_unused = sorted(f"{o} {sorted(k)} {v}" for (o, v), k in marks.items()
                          if not any(x["owner"] == o and x["iri"] == v for x in states + not_states))
    if ax_stat is not None:
        axioms.sort(key=lambda d: (d["source"], d["property"], d["target"] or "", d["record"], d["quote"]))
    tpreds = set(rules.get("transition_predicates", []))
    tf = rules.get("transition_fields", {})
    transitions = []
    for s, p, o in g:
        if local(p) in tpreds and named(s) and named(o):
            transitions.append(dict(**{"from": str(s)}, to=str(o), trigger=None, source="predicate " + P.curie(p), origin="ontology"))
    t_owner = {}                                           # transition node -> class that states it (release 0.3: ref:hasTransition)
    if rules.get("transition_owner_predicate"):
        for s, p, o in g:
            if local(p) == rules["transition_owner_predicate"] and named(s) and named(o):
                t_owner[o] = str(s)
    # a transition node states toState and either fromState or, for a creation transition (release 0.4), the initial flag
    # (rules.transition_fields.initial = "true") instead of a from-state: it starts at the start of the lifecycle (from = null).
    incomplete = []
    for t in sorted({s for s, p, _ in g if local(p) in (tf.get("from"), tf.get("to"))}, key=str):
        fr = next((o for p, o in g.predicate_objects(t) if local(p) == tf.get("from")), None)
        to = next((o for p, o in g.predicate_objects(t) if local(p) == tf.get("to")), None)
        trg = next((o for p, o in g.predicate_objects(t) if local(p) == tf.get("trigger")), None)
        init = bool(tf.get("initial")) and any(local(p) == tf["initial"] and str(o).strip().lower() == "true" for p, o in g.predicate_objects(t))
        if to is None or (fr is None) == (not init):  # no toState, or neither / both of fromState and the initial flag
            incomplete.append(str(t))
        if to is not None and (fr is not None or init):
            node = {local(p): str(o) for p, o in g.predicate_objects(t) if isinstance(o, Literal)}
            tr = dict(**{"from": str(fr) if fr is not None else None}, to=str(to), trigger=str(trg) if trg is not None else None,
                      source="transition " + P.curie(t), origin="ontology")
            if init:
                tr["initial"] = True
            if t in t_owner:
                tr["owner"] = t_owner[t]
            if node.get("quote") or node.get("recordId"):  # evidence carried on the transition node (release 0.3); a reference-only source has no quote
                tr.update(quote=node.get("quote", ""), locator=node.get("locator", ""), record=node.get("recordId", ""),
                          sourceId=re.split(r"[#@]", node.get("recordId", ""))[0])
            # every other predicate stated on the node (e.g. transitionActor), under its local name; IRI values are
            # described in annotationNodes like the class extra annotations
            mapped = {tf.get("from"), tf.get("to"), tf.get("trigger"), tf.get("initial")} | ({"quote", "locator", "recordId"} if node.get("quote") or node.get("recordId") else set())
            by = collections.defaultdict(set)
            for p, o in g.predicate_objects(t):
                if p == RDF.type or isinstance(o, rdflib.BNode) or local(p) in mapped:
                    continue
                by[local(p)].add(clean(str(o)) if isinstance(o, Literal) else str(o))
                if isinstance(o, URIRef):
                    value_nodes.add(o)
            tr["props"] = {k: sorted(v) for k, v in sorted(by.items())}
            transitions.append(tr)
    transitions.sort(key=lambda d: (d["from"] or "", d["to"], d["source"]))

    # ---- class rows
    sup = {c: sorted((o for o in g.objects(c, RDFS.subClassOf) if named(o)), key=str) for c in classes}
    subs = collections.defaultdict(list)
    for c, ss in sup.items():
        for s_ in ss:
            subs[s_].append(c)

    def ancestors(c):
        out, frontier, seen = [], list(sup.get(c, [])), {c}
        while frontier:
            nxt = []
            for a in frontier:
                if a not in seen:
                    seen.add(a); out.append(str(a)); nxt += sup.get(a, [])
            frontier = nxt
        return out
    cls_rows = []
    for c in classes:
        own = prop_by_dom.get(str(c), [])
        sf = [p for p in own if p["isState"]]
        life = ("states stated" if any(p["range"] and URIRef(p["range"]) in by_list for p in sf)
                else "states as free text" if sf else "no states")
        exs = collections.defaultdict(list)
        for s in ex.subjects(RDF.type, c):
            exs[str(s)] = sorted((P.curie(p), P.curie(o) if named(o) else str(o)) for p, o in ex.predicate_objects(s) if p != RDF.type)
        cls_rows.append(dict(
            iri=str(c), curie=P.curie(c), label=str(g.value(c, RDFS.label) or local(c)),
            comment=clean(_txt(g, c, RDFS.comment) or _txt(g, c, SKOS.definition)), scopeNote=clean(_txt(g, c, SKOS.scopeNote)),
            editorialNote=clean(_txt(g, c, SKOS.editorialNote)), note=clean(_txt(g, c, SKOS.note)),
            superclasses=[str(x) for x in sup[c]], ancestors=ancestors(c), subclasses=sorted(str(x) for x in subs.get(c, [])),
            closeMatch=sorted(str(o) for o in g.objects(c, SKOS.closeMatch)), annotations=annotations(c, extra=True),
            taxonomy=tax_of.get(str(c)), valueList=c in by_list, values=[str(v) for v in by_list.get(c, [])], lifecycle=life,
            examples=[dict(iri=k, curie=P.curie(k), label=str(ex.value(URIRef(k), RDFS.label) or ""), values=v) for k, v in sorted(exs.items())]))
    # Literal-valued predicates of each IRI value of an extra annotation that is not a class (e.g. a source or merge record
    # node: recordId, quote, sourceTerm, mergeReason, labels), under their local names, so the page can show a readable form.
    ann_nodes = {}
    for n in sorted(value_nodes - CL, key=str):
        by = collections.defaultdict(set)
        for p, o in g.predicate_objects(n):
            if isinstance(o, Literal):
                by[local(p)].add(clean(str(o)))
        if by:
            ann_nodes[str(n)] = {k: sorted(v) for k, v in sorted(by.items())}
    return dict(id=spec["id"], label=spec.get("label", spec["id"]), kind=spec.get("kind", "model"),
                files=[dict(role=r, path=os.path.relpath(f, base), sha256=sha256(f)) for r, fl in files.items() for f in fl],
                classes=cls_rows, properties=props, valueLists=value_lists, values=values, states=states, notStates=not_states, transitions=transitions, axioms=axioms, axiomStats=dict(ax_stat) if ax_stat is not None else None,
                taxonomyAreas=tax_areas, annotationFields=sorted(ann), extraAnnotations=dict(sorted(extra_keys.items())), annotationNodes=ann_nodes,
                annotationCollisions=sorted(collisions), graphs=(g, sh, ex), _marksUnused=marks_unused, _transIncomplete=incomplete)


# ---------------------------------------------------------------------------------------------------------- areas
def read_area_table(path: Path, P: Prefixes, iri_col: str, area_col: str, name_col: str | None, reason_cols=("rule", "reason")) -> dict:
    """IRI -> dict(areaId, areaName, reason). CURIEs in the file are expanded with the prefix table; rows starting '#' skipped."""
    import csv
    out = {}
    if not path or not Path(path).exists():
        return out
    for r in csv.DictReader(open(path, encoding="utf-8")):
        k = (r.get(iri_col) or "").strip()
        if not k or k.startswith("#") or not (r.get(area_col) or "").strip():
            continue
        if ":" in k and not k.startswith("http"):
            pre, rest = k.split(":", 1)
            k = P.ns.get(pre, pre + ":") + rest
        aid = r[area_col].strip()
        out[k] = dict(areaId=aid if name_col else slug(aid), areaName=(r.get(name_col) or aid).strip() if name_col else aid,
                      reason=" · ".join(f"{c}: {r[c].strip()}" for c in reason_cols if (r.get(c) or "").strip()), model=r.get("model", ""),
                      rule=(r.get("rule") or "").strip() or None)
    return out


def _natural(t):
    return [int(x) if x.isdigit() else x for x in re.split(r"(\d+)", t)]


def assign_areas(ver: dict, tables: list, other: dict | None, use_taxonomy: bool = True, use_closematch: bool = True,
                 catalogue: list | None = None) -> list[dict]:
    """Sources in order, first hit wins: each (name, table) in `tables` (IRI-keyed; overrides first), the ontology's own
    taxonomy domain, skos:closeMatch to/from a class of `other` (another instance) that has an area, else Unplaced. Never drops a class.
    Areas in `catalogue` ([{id, name}]) are always listed, also when no class falls into them (n = 0).
    Sets area/areaId/areaSource/areaReason on every class row; returns the area list."""
    other = other if other is not None and other is not ver else None
    sp = {c["iri"]: c for c in (other["classes"] if other else [])}
    cm_from, cm_to = {}, {}
    for c in (other["classes"] if other else []):
        for t in c["closeMatch"]:
            cm_from.setdefault(t, c)                  # a class of the other instance says closeMatch -> this IRI
    areas = {}                                         # id -> dict(name, definition, source, first)
    for i, a in enumerate(catalogue or []):
        areas[a["id"]] = dict(id=a["id"], name=a["name"], definition=a.get("definition", ""), source="catalogue", rank=-1, cat=i)
    def add_area(aid, name, d, src, rank):
        if aid not in areas:
            areas[aid] = dict(id=aid, name=name, definition=d, source=src, rank=rank)
    for c in ver["classes"]:
        hit = None
        for tname, tab in tables:
            if c["iri"] in tab:
                r = tab[c["iri"]]
                hit = (r["areaId"], r["areaName"], tname, f"{tname}: {r['reason']}".rstrip(": "), r.get("rule"))
                break
        if not hit and use_taxonomy and c["taxonomy"]:
            n = c["taxonomy"]["domain"]
            hit = (slug(n), n, "taxonomy", "taxonomy: " + " > ".join([n] + c["taxonomy"]["path"]), "taxonomy")
        if not hit and use_closematch:
            s = cm_from.get(c["iri"]) or next((sp[t] for t in c["closeMatch"] if t in sp), None)
            if s and s.get("areaId") and s["areaSource"] != "unplaced":
                hit = (s["areaId"], s["area"], "closeMatch", f"skos:closeMatch with {s['curie']} ({other['id']})", "closeMatch")
        if not hit:
            hit = (slug(UNPLACED), UNPLACED, "unplaced", "no area file row, no override, no taxonomy domain, no closeMatch", None)
        c["areaId"], c["area"], c["areaSource"], c["areaReason"], c["areaRule"] = hit
        rank = [t for t, _ in tables].index(hit[2]) if hit[2] in [t for t, _ in tables] else (-0.5 if hit[2] == "taxonomy" else len(tables) + (0 if hit[2] == "closeMatch" else 1))
        add_area(hit[0], hit[1], "", hit[2], rank)
    defs = {slug(a["name"]): a["definition"] for a in ver["taxonomyAreas"]}
    if use_taxonomy:
        for i, a in enumerate(ver["taxonomyAreas"]):
            if slug(a["name"]) in areas:
                areas[slug(a["name"])]["definition"] = a["definition"]
                areas[slug(a["name"])]["taxOrder"] = i
    cnt = collections.Counter(c["areaId"] for c in ver["classes"])
    order = sorted(areas.values(), key=lambda a: (a["id"] == slug(UNPLACED), a["rank"], a.get("cat", 0), a.get("taxOrder", 0), _natural(a["id"])))
    return [dict(id=a["id"], name=a["name"], definition=a["definition"] or defs.get(a["id"], ""), source=a["source"], n=cnt[a["id"]], order=i)
            for i, a in enumerate(order)]


# ---------------------------------------------------------------------------------------------------------- concept groups
def label_stem(label: str) -> str:
    return re.sub(r"\s*\[[^\]]*\]\s*$", "", label or "").strip().lower()


def concept_groups(ver: dict, validated_pairs: list) -> list[dict]:
    """Every class in exactly one group. Validated duplicates (pairs) are joined first (union-find); the remaining
    classes are grouped by label stem (label without its '[source family]' suffix). Sets c['group'] on each class."""
    cl = {c["iri"]: c for c in ver["classes"]}
    parent = {}
    def find(x):
        parent.setdefault(x, x)
        while parent[x] != x:
            parent[x] = parent[parent[x]]; x = parent[x]
        return x
    ev = collections.defaultdict(set)
    for a, b, loc in validated_pairs:
        if a in cl and b in cl:
            parent[find(a)] = find(b)
            ev[a].add(loc); ev[b].add(loc)
    comps = collections.defaultdict(list)
    for k in parent:
        if k in cl:
            comps[find(k)].append(k)
    groups, used, ids = [], set(), set()
    def gid(stem):
        base = "cg:" + (slug(stem) or "x"); i, out = 1, "cg:" + (slug(stem) or "x")
        while out in ids:
            i += 1; out = f"{base}-{i}"
        ids.add(out); return out
    for members in sorted(comps.values(), key=lambda m: sorted(m)):
        if len(members) < 2:
            continue
        members.sort(); used |= set(members)
        groups.append(dict(id=gid(label_stem(cl[members[0]]["label"])), members=members, provenance="validated duplicate",
                           evidenceLocator=sorted(set().union(*(ev[m] for m in members)))))
    by_stem = collections.defaultdict(list)
    for k, c in sorted(cl.items()):
        if k not in used:
            by_stem[label_stem(c["label"])].append(k)
    for stem, members in sorted(by_stem.items()):
        groups.append(dict(id=gid(stem), members=members, provenance="label stem", evidenceLocator=[]))
    for g_ in groups:
        for m in g_["members"]:
            cl[m]["group"] = g_["id"]
    return groups


# ---------------------------------------------------------------------------------------------------------- checks
def source_counts(ver: dict, rules: dict) -> dict:
    """Second derivation of the main counts straight from the parsed graphs with SPARQL (verify by disagreement)."""
    g, _, _ = ver["graphs"]
    ext = rules.get("external_namespaces", [])
    flt = " ".join(f'FILTER(!STRSTARTS(STR(?c), "{n}"))' for n in ext)
    q = lambda s: int(next(iter(g.query(s)))[0])
    pv = """FILTER NOT EXISTS { ?l <https://w3id.org/linkml/permissible_values> ?c }
            FILTER NOT EXISTS { ?l <http://www.w3.org/2002/07/owl#oneOf> ?n . ?n <http://www.w3.org/1999/02/22-rdf-syntax-ns#rest>*/<http://www.w3.org/1999/02/22-rdf-syntax-ns#first> ?c }
            FILTER NOT EXISTS { ?c <https://w3id.org/linkml/permissible_values> ?v }
            FILTER NOT EXISTS { ?c <http://www.w3.org/2002/07/owl#oneOf> ?o }"""
    cls = q(f"""SELECT (COUNT(DISTINCT ?c) AS ?n) WHERE {{ {{ ?c a <{OWL.Class}> }} UNION {{ ?c a <{RDFS.Class}> }} UNION {{ ?c <{RDFS.subClassOf}> ?x }}
              FILTER(isIRI(?c)) {flt} {pv} }}""")
    ln_rx = lambda ln: '[#/]' + re.escape(ln) + '$'
    tf, marks, axr = rules.get("transition_fields", {}), rules.get("state_marks") or {}, rules.get("axiom_evidence") or {}
    # release 0.4 annotations, counted straight from the triples by the local names the rules give (0 when a rule is absent)
    extra = dict(
        initialTransition=q('SELECT (COUNT(DISTINCT ?t) AS ?n) WHERE { ?t ?p ?v FILTER(REGEX(STR(?p), "%s") && LCASE(STR(?v)) = "true") }' % ln_rx(tf["initial"])) if tf.get("initial") else 0,
        terminal=q('SELECT (COUNT(*) AS ?n) WHERE { ?c ?p ?v FILTER(isIRI(?c) && isIRI(?v) && REGEX(STR(?p), "%s")) }' % ln_rx(marks["terminal"])) if marks.get("terminal") else 0,
        notAState=q('SELECT (COUNT(*) AS ?n) WHERE { ?c ?p ?v FILTER(isIRI(?c) && isIRI(?v) && REGEX(STR(?p), "%s")) }' % ln_rx(marks["not_a_state"])) if marks.get("not_a_state") else 0,
        provenanceAxioms=q(f'SELECT (COUNT(DISTINCT ?a) AS ?n) WHERE {{ ?a a <{OWL.Axiom}> ; ?p ?v FILTER(REGEX(STR(?p), "%s")) }}' % ln_rx(axr["provenance"])) if axr.get("provenance") else 0,
    )
    # every (class, property, target) a restriction states, an anonymous union target by each member (a named class is one
    # target, also a value list stated as a union of its values): the rows' second derivation
    rt = {(str(c), str(p), str(t)) for c, p, t in g.query(f"""SELECT DISTINCT ?c ?p ?t WHERE {{
              ?c <{RDFS.subClassOf}> ?r . ?r <{OWL.onProperty}> ?p .
              ?r <{OWL.someValuesFrom}>|<{OWL.allValuesFrom}>|<{OWL.onClass}>|<{OWL.onDataRange}> ?x .
              ?x (<{OWL.unionOf}>/<{RDF.rest}>*/<{RDF.first}>)? ?t
              FILTER(isIRI(?c) && isIRI(?p) && isIRI(?t) && (?t = ?x || isBlank(?x))) FILTER NOT EXISTS {{ ?p a <{OWL.AnnotationProperty}> }}
              {flt.replace("?c", "?p")} }}""")}
    # (source, property, target) of every axiom over a restriction: the rows that carry relation evidence
    at = {(str(c), str(p), str(t)) for c, p, t in g.query(f"""SELECT DISTINCT ?c ?p ?t WHERE {{
              ?a a <{OWL.Axiom}> ; <{OWL.annotatedSource}> ?c ; <{OWL.annotatedTarget}> ?r . ?r <{OWL.onProperty}> ?p .
              ?r <{OWL.someValuesFrom}>|<{OWL.allValuesFrom}>|<{OWL.onClass}>|<{OWL.onDataRange}> ?x .
              ?x (<{OWL.unionOf}>/<{RDF.rest}>*/<{RDF.first}>)? ?t
              FILTER(isIRI(?c) && isIRI(?p) && isIRI(?t) && (?t = ?x || isBlank(?x))) }}""")}
    return dict(classes=cls, **extra, restrictionTargets=sorted(rt), axiomTargets=sorted(at),
                axioms=q(f"SELECT (COUNT(DISTINCT ?a) AS ?n) WHERE {{ ?a a <{OWL.Axiom}> }}"),
                hasTransition=q('SELECT (COUNT(*) AS ?n) WHERE { ?s ?p ?o FILTER(STRENDS(STR(?p), "/hasTransition")) }'),
                scopeMarked=q('SELECT (COUNT(DISTINCT ?c) AS ?n) WHERE { ?c ?p ?v FILTER(isIRI(?c) && STRENDS(STR(?p), "/scope")) }'),
                objectProperties=q(f"SELECT (COUNT(DISTINCT ?c) AS ?n) WHERE {{ ?c a <{OWL.ObjectProperty}> FILTER(isIRI(?c)) {flt} }}"),
                datatypeProperties=q(f"SELECT (COUNT(DISTINCT ?c) AS ?n) WHERE {{ ?c a <{OWL.DatatypeProperty}> FILTER(isIRI(?c)) {flt} }}"),
                subClassLinks=q(f"""SELECT (COUNT(*) AS ?n) WHERE {{ ?c <{RDFS.subClassOf}> ?s FILTER(isIRI(?c) && isIRI(?s)) {flt} {pv} }}"""))


def read_area_annotation(ver: dict, predicate: str) -> dict:
    """IRI -> dict(areaId, areaName, reason) from an annotation `<class> <predicate> <concept>` in the ontology's own ontology,
    the concept's skos:notation = area id, skos:prefLabel = name. Empty when the ontology carries no such annotation."""
    g = ver["graphs"][0]
    p, out = URIRef(predicate), {}
    for c, o in g.subject_objects(p):
        aid = str(g.value(o, SKOS.notation) or "").strip()
        if not aid:
            continue
        out[str(c)] = dict(areaId=aid, areaName=str(g.value(o, SKOS.prefLabel) or aid).strip(),
                           reason=f"annotation {predicate.rsplit('/', 1)[-1]} on the class", model="", rule="annotation")
    return out
