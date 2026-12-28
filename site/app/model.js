/* Explorer v6 model: turns one instance's data (window.D, see ../DATA-CONTRACT.md) into a normalised model of its
 * ontology. Pure functions, no DOM: app.js renders, model_test.js checks the numbers. */
(function (root) {
  "use strict";

  function local(iri) { return String(iri || "").replace(/^.*[#/]/, ""); }
  function splitList(v) {
    return (Array.isArray(v) ? v.join(",") : String(v || ""))
      .split(",").map(function (x) { return x.trim(); }).filter(Boolean);
  }
  function stemQual(label) {
    var m = /^(.*?)\s*\[(.+)\]\s*$/.exec(label || "");
    return m ? { stem: m[1], qual: m[2] } : { stem: label || "", qual: "" };
  }
  function cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
  function card(min, max) {
    if (min == null && max == null) return "";
    return (min == null ? "0" : String(min)) + ".." + (max == null ? "n" : String(max));
  }
  function uniq(a) { return Array.from(new Set(a)); }
  /** State names differ in form between tables (snake_case, spaces, upper case): compare normalised. */
  function stateKey(x) { return String(x || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(); }

  /** Source type from the registry `force`: legal (law, supervisory expectations), guidance (non-binding, any
   *  issuer), technical (specs, product docs), business (bank documents, domain reference models). Unknown = "". */
  var KIND_BY_FORCE = {
    regulation: "legal", "supervisory-expectation": "legal", guidance: "guidance",
    standard: "technical", "industry-spec": "technical", "engine-doc": "technical", "vendor-doc": "technical", draft: "technical",
    "bank-documentation": "business", ontology: "business"
  };
  function sourceKind(src) {
    var f = String((src && src.force) || "").toLowerCase().replace(/\s*\(.*\)\s*$/, "");
    return KIND_BY_FORCE[f] || "";
  }
  /** Strength vocabulary (value, UI label). Every strength() result must be one of these; the build check fails otherwise. */
  var STRENGTHS = [["must", "Must"], ["must-not", "Must not"], ["should", "Should"], ["should-not", "Should not"], ["may", "May"], ["stated", "Statement"]];
  /** Modal verb of an obligation as written -> one of must, must-not, should, should-not, may, stated. */
  function strength(v) {
    var x = String(v || "").toLowerCase().trim();
    if (/^(must not|shall not|may not|cannot|not|will not|restricted)$/.test(x)) return "must-not";
    if (/^(must|shall|required|(is )?required to|has to|mandated|responsibility)$/.test(x)) return "must";
    if (/^should not$/.test(x)) return "should-not";
    if (/^(should|recommended|expect|expects|expected|expected to|is expected)$/.test(x)) return "should";
    if (/^(may|optional|can|might|could|would|will consider)$/.test(x)) return "may";
    return "stated";
  }
  /** Readable verb from a machine name: "issued_by__authorizationserver" -> "issued by", "actsOnBehalfOf" -> "acts on behalf of". */
  function verbText(v) {
    return String(v || "").replace(/__.*$/, "").replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().trim();
  }
  /** Display label of an object property: its stated rdfs:label when it has one (labelStated), else the
   *  machine name made readable. An ontology that does not report labelStated keeps the label as the bundle gives it. */
  function relLabel(p) {
    return p.labelStated === true ? p.label : p.labelStated === false ? verbText(p.label) : p.label;
  }
  /** Core for a stage. An ontology that states coreAt ("stage×area") on any class uses coreAt only: the older relevance
   *  field is superseded there. An ontology without coreAt uses relevance. Without a stage: core anywhere. */
  function isCore(c, stage) {
    if (c.coreAtMode) return stage ? c.coreAt.indexOf(stage + "×" + c.areaId) >= 0 : c.coreAt.length > 0;
    return c.relevance === "core";
  }
  /** Marker value of ref:scope and the pseudo-area such classes are placed in. */
  var OUT_SCOPE = "out-of-scope", OUT_ID = "out", OUT_NAME = "Outside the e-banking scope";   /* name: fallback when the ontology states no label for the marker (scopeLabels) */
  /** Source id of a record id: "EU-RTS-SCA#2" -> "EU-RTS-SCA". */
  function recSrc(rec) { return String(rec || "").split(/[#@]/)[0]; }
  /** Locator part of a record id "SRC@path:line" ("" for "SRC#n"). */
  function recLoc(rec) { var i = String(rec || "").indexOf("@"); return i >= 0 ? String(rec).slice(i + 1) : ""; }
  /** Quoted evidence rows {quote, record} of the bundle -> rows the UI renders {src, loc, rec, q}. */
  function quoteEv(list) { return (list || []).map(function (e) { return { src: recSrc(e.record), loc: recLoc(e.record), rec: e.record || "", q: e.quote || "" }; }); }
  /** A relation as named on a map edge: its verb, with the ontology's provenance text when the relation states one. */
  function relTitle(r) { return r.verb + (r.prov && r.prov.length ? " (" + r.prov.join("; ") + ")" : ""); }
  /** Fallback stage list for an ontology that states no stage set (V.stages, read by the build from its process files). */
  var STAGES = ["register", "discover", "authorize", "decide", "invoke", "record", "revoke"];
  /** Stage list: the stated stages in their stated order (else the fallback); any stage value used by a class (stages,
   *  coreAt) or an obligation that is not in that list is appended, so nothing is dropped. Returns {list, def, extra}. */
  function stageList(V, classes, obls) {
    var stated = (V.stages || []).length ? V.stages : null;
    var list = stated ? stated.map(function (s) { return s.id; }) : STAGES.slice(), extra = [];
    var def = new Map((stated || []).map(function (s) { return [s.id, s]; }));
    function see(s) { if (s && list.indexOf(s) < 0) { list.push(s); extra.push(s); } }
    classes.forEach(function (c) { c.stages.forEach(see); c.coreAt.forEach(function (x) { see(x.split("×")[0]); }); });
    obls.forEach(function (o) { see(o.stage); });
    return { list: list, def: def, extra: extra };
  }
  function norm(x) { return String(x == null ? "" : x).trim().toLowerCase(); }
  /** Extra annotation keys of a class (carried by the build beyond the whitelisted fields): [[key, label, values]].
   *  A value equal (trimmed, any case) to a name the page header already shows (stem, shown name, label, full name) is
   *  left out; a key with no value left is not listed. */
  function otherProps(c, V) {
    var known = V.annotationFields || [];
    var shown = [c.stem, c.label, c.fsn, c.qual ? c.stem + " [" + c.qual + "]" : ""].filter(Boolean).map(norm);
    return Object.keys(c.annotations || {}).filter(function (k) { return known.indexOf(k) < 0; }).sort().map(function (k) {
      return [k, keyLabel(k), [].concat(c.annotations[k]).filter(function (v) { return shown.indexOf(norm(v)) < 0; })];
    }).filter(function (x) { return x[2].length; });
  }
  /** Readable label of a local predicate name: "transitionActor" -> "Transition actor". */
  function keyLabel(k) { return cap(k.replace(/__+|_+/g, " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().trim()); }
  /** Other predicates stated on a transition node (build: every predicate the bundle does not map): [[key, label, values]]. */
  function transProps(t) {
    var p = t.props || {};
    return Object.keys(p).sort().map(function (k) { return [k, keyLabel(k), [].concat(p[k])]; }).filter(function (x) { return x[2].length; });
  }
  /** Readable form of an annotation value that is a graph node (V.annotationNodes: its literal properties by local name).
   *  text: a stated label (prefLabel, label), else a literal that is a record id or id of a source in the registry (src set),
   *  else the node's local id. fields: the node's other literal properties [[name, value]]. Null for a value that is not an IRI. */
  function annValue(V, srcIds, v) {
    if (!/^(https?:|urn:)/.test(String(v || ""))) return null;
    var n = (V.annotationNodes || {})[v] || {}, keys = Object.keys(n).sort(), used = null, text = "", src = "";
    ["prefLabel", "label"].some(function (k) { if (n[k] && n[k].length) { used = k; text = n[k][0]; return true; } return false; });
    if (!used) keys.some(function (k) {
      return (n[k] || []).some(function (x) { var s = recSrc(x); if (srcIds.has(s)) { used = k; text = x; src = s; return true; } return false; });
    });
    var fields = [];
    keys.forEach(function (k) { (n[k] || []).forEach(function (x) { if (!(k === used && x === text)) fields.push([k, x]); }); });
    return { iri: v, text: text || local(v), src: src, readable: !!used, fields: fields };
  }

  function build(D) {
    var V = D.ontology;
    var classes = [], hidden = [], outs = [], byIri = new Map(), byKey = new Map();
    /** A class merged into another (owl:deprecated + dcterms:isReplacedBy) is hidden from lists; its statements follow the replacement. */
    function live(c) {
      for (var n = 0; c && c.deprecated && n < 10; n++) c = c.replacedBy ? byIri.get(c.replacedBy) : null;
      return c && !c.deprecated ? c : null;
    }

    V.classes.forEach(function (c) {
      /* Display name: a stated preferred label wins (skos:prefLabel / ref:fsn); else the class label. */
      var a = c.annotations || {}, first = function (v) { return Array.isArray(v) ? v[0] : v; };
      var disp = first(a.prefLabel) || c.prefLabel || c.label, sq = stemQual(disp);
      var o = {
        iri: c.iri, key: local(c.iri), curie: c.curie, label: c.label, stem: sq.stem, qual: sq.qual,
        areaId: c.areaId || "other", relevance: (a.relevance || [])[0] || "", kind: first(a.kind) || c.kind || "",
        stages: splitList(a.stages).length ? splitList(a.stages) : uniq((a.processStage || []).map(local)), def: c.comment || "", defSrc: (a.definitionSource || [])[0] || "",
        defRec: (a.definitionRecord || [])[0] || "", defLoc: "", sources: splitList(a.sources),
        supers: c.superclasses || [], subs: c.subclasses || [], group: c.group,
        closeMatch: c.closeMatch || [],
        editorialNote: c.editorialNote || "", scopeNote: c.scopeNote || "", note: c.note || "",
        annotations: a, rels: [], fields: [], states: [],
        fsn: first(a.fsn) || "", coreAt: splitList(a.coreAt), fieldOf: splitList(a.fieldOf),
        deprecated: first(a.deprecated) === "true", replacedBy: first(a.replacedBy) || "",
        scope: first(a.scope) || "", scopeReason: first(a.scopeReason) || ""
      };
      /* A class the ontology marks out of scope sits in its own pseudo-area, not in the area it would otherwise get. */
      o.out = o.scope === OUT_SCOPE && !o.deprecated;
      if (o.out) o.areaId = OUT_ID;
      if (o.fsn && !o.qual) { var fq = /\(([^()]+)\)\s*$/.exec(o.fsn); if (fq && fq[1]) o.qual = fq[1]; }
      if (o.defSrc && o.sources.indexOf(o.defSrc) < 0) o.sources.unshift(o.defSrc);
      (o.deprecated ? hidden : o.out ? outs : classes).push(o); byIri.set(o.iri, o); byKey.set(o.key, o);
    });

    var rels = [], fields = [], states = [], obls = [], trans = [];
    /* Obligations are bound to a class IRI (rv:boundEntity); a merged class passes them to its replacement. */
    (V.obligations || []).forEach(function (o) {
      var c = live(byIri.get(o.cls)); if (!c) return;
      obls.push({ cls: c, verb: o.v || "", strength: strength(o.v), stage: o.st || "", q: o.q || "", srcs: o.src ? [o.src] : [],
        ev: [{ src: o.src, loc: o.loc, rec: o.rec, q: o.q }],
        /* the sentence the verb was read from when the quote does not hold it, and the list items that complete the quote */
        verbQuote: o.vq || "", verbLoc: o.vloc || "", verbFrom: o.vfrom || "", conds: o.cond || [], sectionKey: o.sk || "" });
    });
    var valsG = new Map(V.values.map(function (v) { return [v.iri, v]; }));
    V.properties.forEach(function (p) {
      var c = live(byIri.get(p.domain)); if (!c) return;
      var src = splitList((p.annotations || {}).sources).map(function (s) { return { src: s, loc: "", rec: "", q: "" }; });
      /* Quoted evidence stated on the relation (owl:Axiom: quote + record id) comes first; a source it already cites is not repeated bare. */
      var axEv = (p.evidence || []).map(function (e) { return { src: recSrc(e.record), loc: "", rec: e.record || "", q: e.quote || "", prov: e.provenance || "" }; });
      src = axEv.concat(src.filter(function (x) { return !axEv.some(function (e) { return e.src === x.src; }); }));
      var target = live(p.range && byIri.get(p.range));
      if (p.kind === "relation" && target && !target.valueListOnly) {
        /* One relation per property row = per (class, property, target): each target the ontology states is its own relation.
           prov: the ontology's own provenance text of this relation, stated instead of a quote (ref:provenance, release 0.4). */
        rels.push({ from: c, to: target, prop: p.iri, verb: relLabel(p), card: card(p.min, p.max), ev: src, comment: p.comment || "",
          prov: uniq(axEv.filter(function (e) { return e.prov; }).map(function (e) { return e.prov; })) });
      } else {
        fields.push({ cls: c, name: p.label, type: local(p.range) || "", card: card(p.min, p.max), desc: p.comment || "", ev: src });
      }
    });
    V.states.forEach(function (s) {
      if (!s.stated) return;
      var c = live(byIri.get(s.owner)); if (!c) return;
      var v = valsG.get(s.iri) || {};
      /* terminal: the owner marks the state final; its quote (termEv) is evidence of the mark, not of the state itself */
      states.push({ cls: c, name: s.label, desc: v.comment || "", ev: [], terminal: !!s.terminal, termEv: quoteEv(s.evidence) });
    });
    /* Values of a state list that the owner marks as not a state: kept apart, never drawn as states. */
    var notStates = [];
    (V.notStates || []).forEach(function (s) {
      var c = live(byIri.get(s.owner)); if (!c) return;
      var v = valsG.get(s.iri) || {}, ev = quoteEv(s.evidence);
      notStates.push({ cls: c, name: s.label, desc: v.comment || "", ev: ev, srcs: uniq(ev.map(function (e) { return e.src; }).filter(Boolean)) });
    });

    /* Ontology rows: from/to are state IRIs, owner stated or via the state, source in sourceId or a trailing "[SRC]" of the trigger. */
    var stByIri = new Map(V.states.map(function (s) { return [s.iri, s]; }));
    (V.transitions || []).forEach(function (t) {
      var sf = t.from && stByIri.get(t.from), stt = t.to && stByIri.get(t.to);
      var c = live(byIri.get(t.owner || (stt && stt.owner) || (sf && sf.owner))); if (!c) return;
      var trig = t.trigger || "", m = /^(.*?)\s*\[([A-Z0-9][A-Z0-9-]*)\]\s*$/.exec(trig), sid = t.sourceId || (m ? m[2] : "");
      /* initial: a creation transition (no from-state); it starts at the start of the lifecycle */
      trans.push({ cls: c, initial: !!t.initial, from: t.fromLabel || (sf ? sf.label : ""), to: t.toLabel || (stt ? stt.label : local(t.to) || ""), trigger: m && !t.sourceId ? m[1] : trig,
        triggerType: t.triggerType || "", srcs: sid ? [sid] : [], ev: sid ? [{ src: sid, loc: "", rec: "", q: t.quote || "" }] : [], props: transProps(t) });
    });
    classes.concat(hidden, outs).forEach(function (c) { c.obls = []; c.trans = []; c.notStates = []; c.variants = 0; c.degree = 0; });
    notStates.forEach(function (s) { s.cls.notStates.push(s); });
    obls.forEach(function (o) { o.cls.obls.push(o); });
    trans.forEach(function (t) { t.cls.trans.push(t); });
    rels.forEach(function (r) {
      r.srcs = uniq(r.ev.map(function (e) { return e.src; }).filter(Boolean));
      r.from.rels.push(r); if (r.to !== r.from) r.to.rels.push(r);
    });
    fields.forEach(function (f) { f.srcs = uniq(f.ev.map(function (e) { return e.src; }).filter(Boolean)); f.cls.fields.push(f); });
    states.forEach(function (s) { s.srcs = uniq(s.ev.map(function (e) { return e.src; }).filter(Boolean)); s.cls.states.push(s); });

    var coreAtMode = classes.some(function (c) { return c.coreAt && c.coreAt.length; });
    classes.forEach(function (c) { c.coreAtMode = coreAtMode; });
    /* Identical shown names (word + qualifier) get the kind, else the class key, so each meaning stays distinguishable. */
    var shownN = new Map();
    classes.forEach(function (c) { var k = (c.stem + "|" + c.qual).toLowerCase(); shownN.set(k, (shownN.get(k) || 0) + 1); });
    classes.forEach(function (c) {
      if (shownN.get((c.stem + "|" + c.qual).toLowerCase()) <= 1) return;
      /* Distinguish by the class key without the shared word: "ClaimSoftwareBillOfMaterials" -> "software bill of materials". */
      var rest = c.key.replace(new RegExp("^" + c.stem.replace(/[^A-Za-z0-9]/g, ""), "i"), "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().trim();
      c.qual = (c.qual ? c.qual + " · " : "") + (rest || c.key);
    });
    /* One shown name per class, used wherever the class is named (maps, lanes, lists, headers): the preferred name with its
       qualifier, as the entity page heading shows it ("Authorization server [system role]"). */
    classes.concat(hidden, outs).forEach(function (c) { c.shown = c.stem + (c.qual ? " [" + c.qual + "]" : ""); });
    var stemCount = new Map();
    classes.forEach(function (c) {
      c.degree = c.rels.filter(function (r) { return !r.from.out && !r.to.out; }).length;
      var k = c.stem.toLowerCase(); stemCount.set(k, (stemCount.get(k) || 0) + 1);
    });
    outs.forEach(function (c) { c.degree = c.rels.length; });
    classes.forEach(function (c) { c.variants = stemCount.get(c.stem.toLowerCase()) - 1; });

    /* Area order is the ontology's area list as the build orders it (catalogue, then areas the ontology states, Unplaced last).
       A class area the list does not carry is appended after it (sorted by id) and reported in areasAppended. */
    var listed = (V.areas || []).map(function (a, i) { return [a.id, a.order == null ? i : a.order]; }), rank = new Map(listed);
    var areas = (V.areas || []).filter(function (a) { return a.n > 0; }).map(function (a) {
      return { id: a.id, name: a.id === "other" ? "Other" : cap(a.name), n: a.n };
    }).sort(function (x, y) { return rank.get(x.id) - rank.get(y.id); });
    var areaById = new Map(areas.map(function (a) { return [a.id, a]; })), appended = [];
    classes.forEach(function (c) {
      if (!areaById.has(c.areaId)) {
        var a = { id: c.areaId, name: cap(c.areaId), n: 0 }; appended.push(a); areaById.set(a.id, a);
        if (!rank.has(c.areaId)) c.areaUnlisted = true;
      }
    });
    appended.sort(function (x, y) { return x.id < y.id ? -1 : x.id > y.id ? 1 : 0; });
    areas = areas.concat(appended);
    areas.forEach(function (a) { a.classes = classes.filter(function (c) { return c.areaId === a.id; }); });
    if (hidden.length || outs.length) {                    /* sizes count the classes shown, not the merged or out-of-scope ones */
      areas.forEach(function (a) { a.n = a.classes.length; });
      areas = areas.filter(function (a) { return a.n > 0; });
      areaById = new Map(areas.map(function (a) { return [a.id, a]; }));
    }

    /* Out-of-scope classes stay reachable (entity page, search, their own area page) but are left out of every list that spans
       the model: journey, heatmap, stage lists, domain tables. The *All lists keep everything. */
    var outArea = null;
    if (outs.length) {
      outArea = { id: OUT_ID, name: (V.scopeLabels || {})[OUT_SCOPE] || OUT_NAME, n: outs.length, classes: outs };
      areaById.set(OUT_ID, outArea);
    }
    var inS = function (x) { return !(x.cls || x.from).out && !(x.to || x.cls).out; };
    var sl = stageList(V, classes.concat(outs), obls), srcIds = new Set((D.sources || []).map(function (s) { return s.id; }));
    return {
      stages: sl.list, stageDef: sl.def, stagesExtra: sl.extra, otherProps: function (c) { return otherProps(c, V); },
      annValue: function (v) { return annValue(V, srcIds, v); },
      areasAppended: appended.filter(function (a) { return !rank.has(a.id); }).map(function (a) { return a.id; }),
      scopesUnknown: uniq(classes.concat(outs, hidden).map(function (c) { return c.scope; }).filter(function (s) { return s && s !== OUT_SCOPE; })),
      id: D.build.instance, title: D.build.title, sequence: V.sequence || [], classes: classes, hidden: hidden, out: outs, outArea: outArea, all: classes.concat(outs),
      replacement: live, byIri: byIri, byKey: byKey,
      rels: rels.filter(inS), fields: fields.filter(inS), states: states.filter(inS), obls: obls.filter(inS), trans: trans.filter(inS),
      relsAll: rels, fieldsAll: fields, statesAll: states, oblsAll: obls, transAll: trans, notStatesAll: notStates, areas: areas, areaById: areaById
    };
  }

  /** Neighbours of class c: [{cls, out:[verbs], inn:[verbs], outT, innT (verbs with provenance, for titles), n}] sorted by relation count, then label. */
  function neighbours(c) {
    var m = new Map();
    c.rels.forEach(function (r) {
      var other = r.from === c ? r.to : r.from;
      var e = m.get(other); if (!e) { e = { cls: other, out: [], inn: [], outT: [], innT: [], n: 0 }; m.set(other, e); }
      if (r.from === c) { e.out.push(r.verb); e.outT.push(relTitle(r)); }
      if (r.to === c) { e.inn.push(r.verb); e.innT.push(relTitle(r)); }
      e.n += 1;
    });
    return Array.from(m.values()).sort(function (a, b) {
      return b.n - a.n || a.cls.label.localeCompare(b.cls.label);
    });
  }

  /** Relation counts between areas: rows = from area, columns = to area, in model area order. */
  function matrix(M) {
    var ids = M.areas.map(function (a) { return a.id; }), idx = new Map(ids.map(function (id, i) { return [id, i]; }));
    var cells = ids.map(function () { return ids.map(function () { return 0; }); });
    M.rels.forEach(function (r) { cells[idx.get(r.from.areaId)][idx.get(r.to.areaId)] += 1; });
    return { ids: ids, cells: cells };
  }

  function relsTouchingArea(M, id) {
    return (id === OUT_ID ? M.relsAll : M.rels).filter(function (r) { return r.from.areaId === id || r.to.areaId === id; });
  }

  function topByDegree(list, k) {
    return list.slice().sort(function (a, b) { return b.degree - a.degree || a.label.localeCompare(b.label); }).slice(0, k);
  }

  /** What a source states for one class: definition, fields, relations, states. */
  function sourceUse(c, src) {
    return {
      definition: c.defSrc === src,
      fields: c.fields.filter(function (f) { return f.srcs.indexOf(src) >= 0; }).length,
      relations: c.rels.filter(function (r) { return r.srcs.indexOf(src) >= 0; }).length,
      states: c.states.filter(function (s) { return s.srcs.indexOf(src) >= 0; }).length
    };
  }

  /** Sources of a class: its listed sources plus any source cited on its rows. */
  function classSources(c) {
    var s = c.sources.slice();
    c.fields.concat(c.rels, c.states).forEach(function (x) { x.srcs.forEach(function (id) { if (s.indexOf(id) < 0) s.push(id); }); });
    return s;
  }

  /** Journey area order: the listed areas, "other" last (the out-of-scope pseudo-area is not in M.areas). */
  function journeyAreas(M) {
    return M.areas.filter(function (a) { return a.id !== "other"; }).concat(M.areas.filter(function (a) { return a.id === "other"; }));
  }
  /** One class across the stages: per stage {tag, n} (tagged to the stage; obligations stated at it); active = tag or n > 0.
   *  first/last = first and last active stage index (-1 when none), dom = stage index with the most obligations (-1: none). */
  function stageSpan(c, stages) {
    var per = stages.map(function (s) {
      var n = 0; c.obls.forEach(function (o) { if (o.stage === s) n++; });
      return { tag: c.stages.indexOf(s) >= 0, n: n };
    });
    var act = []; per.forEach(function (p, i) { p.active = p.tag || p.n > 0; if (p.active) act.push(i); });
    var dom = -1; per.forEach(function (p, i) { if (p.n > 0 && (dom < 0 || p.n > per[dom].n)) dom = i; });
    return { c: c, per: per, first: act.length ? act[0] : -1, last: act.length ? act[act.length - 1] : -1, nAct: act.length, dom: dom,
      total: per.reduce(function (t, p) { return t + p.n; }, 0), core: isCore(c) };
  }
  /** Journey lanes: one lane per area (journeyAreas order), its concepts with at least one active stage, ranked core first,
   *  then obligations over all stages, then active stages and relations (an instance without obligations: relations before
   *  stages), then label; the top `top` are drawn. Links: relations between two drawn concepts (any lanes), one per pair, at
   *  the first stage where both are active (none: not drawn); per lane pair the `cap` strongest are drawn (obligations of the
   *  two at that stage, then their totals, then relations), the rest counted in `hidden`.
   *  `all` holds every drawable pair before the cap (a selected concept shows all of its own).
   *  Returns {stages, lanes: [{area, items, n, more}], links: [{a, b, stage, rels, w}], all, hidden, noStage}. */
  function journeyLanes(M, opts) {
    opts = opts || {};
    var stages = M.stages, K = opts.top || 5, CAP = opts.cap || 3, hasObl = M.obls.length > 0;
    function rank(x, y) {
      var r = (y.core ? 1 : 0) - (x.core ? 1 : 0) || y.total - x.total;
      if (r) return r;
      r = hasObl ? y.nAct - x.nAct || y.c.degree - x.c.degree : y.c.degree - x.c.degree || y.nAct - x.nAct;
      return r || x.c.label.localeCompare(y.c.label);
    }
    var at = new Map();
    var lanes = journeyAreas(M).map(function (a, li) {
      var all = a.classes.map(function (c) { return stageSpan(c, stages); }).filter(function (x) { return x.nAct > 0; }).sort(rank);
      var items = all.slice(0, K);
      items.forEach(function (x, i) { x.lane = li; x.rank = i; at.set(x.c, x); });
      return { area: a, items: items, n: all.length, more: all.length - items.length };
    });
    var pairs = new Map();
    M.rels.forEach(function (r) {
      if (r.from === r.to || !at.has(r.from) || !at.has(r.to)) return;
      var A = at.get(r.from), B = at.get(r.to), k = A.c.key < B.c.key ? A.c.key + "|" + B.c.key : B.c.key + "|" + A.c.key;
      var p = pairs.get(k);
      if (!p) {
        var s = -1; for (var i = 0; i < stages.length && s < 0; i++) if (A.per[i].active && B.per[i].active) s = i;
        p = { a: A, b: B, stage: s, rels: [] }; pairs.set(k, p);
      }
      p.rels.push(r);
    });
    var byLane = new Map(), noStage = 0;
    pairs.forEach(function (p) {
      if (p.stage < 0) { noStage++; return; }
      p.w = p.a.per[p.stage].n + p.b.per[p.stage].n;
      var k = Math.min(p.a.lane, p.b.lane) + "|" + Math.max(p.a.lane, p.b.lane);
      if (!byLane.has(k)) byLane.set(k, []);
      byLane.get(k).push(p);
    });
    var links = [], hidden = 0, all = [];
    byLane.forEach(function (list) {
      all = all.concat(list);
      list.sort(function (x, y) { return y.w - x.w || (y.a.total + y.b.total) - (x.a.total + x.b.total) || (y.a.c.degree + y.b.c.degree) - (x.a.c.degree + x.b.c.degree) || x.a.c.label.localeCompare(y.a.c.label); });
      links = links.concat(list.slice(0, CAP)); hidden += Math.max(0, list.length - CAP);
    });
    return { stages: stages, lanes: lanes, links: links, all: all, hidden: hidden, noStage: noStage };
  }

  /** Classes of the other instance(s) linked to class c (build: skos:closeMatch where stated, else the same name):
   *  [{id, name, title, href, list: [{iri, key, label, how}]}], one entry per other instance, list empty when none. */
  function crossLinks(D, c) {
    var X = D.xlink || { others: {}, links: {} };
    return Object.keys(X.others).sort().map(function (id) {
      var o = X.others[id];
      return { id: id, name: o.name, title: o.title, href: o.href, list: ((X.links[id] || {})[c.iri]) || [] };
    });
  }

  /** What the code cannot place, in one instance's data (run by the build check through node):
   *  stage values not in the ontology's stage set, class areas not in its area list, scope values other than the marker,
   *  source forces without a source type, strengths without a label. `stated` (info): verbs that fall to "stated". */
  function audit(D) {
    var out = { stages: [], areas: [], scopes: [], forces: [], strengths: [], stated: [] };
    var M = build(D);
    out.stages = M.stagesExtra.slice(); out.areas = M.areasAppended.slice(); out.scopes = M.scopesUnknown.slice();
    var forces = uniq((D.sources || []).map(function (s) { return s.force || ""; }).filter(Boolean));
    out.forces = forces.filter(function (f) { return !sourceKind({ force: f }); });
    var labels = STRENGTHS.map(function (x) { return x[0]; }), verbs = uniq((D.ontology.obligations || []).map(function (o) { return o.v || ""; }));
    out.strengths = uniq(verbs.map(strength).filter(function (s) { return labels.indexOf(s) < 0; }));
    out.stated = verbs.filter(function (v) { return v && strength(v) === "stated"; }).sort();
    return out;
  }

  var api = {
    audit: audit, STRENGTHS: STRENGTHS, KIND_BY_FORCE: KIND_BY_FORCE,
    build: build, neighbours: neighbours, matrix: matrix, relsTouchingArea: relsTouchingArea,
    topByDegree: topByDegree, sourceUse: sourceUse, classSources: classSources, crossLinks: crossLinks, journeyAreas: journeyAreas, stageSpan: stageSpan, journeyLanes: journeyLanes, OUT_ID: OUT_ID, recSrc: recSrc, recLoc: recLoc, relTitle: relTitle,
    stemQual: stemQual, verbText: verbText, relLabel: relLabel, isCore: isCore, local: local, sourceKind: sourceKind, strength: strength, STAGES: STAGES, stateKey: stateKey
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.EM = api;
})(typeof window !== "undefined" ? window : this);
