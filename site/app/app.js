/* Explorer v6 UI, shared by every instance (ref/, model/): reads window.D (the instance's data.js) through window.EM
 * (model.js); renders hash routes:
 *   #/d/<tab>            domain          #/a/<area>/<tab>   area           #/e/<key>/<tab>   entity
 *   #/s/<query>          search results  #/src/<id>         source record  #/j, #/w          journey, word
 * Query params carried between screens: rel, stage, ar (area), src (source). Any other param (e.g. an old v=) is ignored. */
(function () {
  "use strict";
  var D = window.D, EM = window.EM;
  var TITLE = D.build.title || D.build.instance || "";
  var SRC = new Map((D.sources || []).map(function (s) { return [s.id, s]; }));
  var CARRY = ["rel", "stage", "ar", "src"];
  var TAB_IDS = ["overview", "relations", "fields", "obligations", "lifecycle", "sources"];
  /* Stage list and stage definitions of the ontology (set per render from the model: stated stages, else fallback). */
  var STAGES = EM.STAGES, STAGE_DEF = new Map();
  var KIND_LABEL = { legal: "Legal", guidance: "Guidance", technical: "Technical", business: "Business" }, KIND_ORDER = ["business", "technical", "guidance", "legal", ""];
  var FORCE_SHORT = { regulation: "Law", "supervisory-expectation": "Supervisory", guidance: "Guidance", standard: "Standard", "industry-spec": "Spec",
    "engine-doc": "Product doc", draft: "Draft", ontology: "Reference model", "bank-documentation": "Bank doc" };
  var STRENGTH = EM.STRENGTHS;
  var STRENGTH_LABEL = new Map(STRENGTH);
  var PAGE = 150;
  var theModel = null, searchIdx = null, limits = {}, expanded = new Map(), grown = new Map();
  var R = null, lastPath = "";

  /* ---------- helpers ---------- */
  function $(s, el) { return (el || document).querySelector(s); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function plain(s) {
    return String(s == null ? "" : s).replace(/\\([\[\]()*_#])/g, "$1").replace(/\[((?:[^\[\]]|\[[^\]]*\])*)\]\([^)]*\)/g, "$1")
      .replace(/\*\*([^*]+)\*\*/g, "$1").replace(/(^|\s)\*([^*\s][^*]*)\*/g, "$1$2");
  }
  function rich(s) { return esc(plain(s)).replace(/`([^`]+)`/g, "<code>$1</code>"); }
  function qualHtml(q) {
    if (!q) return "";
    return q.length > 30 ? ' <span class="qual" title="' + esc(q) + '">[' + esc(q.slice(0, 28)) + "…]</span>" : ' <span class="qual">[' + esc(q) + "]</span>";
  }
  function cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
  function plural(n, one, many) { return n.toLocaleString("en") + " " + (n === 1 ? one : (many || one + "s")); }
  function model() { return theModel || (theModel = EM.build(D)); }

  function parse() {
    var h = location.hash.replace(/^#/, "") || "/", qi = h.indexOf("?");
    var p = qi < 0 ? h : h.slice(0, qi), q = qi < 0 ? "" : h.slice(qi + 1);
    return { parts: p.split("/").filter(Boolean).map(decodeURIComponent), params: new URLSearchParams(q) };
  }
  /** Link to parts; carries the filters, then applies `extra` (null removes a key). */
  function link(parts, extra, noCarry) {
    var p = new URLSearchParams();
    if (!noCarry && R) CARRY.forEach(function (k) { var x = R.params.get(k); if (x) p.set(k, x); });
    Object.keys(extra || {}).forEach(function (k) {
      if (extra[k] == null || extra[k] === "") p.delete(k); else p.set(k, extra[k]);
    });
    var qs = p.toString();
    return "#/" + parts.map(encodeURIComponent).join("/") + (qs ? "?" + qs : "");
  }
  function here(extra) {
    var p = new URLSearchParams(R.params);
    p.delete("v");
    Object.keys(extra).forEach(function (k) { if (extra[k] == null || extra[k] === "") p.delete(k); else p.set(k, extra[k]); });
    var qs = p.toString();
    return "#/" + R.parts.map(encodeURIComponent).join("/") + (qs ? "?" + qs : "");
  }
  function go(h) { if (location.hash !== h) location.hash = h; else render(); }

  function areaTag(id) { return '<span class="ar ' + esc(id) + '">' + (id === "other" ? "–" : esc(id)) + "</span>"; }
  function areaName(M, id) { var a = M.areaById.get(id); return a ? a.name : id; }
  function eName(c) { return esc(c.stem) + qualHtml(c.qual); }
  function eLink(c, opts) {
    opts = opts || {};
    var h = link(["e", c.key].concat(opts.tab ? [opts.tab] : []), { from: opts.from || null, via: opts.via || null });
    return '<a class="e" href="' + h + '" data-k="' + esc(c.key) + '">' + esc(c.stem) + "</a>" +
      qualHtml(c.qual) + (opts.tag === false ? "" : " " + areaTag(c.areaId));
  }
  function sKind(id) { return EM.sourceKind(SRC.get(id)); }
  function sJur(id) { var s = SRC.get(id); return (s && s.j) || ""; }
  /** Source type and jurisdiction badge, e.g. "Legal · EU"; title carries the registry force. */
  function kindTag(id) {
    var s = SRC.get(id) || {}, k = sKind(id), j = s.j || "";
    if (!k && !j) return "";
    var fs = FORCE_SHORT[String(s.force || "").replace(/\s*\(.*$/, "")] || KIND_LABEL[k] || "";
    return ' <span class="sk ' + esc(k || "none") + '" title="' + esc([KIND_LABEL[k], s.force, s.issuer].filter(Boolean).join(" · ")) + '">' + esc([fs, j === "INT" ? "Intl" : j].filter(Boolean).join(" · ")) + "</span>";
  }
  /* Quote text, or for a reference-only source (its terms do not allow reproduction) a note with the source's public link. */
  function qt(q, src) {
    if (q) return rich(q);
    var s = SRC.get(src);
    return '<span class="noq">Quote not reproduced (source terms)' + (s && s.url ? ' · <a href="' + esc(s.url) + '" target="_blank" rel="noopener noreferrer">source</a>' : "") + "</span> ";
  }
  function srcLink(id) { return '<a class="src" href="' + link(["src", id]) + '">' + esc(id) + "</a>"; }
  /* ref:provenance (release 0.4): the ontology's own text on how a relation stated without a quote came about, shown in full
     next to the relation it is stated for (its own row: class, property and target). */
  function provHtml(row) {
    return (row.ev || []).filter(function (e) { return e.prov; }).map(function (e) {
      return '<div class="prov"><span class="mute">Provenance:</span> ' + esc(e.prov) + "</div>";
    }).join("");
  }
  function provSuffix(r) { return r.prov && r.prov.length ? " (" + r.prov.join("; ") + ")" : ""; }
  function ev(row) {
    var pv = provHtml(row), rest = (row.ev || []).filter(function (e) { return !e.prov; });
    if (!rest.length) return pv + (row.srcs && row.srcs.length ? row.srcs.map(srcLink).join(" ") : pv ? "" : "–");
    return pv + '<details class="ev"><summary>' + esc(row.srcs.join(" · ")) + " ▸</summary>" + rest.map(function (e) {
      return '<div class="evq">' + qt(e.q, e.src) + '<span class="loc">' + srcLink(e.src) + " · " + esc(e.loc || "") + (e.rec ? " · " + esc(e.rec) : "") + "</span></div>";
    }).join("") + "</details>";
  }

  /* ---------- filters ---------- */
  function F() {
    return { rel: R.params.get("rel") || "", stage: R.params.get("stage") || "", ar: R.params.get("ar") || "", src: R.params.get("src") || "" };
  }
  var classSrcCache = new WeakMap();
  function cSrcs(c) { var s = classSrcCache.get(c); if (!s) { s = EM.classSources(c); classSrcCache.set(c, s); } return s; }
  function passC(c, f, noSrc) {
    if (f.rel && c.relevance !== f.rel) return false;
    if (f.stage && c.stages.indexOf(f.stage) < 0) return false;
    if (f.ar && c.areaId !== f.ar) return false;
    if (!noSrc && f.src && cSrcs(c).indexOf(f.src) < 0) return false;
    return true;
  }
  function passRow(row, f) { return !f.src || (row.srcs || []).indexOf(f.src) >= 0; }
  function passRel(r, f) { return passRow(r, f) && (passC(r.from, f, true) || passC(r.to, f, true)); }
  function anyFilter(f) { return !!(f.rel || f.stage || f.ar || f.src); }

  function fbar(M, scopeClasses, opts) {
    opts = opts || {};
    var f = F();
    function sel(key, label, options) {
      var cur = f[key];
      return '<select data-f="' + key + '" class="' + (cur ? "set" : "") + '" aria-label="' + label + '"><option value="">' + label + "</option>" +
        options.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (o[0] === cur ? " selected" : "") + ">" + esc(o[1]) + "</option>"; }).join("") + "</select>";
    }
    function counts(fn) { var m = new Map(); scopeClasses.forEach(function (c) { fn(c).forEach(function (k) { m.set(k, (m.get(k) || 0) + 1); }); }); return m; }
    var rc = counts(function (c) { return c.relevance ? [c.relevance] : []; });
    var stc = counts(function (c) { return c.stages; });
    var srcc = counts(function (c) { return cSrcs(c); });
    var h = '<div class="fbar' + (anyFilter(f) ? " fopen" : "") + '"><button class="fbtn" data-act="fopen" type="button">Filter' + (anyFilter(f) ? " ●" : "") + ' ▾</button><span class="fsel"><span class="mute">Filter</span>';
    h += sel("rel", "Relevance", ["core", "supporting", "context"].filter(function (k) { return rc.has(k); }).map(function (k) { return [k, k + " " + rc.get(k)]; }));
    h += sel("stage", "Stage", Array.from(stc.entries()).sort(function (a, b) { return b[1] - a[1]; }).map(function (e) { return [e[0], e[0] + " " + e[1]]; }));
    if (!opts.noArea) h += sel("ar", "Area", M.areas.map(function (a) { return [a.id, (a.id === "other" ? "Other" : a.id + " " + a.name)]; }));
    h += sel("src", "Source", Array.from(srcc.entries()).sort(function (a, b) { return b[1] - a[1] || a[0].localeCompare(b[0]); }).map(function (e) { return [e[0], e[0] + " " + e[1]]; }));
    if (anyFilter(f)) h += '<a href="' + here({ rel: null, stage: null, ar: null, src: null }) + '">Clear</a>';
    return h + "</span></div>";
  }

  /* ---------- shell pieces ---------- */
  function crumb(items) {
    return '<nav class="crumb">' + items.map(function (it, i) {
      return i === items.length - 1 ? "<b>" + it[0] + "</b>" : '<a href="' + it[1] + '">' + it[0] + "</a>";
    }).join("<span>›</span>") + "</nav>";
  }
  function tabs(base, counts, active) {
    var labels = { overview: "Overview", relations: "Relations", fields: "Fields", obligations: "Obligations", sources: "Sources", lifecycle: "Lifecycle" };
    return '<nav class="tabs" role="tablist">' + TAB_IDS.map(function (t) {
      var n = counts[t];
      if (t !== "overview" && n === 0) return '<span class="tab off">' + labels[t] + " <small>–</small></span>";
      return '<a role="tab" class="tab' + (t === active ? " on" : "") + '" href="' + link(base.concat([t])) + '">' + labels[t] +
        (n == null ? "" : " <small>" + n.toLocaleString("en") + "</small>") + "</a>";
    }).join("") + "</nav>";
  }
  function pageRows(key, rows, fn) {
    var lim = limits[key] || PAGE, out = rows.slice(0, lim).map(fn).join("");
    var more = rows.length > lim ? '<button class="more" data-act="more" data-key="' + esc(key) + '">Show ' + Math.min(PAGE, rows.length - lim) + " more of " + (rows.length - lim).toLocaleString("en") + "</button>" : "";
    return { rows: out, more: more };
  }
  function fsHead(title) {
    return '<div class="k2">' + title + '<button class="fsb" data-act="fs" type="button">⤢ Full screen</button></div>';
  }

  /* ---------- shared tables ---------- */
  function relTable(key, rows) {
    if (!rows.length) return '<p class="empty">–</p>';
    var p = pageRows(key, rows, function (r) {
      return '<tr><td data-l="">' + eLink(r.from) + '</td><td data-l="relation">' + esc(r.verb) + (r.card ? ' <span class="mute">' + esc(r.card) + "</span>" : "") +
        '</td><td data-l="">' + eLink(r.to) + '</td><td data-l="source">' + ev(r) + "</td></tr>";
    });
    return '<table class="t rsp"><tr><th>subject</th><th>relation</th><th>object</th><th>source</th></tr>' + p.rows + "</table>" + p.more;
  }
  function fieldTable(key, rows, withClass) {
    if (!rows.length) return '<p class="empty">–</p>';
    var p = pageRows(key, rows, function (f) {
      return "<tr>" + (withClass ? '<td data-l="">' + eLink(f.cls) + "</td>" : "") + '<td data-l=""><span class="mono">' + esc(f.name) + '</span></td><td data-l="type" class="mute">' +
        esc(f.type) + (f.card ? " · " + esc(f.card) : "") + '</td><td data-l="">' + rich(f.desc) + '</td><td data-l="source">' + ev(f) + "</td></tr>";
    });
    return '<table class="t rsp"><tr>' + (withClass ? "<th>class</th>" : "") + "<th>field</th><th>type</th><th>stated description</th><th>source</th></tr>" + p.rows + "</table>" + p.more;
  }
  function lifecycleByClass(key, classes) {
    var rows = classes.filter(function (c) { return c.states.length; }).sort(function (a, b) { return b.trans.length - a.trans.length || b.states.length - a.states.length || a.label.localeCompare(b.label); });
    if (!rows.length) return '<p class="empty">–</p>';
    var p = pageRows(key, rows, function (c) {
      return '<tr><td data-l="">' + eLink(c, { tab: "lifecycle" }) + '</td><td class="num" data-l="states">' + c.states.length + '</td><td class="num" data-l="transitions">' + (c.trans.length || "") + '</td><td data-l="">' + c.states.map(function (s) { return esc(s.name); }).join(" · ") + "</td></tr>";
    });
    return '<table class="t rsp"><tr><th>class</th><th class="num">states</th><th class="num">transitions</th><th>state names</th></tr>' + p.rows + "</table>" + p.more;
  }
  function sourcesTable(key, classes, f) {
    var m = new Map();
    function add(id, kind) { if (!id) return; var x = m.get(id); if (!x) { x = { id: id, cls: new Set(), defs: 0, fields: 0, rels: 0, states: 0 }; m.set(id, x); } return x; }
    classes.forEach(function (c) {
      cSrcs(c).forEach(function (id) { add(id).cls.add(c); });
      if (c.defSrc) add(c.defSrc).defs++;
      c.fields.forEach(function (x) { x.srcs.forEach(function (id) { add(id).fields++; }); });
      c.states.forEach(function (x) { x.srcs.forEach(function (id) { add(id).states++; }); });
    });
    var relSet = new Set(); classes.forEach(function (c) { c.rels.forEach(function (r) { relSet.add(r); }); });
    relSet.forEach(function (r) { r.srcs.forEach(function (id) { add(id).rels++; }); });
    var rows = Array.from(m.values()).filter(function (x) { return !f.src || x.id === f.src; }).sort(function (a, b) { return b.cls.size - a.cls.size || a.id.localeCompare(b.id); });
    if (!rows.length) return '<p class="empty">–</p>';
    var p = pageRows(key, rows, function (x) {
      var s = SRC.get(x.id) || {};
      return '<tr><td data-l="">' + srcLink(x.id) + kindTag(x.id) + '</td><td data-l="">' + esc(s.title || "") + '</td><td data-l="" class="mute">' + esc([s.issuer, s.version, s.date].filter(Boolean).join(" · ")) +
        '</td><td class="num" data-l="classes">' + x.cls.size + '</td><td data-l="" class="mute">' + [x.defs ? plural(x.defs, "definition") : "", x.fields ? plural(x.fields, "field") : "", x.rels ? plural(x.rels, "relation") : "", x.states ? plural(x.states, "state") : ""].filter(Boolean).join(" · ") + "</td></tr>";
    });
    return '<table class="t rsp"><tr><th>source</th><th>title</th><th>issuer · version · date</th><th class="num">classes</th><th>stated rows</th></tr>' + p.rows + "</table>" + p.more;
  }
  function sourceCount(classes) {
    var s = new Set();
    classes.forEach(function (c) { cSrcs(c).forEach(function (id) { s.add(id); }); });
    return s.size;
  }

  /* ---------- graphs ---------- */
  var AC = { A1: "#3A6EA5", A2: "#B5478A", A3: "#2E8B57", A4: "#7B4FA0", A5: "#C0504D", A6: "#1F8FA8", A7: "#8C6A2C", A8: "#55657F", A9: "#6B8E23", other: "#7C8592" };
  /** Shown name on one line up to 26 characters, else on two lines: name and [qualifier] when the name fits one line,
   *  else split at the space nearest the middle. */
  function wrapLabel(label) {
    if (label.length <= 26) return [label];
    var q = label.lastIndexOf(" [");
    if (q > 0 && q <= 30) return [label.slice(0, q), label.slice(q + 1)];
    var mid = label.length / 2, best = -1;
    for (var i = 1; i < label.length - 1; i++) if (label[i] === " " && (best < 0 || Math.abs(i - mid) < Math.abs(best - mid))) best = i;
    return best < 0 ? [label] : [label.slice(0, best), label.slice(best + 1)];
  }
  function nodeW(label) { return 18 + Math.max.apply(null, wrapLabel(label).map(function (l) { return l.length; })) * 6.7; }
  function nodeH(label, center) { return (center ? 34 : 28) + (wrapLabel(label).length > 1 ? 13 : 0); }
  function clip(ax, ay, bx, by, hw, hh) {
    var dx = bx - ax, dy = by - ay;
    if (!dx && !dy) return [ax, ay];
    var s = Math.min(dx ? hw / Math.abs(dx) : Infinity, dy ? hh / Math.abs(dy) : Infinity);
    return [ax + dx * s, ay + dy * s];
  }
  /** nodes: {cls,x,y,center,tint,grow}; edges: {a,b,label,fwd,back} (fwd = a→b stated, back = b→a stated). */
  function svgGraph(W, H, nodes, edges, uid) {
    var out = '<svg class="g" viewBox="0 0 ' + W + " " + H + '" role="img"><defs>' +
      '<marker id="me' + uid + '" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="#5E6778"/></marker></defs>';
    nodes.forEach(function (n) { n.w = nodeW(n.cls.shown) + (n.center ? 10 : 0); n.h = nodeH(n.cls.shown, n.center); });
    var lines = "", labels = "";
    nodes.forEach(function (n, i) { n.i = i; });
    edges.forEach(function (e) {
      var a = e.a, b = e.b, p1 = clip(a.x, a.y, b.x, b.y, a.w / 2 + 2, a.h / 2 + 2), p2 = clip(b.x, b.y, a.x, a.y, b.w / 2 + 2, b.h / 2 + 2);
      lines += '<g class="ge" data-a="' + e.a.i + '" data-b="' + e.b.i + '" data-t="' + (e.t == null ? 0.5 : e.t) + '"><line x1="' + p1[0].toFixed(1) + '" y1="' + p1[1].toFixed(1) + '" x2="' + p2[0].toFixed(1) + '" y2="' + p2[1].toFixed(1) + '"' +
        (e.fwd ? ' marker-end="url(#me' + uid + ')"' : "") + (e.back ? ' marker-start="url(#me' + uid + ')"' : "") + ' stroke="' + (e.weak ? "#B5BFCE" : "#8E99AD") + '" stroke-width="1.3"/>' +
        (e.title ? '<line x1="' + p1[0].toFixed(1) + '" y1="' + p1[1].toFixed(1) + '" x2="' + p2[0].toFixed(1) + '" y2="' + p2[1].toFixed(1) + '" stroke="transparent" stroke-width="10"><title>' + esc(e.title) + "</title></line>" : "") + "</g>";
      if (e.label) {
        var t = e.t == null ? 0.5 : e.t, mx = p1[0] + (p2[0] - p1[0]) * t, my = p1[1] + (p2[1] - p1[1]) * t;
        labels += '<text class="gl" data-a="' + e.a.i + '" data-b="' + e.b.i + '" x="' + mx.toFixed(1) + '" y="' + (my + 4).toFixed(1) + '" text-anchor="middle">' + esc(e.label) + "</text>";
      }
    });
    out += "<g>" + lines + "</g>" + labels;
    nodes.forEach(function (n) {
      var c = n.cls, x = n.x - n.w / 2, y = n.y - n.h / 2, col = AC[c.areaId] || AC.other;
      var lines2 = wrapLabel(c.shown);
      out += '<a href="' + link(["e", c.key]) + '" data-k="' + esc(c.key) + '" data-i="' + n.i + '" data-x="' + n.x.toFixed(1) + '" data-y="' + n.y.toFixed(1) + '" data-w="' + n.w.toFixed(1) + '" data-h="' + n.h + '"><title>' + esc(c.shown) + " · " + esc(c.areaId) + "</title>" +
        '<rect x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + n.w.toFixed(1) + '" height="' + n.h + '" rx="7" fill="' + (n.center ? "#1B2A47" : n.tint ? "#EEF3FA" : "#fff") + '" stroke="' + col + '" stroke-width="' + (n.center ? 0 : 1.6) + '"' + (n.dash ? ' stroke-dasharray="5 3"' : "") + '/>' +
        '<text class="nl" x="' + n.x.toFixed(1) + '" y="' + (n.y + 4 - (lines2.length - 1) * 6.5).toFixed(1) + '" text-anchor="middle"' + (n.center ? ' style="fill:#fff;font-size:13px;font-weight:700"' : "") + ">" +
        lines2.map(function (l, li) { return '<tspan x="' + n.x.toFixed(1) + '"' + (li ? ' dy="13"' : "") + ">" + esc(l) + "</tspan>"; }).join("") + "</text></a>";
      if (n.grow) {
        var gx = x + n.w - 2, gy = y + 2;
        out += '<g class="grow" data-act="grow" data-k="' + esc(c.key) + '"><title>' + (n.grown ? "Collapse" : "Add its neighbours") + '</title><circle cx="' + gx.toFixed(1) + '" cy="' + gy.toFixed(1) + '" r="9" fill="#1B2A47"/><text x="' + gx.toFixed(1) + '" y="' + (gy + 4.5).toFixed(1) + '" text-anchor="middle" fill="#fff" font-size="13" font-weight="700">' + (n.grown ? "−" : "+") + "</text></g>";
      }
    });
    return out + "</svg>";
  }
  function relLabel(verbs, n) { return verbs[0] + (n > 1 ? " +" + (n - 1) : ""); }

  function entityGraph(c) {
    var ns = EM.neighbours(c), show = ns.slice(0, 12), g = grown.get(c.key) || new Set();
    var big = g.size > 0, W = big ? 900 : 600, H = big ? 680 : 440, cx = W / 2, cy = H / 2;
    var rx = big ? 230 : 205, ry = big ? 175 : 160;
    var center = { cls: c, x: cx, y: cy, center: true }, nodes = [center], edges = [], at = new Map([[c, center]]);
    show.forEach(function (n, i) {
      var ang = -Math.PI / 2 + i * 2 * Math.PI / show.length;
      var nd = { cls: n.cls, x: cx + rx * Math.cos(ang), y: cy + ry * Math.sin(ang), ang: ang, grow: true, grown: g.has(n.cls.key) };
      nodes.push(nd); at.set(n.cls, nd);
      edges.push({ a: center, b: nd, t: 0.62, title: [n.out.length ? c.shown + " → " + n.cls.shown + ": " + n.outT.join(", ") : "", n.inn.length ? n.cls.shown + " → " + c.shown + ": " + n.innT.join(", ") : ""].filter(Boolean).join("\n"), fwd: n.out.length > 0, back: n.inn.length > 0, label: relLabel(n.out.length ? n.out : n.inn, n.n) });
    });
    nodes.slice(1).forEach(function (nd) {
      if (!nd.grown) return;
      var added = 0, n2 = EM.neighbours(nd.cls).filter(function (x) { return x.cls !== c; });
      n2.forEach(function (x) {
        var tgt = at.get(x.cls);
        if (!tgt) {
          if (added >= 6) return;
          var k = added - 2.5, a = nd.ang + k * 0.15;
          tgt = { cls: x.cls, x: cx + (rx + 150) * Math.cos(a), y: cy + (ry + 150) * Math.sin(a), tint: true };
          nodes.push(tgt); at.set(x.cls, tgt); added++;
        }
        if (tgt === center) return;
        edges.push({ a: nd, b: tgt, fwd: x.out.length > 0, back: x.inn.length > 0, label: tgt.tint ? relLabel(x.out.length ? x.out : x.inn, x.n) : "", weak: !tgt.tint });
      });
    });
    var more = ns.length - show.length;
    return svgGraph(W, H, nodes, edges, "e") + (more > 0 ? '<div class="gmore">' + plural(more, "more neighbour") + ' in <a href="' + link(["e", c.key, "relations"]) + '">Relations</a></div>' : "");
  }

  function areaGraph(M, area, f) {
    var top = EM.topByDegree(area.classes.filter(function (c) { return passC(c, f); }), 10);
    if (top.length < 2) return '<p class="empty">–</p>';
    var W = 860, H = 500, cx = W / 2, cy = H / 2, rx = 320, ry = 190, set = new Set(top), nodes = [], at = new Map();
    top.forEach(function (c, i) {
      var ang = -Math.PI / 2 + i * 2 * Math.PI / top.length, nd = { cls: c, x: cx + rx * Math.cos(ang), y: cy + ry * Math.sin(ang) };
      nodes.push(nd); at.set(c, nd);
    });
    var pairs = new Map();
    top.forEach(function (c) {
      c.rels.forEach(function (r) {
        if (!set.has(r.from) || !set.has(r.to) || r.from === r.to) return;
        var a = r.from.label < r.to.label ? r.from : r.to, b = a === r.from ? r.to : r.from, k = a.key + "|" + b.key;
        var e = pairs.get(k); if (!e) { e = { a: at.get(a), b: at.get(b), ab: [], ba: [], abT: [], baT: [], seen: new Set() }; pairs.set(k, e); }
        if (e.seen.has(r)) return; e.seen.add(r);
        (r.from === a ? e.ab : e.ba).push(r.verb); (r.from === a ? e.abT : e.baT).push(r.verb + provSuffix(r));
      });
    });
    var edges = Array.from(pairs.values()).map(function (e) {
      var v = e.ab.length ? e.ab : e.ba;
      return { a: e.a, b: e.b, title: [e.a.cls.shown + " → " + e.b.cls.shown + ": " + e.abT.join(", "), e.ba.length ? e.b.cls.shown + " → " + e.a.cls.shown + ": " + e.baT.join(", ") : ""].filter(function (x) { return x && !/: $/.test(x); }).join("\n"), fwd: e.ab.length > 0, back: e.ba.length > 0, label: pairs.size <= 9 ? relLabel(v, e.ab.length + e.ba.length) : "" };
    });
    return svgGraph(W, H, nodes, edges, "a");
  }

  /* ---------- views ---------- */
  function viewDomain(M, tab) {
    var f = F(), cls = M.classes.filter(function (c) { return passC(c, f); });
    var fa = R.params.get("fa"), ta = R.params.get("ta");
    var rels = M.rels.filter(function (r) { return passRel(r, f) && (!fa || r.from.areaId === fa) && (!ta || r.to.areaId === ta); });
    var fields = M.fields.filter(function (x) { return passC(x.cls, f, true) && passRow(x, f); });
    var obls = M.obls.filter(function (o) { return passC(o.cls, f, true) && passRow(o, f); });
    var counts = { relations: rels.length, fields: fields.length, obligations: obls.length, sources: sourceCount(cls), lifecycle: cls.filter(function (c) { return c.states.length; }).length };
    var h = crumb([["Domain"]]) + tabs(["d"], counts, tab) + fbar(M, M.classes) + '<div class="main">';
    if (tab === "overview") {
      h += '<a class="jentry" href="' + link(["j"]) + '"><b>Journey</b> ' + STAGES.map(cap).join(" → ") + " ›</a>";
      h += '<div class="dom"><div><div class="k2">Areas · ' + plural(cls.length, "class", "classes") + " · " + plural(rels.length, "relation") + " · " + plural(fields.length, "field") + '</div><div class="tiles">';
      M.areas.forEach(function (a) {
        var ac = a.classes.filter(function (c) { return passC(c, f); });
        if (f.ar && a.id !== f.ar) return;
        var core = ac.filter(function (c) { return EM.isCore(c); }).length;
        h += '<div class="tile" style="border-top-color:' + (AC[a.id] || AC.other) + '"><a class="n" href="' + link(["a", a.id]) + '">' + areaTag(a.id) + " " + esc(a.name) + "</a>" +
          '<div class="c"><b>' + ac.length + "</b> classes" + (core ? " · " + core + " core" : "") + '</div><div class="x">' +
          EM.topByDegree(ac, 3).map(function (c) { return eLink(c, { tag: false }); }).join(" · ") + "</div></div>";
      });
      if (M.outArea && !f.ar) {
        var oa = M.outArea, oc = oa.classes.filter(function (c) { return passC(c, f); });
        h += '<div class="tile" style="border-top-color:' + (AC.other) + '"><a class="n" href="' + link(["a", oa.id]) + '">' + areaTag(oa.id) + " " + esc(oa.name) + "</a>" +
          '<div class="c"><b>' + oc.length + "</b> classes</div></div>";
      }
      h += '</div></div><div class="fsw">' + fsHead("Relations between areas (row → column)") + matrixHtml(M, rels) + "</div></div>";
    } else if (tab === "relations") {
      if (fa || ta) h += '<p><span class="chip">' + (fa ? esc(fa) : "any") + " → " + (ta ? esc(ta) : "any") + ' <button data-href="' + here({ fa: null, ta: null }) + '" aria-label="Clear">✕</button></span></p>';
      h += relTable("d-rel", rels);
    } else if (tab === "fields") h += fieldTable("d-fld", fields, true);
    else if (tab === "sources") h += sourcesTable("d-src", cls, f);
    else if (tab === "obligations") h += oblView("d-obl", obls, true);
    else if (tab === "lifecycle") h += lifecycleByClass("d-lc", cls);
    return h + "</div>";
  }

  function matrixHtml(M, rels) {
    var ids = M.areas.map(function (a) { return a.id; }), idx = new Map(ids.map(function (id, i) { return [id, i]; }));
    var cells = ids.map(function () { return ids.map(function () { return 0; }); }), max = 1;
    rels.forEach(function (r) { var v = ++cells[idx.get(r.from.areaId)][idx.get(r.to.areaId)]; if (v > max) max = v; });
    var names = new Map(M.areas.map(function (a) { return [a.id, a.name]; })), nm = function (id) { return names.get(id) || id; };
    var h = '<div class="mxw"><table class="mx"><tr><th></th>' + ids.map(function (id) { return '<th title="' + esc(nm(id)) + '">' + areaTag(id) + "</th>"; }).join("") + "</tr>";
    ids.forEach(function (a, i) {
      h += '<tr><th class="mxr"><a href="' + link(["a", a]) + '">' + areaTag(a) + " " + esc(nm(a)) + "</a></th>";
      ids.forEach(function (b, j) {
        var v = cells[i][j], t = Math.sqrt(v / max), bg = v ? "rgba(27,42,71," + (0.06 + 0.85 * t).toFixed(2) + ")" : "#F6F7FA", col = t > 0.45 ? "#fff" : "#1B2A47";
        h += '<td style="background:' + bg + ";color:" + col + '"><a href="' + link(["d", "relations"], { fa: a, ta: b }) + '" title="' + nm(a) + " → " + nm(b) + ": " + plural(v, "relation") + '">' + v + "</a></td>";
      });
      h += "</tr>";
    });
    return h + '</table></div><div class="mute" style="font-size:12.5px;margin-top:6px">Diagonal = relations inside an area · ' + plural(rels.length, "relation") + " in total</div>";
  }

  function viewArea(M, id, tab) {
    var a = M.areaById.get(id);
    if (!a) return crumb([["Domain", link(["d"])], [esc(id)]]) + '<div class="main"><p class="empty">No area ' + esc(id) + " in " + esc(TITLE) + ".</p></div>";
    var f = F(); f.ar = "";
    var cls = a.classes.filter(function (c) { return passC(c, f); });
    var w = R.params.get("w");
    var rels = EM.relsTouchingArea(M, id).filter(function (r) { return passRel(r, f) && (!w || r.from.areaId === w || r.to.areaId === w); });
    var outA = id === EM.OUT_ID;
    var fields = (outA ? M.fieldsAll : M.fields).filter(function (x) { return x.cls.areaId === id && passC(x.cls, f, true) && passRow(x, f); });
    var obls = (outA ? M.oblsAll : M.obls).filter(function (o) { return o.cls.areaId === id && passC(o.cls, f, true) && passRow(o, f); });
    var counts = { relations: rels.length, fields: fields.length, obligations: obls.length, sources: sourceCount(cls), lifecycle: cls.filter(function (c) { return c.states.length; }).length };
    var h = crumb([["Domain", link(["d"])], [areaTag(id) + " " + esc(a.name)]]) + tabs(["a", id], counts, tab) + fbar(M, a.classes, { noArea: true }) + '<div class="main">';
    if (tab === "overview") {
      var all = R.params.get("all") === "1", list = EM.topByDegree(cls, all ? cls.length : 12);
      var names = new Set(cls.map(function (c) { return c.stem.toLowerCase(); })).size;
      h += '<div class="area"><div class="fsw">' + fsHead("Most connected concepts") + areaGraph(M, a, f) + "</div><div>" +
        '<div class="k2">' + plural(cls.length, "class", "classes") + " · " + plural(names, "name") + "</div>" +
        '<table class="t"><tr><th>concept</th><th class="num">relations</th><th class="num">fields</th></tr>' + list.map(function (c) {
          return "<tr><td>" + eLink(c, { tag: false }) + (c.variants ? ' <a class="mute" href="' + link(["s", c.stem]) + '">· ' + plural(c.variants + 1, "variant") + "</a>" : "") +
            '</td><td class="num">' + c.degree + '</td><td class="num">' + c.fields.length + "</td></tr>";
        }).join("") + (!all && cls.length > list.length ? '<tr><td colspan="3"><a href="' + here({ all: "1" }) + '">All ' + cls.length + " classes ›</a></td></tr>" : "") + "</table>";
      var port = new Map();
      EM.relsTouchingArea(M, id).filter(function (r) { return passRel(r, f); }).forEach(function (r) {
        var o = r.from.areaId === id ? r.to.areaId : r.from.areaId; if (o === id) return; port.set(o, (port.get(o) || 0) + 1);
      });
      h += '<div class="k2">Relations to other areas</div><div class="ports">' + Array.from(port.entries()).sort(function (x, y) { return y[1] - x[1]; }).map(function (e) {
        return '<a href="' + link(["a", id, "relations"], { w: e[0] }) + '" title="' + esc(areaName(M, e[0])) + '">' + areaTag(e[0]) + " " + (e[0] === "other" ? "Other " : "") + e[1] + "</a>";
      }).join("") + "</div></div></div>" + dotGrid(M, id, "");
    } else if (tab === "relations") {
      if (w) h += '<p><span class="chip">' + esc(id) + " ↔ " + esc(w) + ' <button data-href="' + here({ w: null }) + '" aria-label="Clear">✕</button></span></p>';
      h += relTable("a-rel-" + id, rels);
    } else if (tab === "fields") h += fieldTable("a-fld-" + id, fields, true);
    else if (tab === "sources") h += sourcesTable("a-src-" + id, cls, f);
    else if (tab === "obligations") h += oblView("a-obl-" + id, obls, true);
    else if (tab === "lifecycle") h += lifecycleByClass("a-lc-" + id, cls);
    return h + "</div>";
  }

  function pushHistory(M, c) {
    var key = "v6hist-" + D.build.instance, list = [];
    try { list = JSON.parse(sessionStorage.getItem(key) || "[]"); } catch (e) { list = []; }
    var cur = { k: c.key, l: c.shown, via: R.params.get("via") || "" };
    if (!list.length || list[list.length - 1].k !== cur.k) list.push(cur);
    list = list.slice(-12);
    try { sessionStorage.setItem(key, JSON.stringify(list)); } catch (e) { /* private mode: history menu stays empty */ }
    return list;
  }

  function viewEntity(M, key, tab) {
    var c = M.byKey.get(key);
    if (!c) return crumb([["Domain", link(["d"])], [esc(key)]]) + '<div class="main"><p class="empty">No class ' + esc(key) + " in " + esc(TITLE) + '. <a href="' + link(["s", key]) + '">Search ›</a></p></div>';
    var hist = pushHistory(M, c), f = F(), ns = EM.neighbours(c);
    var nsF = ns.filter(function (n) {
      return passC(n.cls, f, true) && (!f.src || c.rels.some(function (r) { return (r.from === n.cls || r.to === n.cls) && r.srcs.indexOf(f.src) >= 0; }));
    });
    var relsF = c.rels.filter(function (r) { var o = r.from === c ? r.to : r.from; return passRow(r, f) && passC(o, f, true); });
    var fieldsF = c.fields.filter(function (x) { return passRow(x, f); });
    var statesF = c.states.filter(function (x) { return passRow(x, f); });
    var oblsF = c.obls.filter(function (x) { return passRow(x, f); });
    var srcs = EM.classSources(c).filter(function (id) { return !f.src || id === f.src; });
    var a = M.areaById.get(c.areaId);
    var h = crumb([["Domain", link(["d"])], [areaTag(c.areaId) + " " + esc(a ? a.name : c.areaId), link(["a", c.areaId])], [eName(c)]]);
    var from = R.params.get("from"), via = R.params.get("via"), fc = from && M.byKey.get(from);
    h += '<div class="came">' + (fc ? "from " + eLink(fc, { tag: false }) + (via ? " · " + esc(via) : "") + ' · <button class="linkbtn" data-act="back" type="button">← back</button>' : "") +
      (hist.length > 1 ? ' <button class="linkbtn" data-act="hist" type="button">History ▾</button><div id="hmenu" class="menu hist" hidden>' + hist.slice().reverse().map(function (x, i) {
        return '<a class="r' + (i === 0 ? " on" : "") + '" href="' + link(["e", x.k]) + '">' + (x.via ? '<span class="mute">' + esc(x.via) + " → </span>" : "") + esc(x.l) + "</a>";
      }).join("") + "</div>" : "") + "</div>";
    var rep_ = c.deprecated && M.replacement(c);
    h += '<div class="ehead"><h2>' + eName(c) + " " + areaTag(c.areaId) + (c.kind ? '<span class="tag">Kind: ' + esc(c.kind) + "</span>" : "") + (c.relevance ? '<span class="tag">Relevance: ' + esc(c.relevance) + "</span>" : "") +
      (c.stages.length ? '<span class="tag">Stage: ' + esc(c.stages.join(" · ")) + "</span>" : "") + "</h2>";
    if (c.fsn && c.fsn !== c.stem) h += '<p class="mute">Full name: ' + esc(c.fsn) + "</p>";
    if (c.deprecated) h += '<p class="mute">Merged' + (rep_ ? " into " + eLink(rep_, { tag: false }) : "") + ".</p>";
    var outs = ns.filter(function (n) { return n.out.length; }).slice(0, 4);
    if (outs.length) h += '<p class="lead">' + outs.map(function (n, i) { return (i ? "" : esc(c.stem) + " ") + "<b>" + esc(n.out[0]) + "</b> " + eLink(n.cls, { tag: false, from: c.key, via: n.out[0] }); }).join(" · ") + "</p>";
    else if (ns.length) h += '<p class="lead">' + ns.slice(0, 4).map(function (n) { return eLink(n.cls, { tag: false, from: c.key, via: n.inn[0] }) + " <b>" + esc(n.inn[0]) + "</b> " + esc(c.stem); }).join(" · ") + "</p>";
    if (c.def) {
      var s = SRC.get(c.defSrc);
      h += '<div class="def">' + rich(c.def) + (c.defSrc ? '<span class="by">Definition from ' + srcLink(c.defSrc) + kindTag(c.defSrc) + (s ? " " + esc(s.title) : "") + (c.defLoc ? " · " + esc(c.defLoc) : "") + (c.defRec ? " · record " + esc(c.defRec) : "") + "</span>" : "") + "</div>";
    }
    h += "</div>";
    var counts = { relations: relsF.length, fields: fieldsF.length, obligations: oblsF.length, sources: srcs.length, lifecycle: statesF.length + c.trans.length || (c.notStates.length ? null : 0) };
    h += tabs(["e", c.key], counts, tab) + fbar(M, ns.map(function (n) { return n.cls; })) + '<div class="main">';
    if (tab === "overview") h += entityOverview(M, c, ns, nsF);
    else if (tab === "relations") h += entityRelations(M, c, nsF, relsF);
    else if (tab === "fields") h += fieldTable("e-fld-" + c.key, fieldsF, false);
    else if (tab === "sources") h += entitySources(c, srcs);
    else if (tab === "obligations") h += oblView("e-obl-" + c.key, oblsF, false);
    else if (tab === "lifecycle") h += entityLifecycle(c, statesF);
    return h + "</div>";
  }

  /* Values of an other property (class annotation or transition node). A node value reads as its label or record id
     (linked to the source when the id names one); the node's other literal fields (quote, reason, term) are listed
     under it, one line per value. */
  function fieldName(k) { return cap(k.replace(/_+/g, " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase()); }
  function propVals(M, values) {
    var det = [];
    var vals = values.map(function (v) {
      var o = M.byIri.get(v), r = !o && M.annValue(v);
      if (o) return eLink(o);
      if (!r) return esc(v);
      var h = r.src ? '<a class="src" href="' + link(["src", r.src]) + '" title="' + esc(v) + '">' + esc(r.text) + "</a>"
        : '<span' + (r.readable ? "" : ' class="mono"') + ' title="' + esc(v) + '">' + esc(r.text) + "</span>";
      if (r.fields.length) det.push('<div class="evq"><b>' + esc(r.text) + "</b> · " + r.fields.map(function (f) { return esc(fieldName(f[0])) + ": " + rich(f[1]); }).join(" · ") + "</div>");
      return h;
    });
    return vals.join(" · ") + (det.length ? '<details class="ev"><summary>' + plural(det.length, "detail") + " ▸</summary>" + det.join("") + "</details>" : "");
  }

  function entityOverview(M, c, ns, nsF) {
    function list(arr) { return arr.length ? arr.map(function (iri) { var x = M.byIri.get(iri); return x ? eLink(x) : '<span class="mono">' + esc(iri) + "</span>"; }).join(" · ") : "–"; }
    var rows = [["Area", areaTag(c.areaId) + " " + esc(areaName(M, c.areaId))], ["Superclass", list(c.supers)], ["Subclasses", list(c.subs)]];
    if (c.scope) rows.splice(1, 0, ["Scope", esc(c.scopeReason || c.scope)]);
    rows.push(["Neighbours", nsF.length ? nsF.length + " · " + nsF.slice(0, 8).map(function (n) { return eLink(n.cls, { tag: false, from: c.key, via: n.out[0] || n.inn[0] }); }).join(" · ") +
      (nsF.length > 8 ? ' · <a href="' + link(["e", c.key, "relations"]) + '">all ' + nsF.length + " ›</a>" : "") : "–"]);
    rows.push(["Fields", c.fields.length ? c.fields.length + ' · <span class="mono">' + c.fields.slice(0, 4).map(function (x) { return esc(x.name); }).join(" · ") + "</span>" +
      (c.fields.length > 4 ? ' · <a href="' + link(["e", c.key, "fields"]) + '">all ' + c.fields.length + " ›</a>" : "") : "–"]);
    rows.push(["Sources", EM.classSources(c).map(function (id) { return srcLink(id) + kindTag(id); }).join(" · ") || "–"]);
    if (c.obls.length) {
      var by = new Map(), kd = new Map();
      c.obls.forEach(function (o) { by.set(o.strength, (by.get(o.strength) || 0) + 1); var k = oblKind(o) || "none"; kd.set(k, (kd.get(k) || 0) + 1); });
      rows.push(["Obligations", STRENGTH.filter(function (x) { return by.get(x[0]); }).map(function (x) { return '<a href="' + link(["e", c.key, "obligations"], { vb: x[0] }) + '"><span class="vb ' + x[0] + '">' + esc(x[1]) + "</span> " + by.get(x[0]) + "</a>"; }).join(" ") +
        ' <span class="mute">· ' + ["legal", "guidance", "technical", "business"].filter(function (k) { return kd.get(k); }).map(function (k) { return '<a href="' + link(["e", c.key, "obligations"], { sk: k }) + '">' + KIND_LABEL[k] + " " + kd.get(k) + "</a>"; }).join(" · ") + "</span>"]);
    } else rows.push(["Obligations", "–"]);
    rows.push(["Lifecycle", c.states.length ? plural(c.states.length, "state") + (c.trans.length ? " · " + plural(c.trans.length, "transition") : "") + " · " + c.states.map(function (s) { return esc(s.name); }).join(" · ") : "–"]);
    if (c.variants) {
      var same = M.classes.filter(function (x) { return x !== c && x.stem.toLowerCase() === c.stem.toLowerCase(); });
      rows.push(["Same name", same.slice(0, 8).map(function (x) { return eLink(x); }).join(" · ") + ' · <a href="' + link(["w", c.stem]) + '">all ' + (same.length + 1) + " meanings side by side ›</a>"]);
    }
    if (c.scopeNote) rows.push(["Scope note", rich(c.scopeNote)]);
    if (c.editorialNote) rows.push(["Editorial note", "<details><summary>" + rich(c.editorialNote.slice(0, 110)) + (c.editorialNote.length > 110 ? "…" : "") + "</summary>" + rich(c.editorialNote) + "</details>"]);
    if (c.note) rows.push(["Note", rich(c.note)]);
    /* The same concept in the other instance(s): stated skos:closeMatch, else the same name (build: xlink). */
    EM.crossLinks(D, c).forEach(function (x) {
      rows.push(["In the " + esc(x.name.charAt(0).toLowerCase() + x.name.slice(1)), x.list.length ? x.list.map(function (t) {
        return '<a class="xl" href="' + esc(x.href) + "#/e/" + encodeURIComponent(t.key) + '" title="' + esc(x.title + (t.how === "closeMatch" ? " · skos:closeMatch" : "")) + '">' + esc(t.label) + "</a>";
      }).join(" · ") : "–"]);
    });
    var other = M.otherProps(c).map(function (x) { return [esc(x[1]), propVals(M, x[2])]; });
    return '<div class="ov"><div><table class="t meta">' + rows.map(function (r) { return "<tr><td>" + r[0] + "</td><td>" + r[1] + "</td></tr>"; }).join("") + "</table>" +
      (other.length ? '<div class="k2">Other properties</div><table class="t meta oth">' + other.map(function (r) { return "<tr><td>" + r[0] + "</td><td>" + r[1] + "</td></tr>"; }).join("") + "</table>" : "") + "</div>" +
      '<div class="fsw">' + fsHead("Neighbours") + (ns.length ? entityGraph(c) : '<p class="empty">–</p>') + "</div></div>";
  }

  function entityRelations(M, c, nsF, relsF) {
    var view = R.params.get("view") === "all" ? "all" : "nb";
    var h = '<div class="seg"><a class="' + (view === "nb" ? "on" : "") + '" href="' + here({ view: null }) + '">By neighbour · ' + nsF.length + '</a><a class="' + (view === "all" ? "on" : "") + '" href="' + here({ view: "all" }) + '">All statements · ' + relsF.length + "</a></div>";
    if (view === "all") return h + relTable("e-rel-" + c.key, relsF.slice().sort(function (a, b) { return (a.from === c ? 0 : 1) - (b.from === c ? 0 : 1) || a.verb.localeCompare(b.verb); }));
    if (!nsF.length) return h + '<p class="empty">–</p>';
    var open = expanded.get(c.key) || new Set(), inNs = new Set(nsF.map(function (n) { return n.cls; }));
    var stem = esc(c.stem);
    h += '<table class="t rsp"><tr><th>neighbour</th><th><i>' + stem + "</i> … neighbour</th><th>neighbour … <i>" + stem + "</i></th></tr>";
    var p = pageRows("e-nb-" + c.key, nsF, function (n) {
      var isOpen = open.has(n.cls.key), r = '<tr class="' + (isOpen ? "hl" : "") + '"><td data-l=""><button class="chev" data-act="exp" data-k="' + esc(n.cls.key) + '" aria-expanded="' + isOpen + '" title="' + (isOpen ? "Collapse" : "Show its neighbours") + '">' + (isOpen ? "▾" : "▸") + "</button>" +
        eLink(n.cls, { from: c.key, via: n.out[0] || n.inn[0] }) + '</td><td data-l="' + stem + ' →">' + n.out.map(esc).join(" · ") + '</td><td data-l="← ' + esc(n.cls.stem) + '">' + n.inn.map(esc).join(" · ") + "</td></tr>";
      if (isOpen) {
        var n2 = EM.neighbours(n.cls).filter(function (x) { return x.cls !== c; }), top = n2.slice(0, 6);
        top.forEach(function (x) {
          r += '<tr class="sub"><td data-l="">' + eLink(x.cls, { from: n.cls.key, via: x.out[0] || x.inn[0] }) + (inNs.has(x.cls) ? ' <span class="mute">· also a neighbour of ' + stem + "</span>" : "") +
            '</td><td data-l="' + esc(n.cls.stem) + ' →">' + x.out.map(esc).join(" · ") + '</td><td data-l="← ' + esc(x.cls.stem) + '">' + x.inn.map(esc).join(" · ") + "</td></tr>";
        });
        if (n2.length > top.length) r += '<tr class="sub"><td colspan="3"><a href="' + link(["e", n.cls.key, "relations"], { from: c.key }) + '">' + plural(n2.length - top.length, "more neighbour") + " of " + esc(n.cls.shown) + " ›</a></td></tr>";
      }
      return r;
    });
    return h + p.rows + "</table>" + p.more;
  }

  function entitySources(c, srcs) {
    if (!srcs.length) return '<p class="empty">–</p>';
    return '<table class="t rsp"><tr><th>source</th><th>type</th><th>title</th><th>issuer · version · date</th><th>stated for ' + esc(c.stem) + "</th></tr>" + srcs.map(function (id) {
      var s = SRC.get(id) || {}, u = EM.sourceUse(c, id);
      var what = [u.definition ? "definition" : "", u.fields ? plural(u.fields, "field") : "", u.relations ? plural(u.relations, "relation") : "", u.states ? plural(u.states, "state") : ""].filter(Boolean).join(" · ") || "listed on the class";
      return '<tr><td data-l="">' + srcLink(id) + '</td><td data-l="type">' + (kindTag(id) || "–") + '</td><td data-l="">' + esc(s.title || "") + '</td><td data-l="" class="mute">' + esc([s.issuer, s.version, s.date].filter(Boolean).join(" · ")) + '</td><td data-l="">' + what + "</td></tr>";
    }).join("") + "</table>";
  }

  function viewSource(M, id) {
    var s = SRC.get(id);
    var h = crumb([["Domain", link(["d"])], ["Sources", link(["d", "sources"])], ['<span class="mono">' + esc(id) + "</span>"]]) + '<div class="ehead"><h2><span class="mono" style="font-size:20px">' + esc(id) + "</span></h2>";
    if (s) {
      h += '<p class="lead">' + esc(s.title) + "</p><table class=\"t meta\" style=\"max-width:900px;margin-top:8px\">" + [["Type", KIND_LABEL[sKind(id)] || ""], ["Issuer", s.issuer], ["Version", s.version], ["Date", s.date], ["Force", s.force], ["Jurisdiction", s.j], ["Family", s.fam], ["Licence", s.licence], ["Quotes", s.policy === "quote" ? "short excerpts reproduced" : s.policy === "ref-only" ? "reference only (record id, section, link)" : s.policy], ["Attribution", s.attribution]]
        .filter(function (r) { return r[1]; }).map(function (r) { return "<tr><td>" + r[0] + "</td><td>" + esc(r[1]) + "</td></tr>"; }).join("") +
        (s.url ? '<tr><td>URL</td><td><a href="' + esc(s.url) + '" target="_blank" rel="noopener noreferrer">' + esc(s.url) + "</a></td></tr>" : "") + "</table>";
    }
    h += "</div>";
    var rows = M.classes.map(function (c) { return { c: c, u: EM.sourceUse(c, id), listed: c.sources.indexOf(id) >= 0 }; })
      .filter(function (x) { return x.listed || x.u.definition || x.u.fields || x.u.relations || x.u.states; })
      .sort(function (a, b) { return (b.u.definition - a.u.definition) || (b.u.fields + b.u.relations + b.u.states) - (a.u.fields + a.u.relations + a.u.states) || a.c.label.localeCompare(b.c.label); });
    h += '<div class="main"><div class="k2">Cited for ' + plural(rows.length, "class", "classes") + " in " + esc(TITLE) + "</div>";
    var p = pageRows("src-" + id, rows, function (x) {
      return '<tr><td data-l="">' + eLink(x.c) + '</td><td data-l="">' + (x.u.definition ? "definition" : "") + '</td><td class="num" data-l="fields">' + (x.u.fields || "") + '</td><td class="num" data-l="relations">' + (x.u.relations || "") + '</td><td class="num" data-l="states">' + (x.u.states || "") + "</td></tr>";
    });
    h += rows.length ? '<table class="t rsp"><tr><th>class</th><th></th><th class="num">fields</th><th class="num">relations</th><th class="num">states</th></tr>' + p.rows + "</table>" + p.more : '<p class="empty">–</p>';
    return h + "</div>";
  }

  /** Escaped text with a break hint after each underscore, so snake_case names wrap at word joins. */
  function wbr(t) { return esc(t).replace(/_/g, "_<wbr>"); }

  function viewSearch(M, q) {
    var inA = R.params.get("in");
    var res = search(M, q, inA, 400);
    var h = crumb([["Domain", link(["d"])], ['Search "' + esc(q) + '"' + (inA ? " in " + esc(inA) : "")]]) + '<div class="main">';
    if (inA) h += '<p><a href="' + here({ in: null }) + '">Search all areas ›</a></p>';
    var fams = new Map(); res.c.forEach(function (c) { if (c.variants) { var k = c.stem.toLowerCase(); if (!fams.has(k)) fams.set(k, c); } });
    if (fams.size) h += '<p class="fams">Same name, several meanings: ' + Array.from(fams.values()).slice(0, 8).map(function (c) { return '<a href="' + link(["w", c.stem]) + '">' + esc(c.stem) + " · " + (c.variants + 1) + "</a>"; }).join(" · ") + "</p>";
    h += '<div class="k2">' + plural(res.c.length, "class", "classes") + "</div>";
    h += res.c.length ? '<table class="t rsp"><tr><th>class</th><th>definition</th><th class="num">relations</th><th class="num">fields</th></tr>' + res.c.map(function (c) {
      return '<tr><td data-l="">' + eLink(c) + '</td><td data-l="" class="mute">' + esc(plain(c.def).slice(0, 180)) + (c.def.length > 180 ? "…" : "") + '</td><td class="num" data-l="relations">' + c.degree + '</td><td class="num" data-l="fields">' + c.fields.length + "</td></tr>";
    }).join("") + "</table>" : '<p class="empty">–</p>';
    h += '<div class="k2">' + plural(res.f.length, "field") + "</div>" + fieldTable("s-f", res.f, true);
    h += '<div class="k2">' + plural(res.s.length, "state") + "</div>" + (res.s.length ? '<table class="t rsp"><tr><th>class</th><th>state</th><th>stated description</th></tr>' + res.s.slice(0, 200).map(function (s) {
      return '<tr><td data-l="">' + eLink(s.cls, { tab: "lifecycle" }) + '</td><td data-l="">' + esc(s.name) + '</td><td data-l="">' + rich(s.desc) + "</td></tr>";
    }).join("") + "</table>" : '<p class="empty">–</p>');
    return h + "</div>";
  }

  /* ---------- obligations ---------- */
  function OF() { return { os: R.params.get("os") || "", vb: R.params.get("vb") || "", sk: R.params.get("sk") || "", j: R.params.get("j") || "", tp: R.params.get("tp") || "", mn: R.params.get("mn") || "", oq: R.params.get("oq") || "" }; }
  /* A stated time period in the quote: "within 14 days", "1 hour", "five years". */
  var PERIOD = /\b(\d+|one|two|three|four|five|six|seven|ten|twelve|thirteen|fifteen|eighteen|twenty|thirty|sixty|ninety)[\s-]+(calendar |business |working )?(second|minute|hour|day|week|month|year)s?\b/i;
  var MENTIONS = [["agent", "agent", /\bagent/i], ["third", "third party / TPP", /third[- ]party|\bTPPs?\b/i], ["consent", "consent", /consent/i], ["token", "token", /token/i], ["revoc", "revoke / withdraw", /revok|revoc|withdraw/i], ["record", "record / log", /\brecord|\blog(s|ging)?\b|retain|retention/i]];
  function mentions(o) { return MENTIONS.filter(function (m) { return m[2].test(o.q || ""); }).map(function (m) { return m[0]; }); }
  function oblKind(o) { return sKind(o.srcs[0]); }
  function oblPass(o, g, skip) {
    if (skip !== "os" && g.os && (o.stage || "none") !== g.os) return false;
    if (skip !== "vb" && g.vb && o.strength !== g.vb) return false;
    if (skip !== "sk" && g.sk && (oblKind(o) || "none") !== g.sk) return false;
    if (skip !== "j" && g.j && sJur(o.srcs[0]) !== g.j) return false;
    if (skip !== "tp" && g.tp && !PERIOD.test(o.q || "")) return false;
    if (skip !== "mn" && g.mn && mentions(o).indexOf(g.mn) < 0) return false;
    if (g.oq && (o.q || "").toLowerCase().indexOf(g.oq.toLowerCase()) < 0) return false;
    return true;
  }
  /** One facet row of link chips; counts are for the rows that pass the other facets. */
  function facet(rows, g, key, label, values) {
    var base = rows.filter(function (o) { return oblPass(o, g, key); });
    var cnt = new Map(); base.forEach(function (o) { [].concat(values.of(o)).forEach(function (k) { cnt.set(k, (cnt.get(k) || 0) + 1); }); });
    var x = {}; x[key] = null;
    var h = '<div class="facet"><span class="fl">' + label + '</span><a class="fc' + (g[key] ? "" : " on") + '" href="' + here(x) + '">All <small>' + base.length.toLocaleString("en") + "</small></a>";
    values.list.forEach(function (v) {
      var n = cnt.get(v[0]) || 0; if (!n && g[key] !== v[0]) return;
      var y = {}; y[key] = v[0];
      h += '<a class="fc' + (g[key] === v[0] ? " on" : "") + '" href="' + here(y) + '">' + esc(v[1]) + " <small>" + n.toLocaleString("en") + "</small></a>";
    });
    return h + "</div>";
  }
  /* Conditions stated on an obligation: the list items that complete its quote, in their stated order. */
  function oblConds(o) {
    if (!o.conds.length) return "";
    return '<ol class="oc">' + o.conds.map(function (x) { return "<li>" + rich(x.t) + (x.loc ? ' <span class="mute loc2">' + esc(x.loc) + "</span>" : "") + "</li>"; }).join("") + "</ol>";
  }
  /* The sentence the verb was read from when the quote does not hold it, with where it sits. */
  function oblVerbQuote(o) {
    if (!o.verbQuote) return "";
    return '<div class="ovq"><span class="mute">Verb' + (o.verbFrom ? " (" + esc(o.verbFrom) + ")" : "") + ":</span> " + rich(o.verbQuote) +
      (o.verbLoc ? ' <span class="mute loc2">' + esc(o.verbLoc) + "</span>" : "") + "</div>";
  }
  function oblView(key, rows, withClass) {
    if (!rows.length) return '<p class="empty">–</p>';
    var g = OF();
    var jur = Array.from(new Set(rows.map(function (o) { return sJur(o.srcs[0]); }).filter(Boolean))).sort();
    var h = '<div class="facets">' +
      facet(rows, g, "os", "Stage", { of: function (o) { return o.stage || "none"; }, list: STAGES.map(function (s) { return [s, cap(s)]; }).concat([["none", "No stage"]]) }) +
      facet(rows, g, "vb", "Strength", { of: function (o) { return o.strength; }, list: STRENGTH }) +
      facet(rows, g, "sk", "Source type", { of: function (o) { return oblKind(o) || "none"; }, list: [["legal", "Legal"], ["guidance", "Guidance"], ["technical", "Technical"], ["business", "Business"], ["none", "Type not stated"]] }) +
      facet(rows, g, "j", "Jurisdiction", { of: function (o) { return sJur(o.srcs[0]); }, list: jur.map(function (j) { return [j, j === "INT" ? "International" : j]; }) }) +
      facet(rows, g, "mn", "Mentions", { of: mentions, list: MENTIONS }) +
      facet(rows, g, "tp", "Time period", { of: function (o) { return PERIOD.test(o.q || "") ? "yes" : "no"; }, list: [["yes", "States a period"]] }) +
      '<form class="facet oqf"><span class="fl">Text</span><input name="oq" type="search" value="' + esc(g.oq) + '" placeholder="Find in statements" aria-label="Find in statements">' + (g.oq ? ' <a class="fc" href="' + here({ oq: null }) + '">clear</a>' : "") + "</form></div>";
    var sOrd = new Map(STRENGTH.map(function (s, i) { return [s[0], i]; })), kOrd = { legal: 0, guidance: 1, technical: 2, business: 3 };
    var list = rows.filter(function (o) { return oblPass(o, g); }).sort(function (a, b) {
      var sa = STAGES.indexOf(a.stage), sb = STAGES.indexOf(b.stage);
      return (sa < 0 ? 9 : sa) - (sb < 0 ? 9 : sb) || sOrd.get(a.strength) - sOrd.get(b.strength) ||
        (kOrd[oblKind(a)] == null ? 4 : kOrd[oblKind(a)]) - (kOrd[oblKind(b)] == null ? 4 : kOrd[oblKind(b)]) ||
        String(a.srcs[0]).localeCompare(String(b.srcs[0])) || String((a.ev[0] || {}).loc || "").localeCompare(String((b.ev[0] || {}).loc || ""), "en", { numeric: true }) || a.cls.label.localeCompare(b.cls.label);
    });
    if (!list.length) return h + '<p class="empty">–</p>';
    var p = pageRows(key + JSON.stringify(g), list, function (o) {
      var e = o.ev[0] || {}, vlab = STRENGTH_LABEL.get(o.strength);
      return "<tr>" + (withClass ? '<td data-l="">' + eLink(o.cls) + "</td>" : "") + '<td data-l="stage">' + esc(o.stage ? cap(o.stage) : "–") +
        '</td><td data-l=""><span class="vb ' + esc(o.strength) + '">' + esc(vlab) + "</span>" + (o.verb && o.verb.toLowerCase() !== vlab.toLowerCase() ? ' <span class="mute">"' + esc(o.verb) + '"</span>' : "") +
        '</td><td data-l="">' + qt(o.q, e.src) + oblConds(o) + oblVerbQuote(o) + '</td><td data-l="source">' + srcLink(e.src) + kindTag(e.src) +
        (o.sectionKey ? '<div class="mute loc2 osk">Section: ' + esc(o.sectionKey) + "</div>" : "") + '<div class="mute loc2">' + esc([o.sectionKey && e.loc === o.sectionKey ? "" : e.loc, e.rec].filter(Boolean).join(" · ")) + "</div></td></tr>";
    });
    return h + '<div class="k2">' + plural(list.length, "statement") + '</div><table class="t rsp obl"><tr>' + (withClass ? "<th>concept</th>" : "") +
      "<th>stage</th><th>strength</th><th>statement (quoted)</th><th>source</th></tr>" + p.rows + "</table>" + p.more;
  }

  /* ---------- lifecycle: states and transitions ---------- */
  function stateGraph(c) {
    var K = EM.stateKey, nodes = new Map();
    /* "valid (one-off)" and "valid" are one state; the qualifier stays on the edge title. Pseudo states "(given)" keep their label. */
    function base(label) { var m = /^(.+?)\s*\(.*\)\s*$/.exec(label || ""); return m && m[1].trim() ? m[1].trim() : (label || ""); }
    function node(label) { label = base(label); var k = K(label) || label; if (!nodes.has(k)) nodes.set(k, { k: k, label: label, out: [], inn: 0, depth: -1 }); return nodes.get(k); }
    /* A creation transition (no from-state) starts at the start marker of the lifecycle; the marker is no state. */
    var START = "\u0000start";
    function start() { if (!nodes.has(START)) nodes.set(START, { k: START, label: "", start: true, out: [], inn: 0, depth: -1 }); return nodes.get(START); }
    c.states.forEach(function (s) { var n = node(s.name); if (s.terminal) n.terminal = true; });
    var pair = new Map(), edges = [];
    c.trans.forEach(function (t) {
      var a = t.initial ? start() : node(t.from || "(not stated)"), b = node(t.to), k = a.k + ">" + b.k, e = pair.get(k);
      if (!e) { e = { a: a, b: b, ts: [] }; pair.set(k, e); edges.push(e); a.out.push(b); b.inn++; }
      e.ts.push(t);
    });
    var loose = Array.from(nodes.values()).filter(function (n) { return !n.out.length && !n.inn; });
    nodes.forEach(function (n, k) { if (!n.out.length && !n.inn) nodes.delete(k); });
    var all = Array.from(nodes.values()), queue = all.filter(function (n) { return n.start || !n.inn || /^\(/.test(n.label); });
    queue.forEach(function (n) { n.depth = 0; });
    for (var i = 0; i < queue.length; i++) queue[i].out.forEach(function (m) { if (m.depth < 0) { m.depth = queue[i].depth + 1; queue.push(m); } });
    var maxD = 0; all.forEach(function (n) { if (n.depth < 0) n.depth = 0; maxD = Math.max(maxD, n.depth); });
    var cols = []; all.forEach(function (n) { (cols[n.depth] = cols[n.depth] || []).push(n); });
    var CW = 270, RH = 70, rows = Math.max.apply(null, cols.map(function (x) { return x ? x.length : 0; }));
    var W = Math.max(360, (maxD + 1) * CW + 40), H = Math.max(120, rows * RH + 40);
    cols.forEach(function (col, d) { (col || []).forEach(function (n, r) { n.x = 30 + d * CW + 70; n.y = 30 + r * RH + (H - 60 - (col.length - 1) * RH) / 2 - 10; n.w = n.start ? 18 : Math.min(150, 24 + n.label.length * 7.2); }); });
    var out = '<svg class="g sg" viewBox="0 0 ' + W + " " + H + '" style="max-width:' + Math.round(W * 1.35) + 'px" role="img"><defs><marker id="ms" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="#5E6778"/></marker></defs>';
    edges.forEach(function (e, i) {
      var a = e.a, b = e.b, p1 = clip(a.x, a.y, b.x, b.y, a.w / 2 + 2, a.start ? 11 : 15), p2 = clip(b.x, b.y, a.x, a.y, b.w / 2 + 2, 15);
      var back = b.depth <= a.depth, bend = back ? 38 : 0, mx = (p1[0] + p2[0]) / 2, my = (p1[1] + p2[1]) / 2 - bend;
      var trig = e.ts[0].trigger || "", lab = (trig.length > 32 ? trig.slice(0, 31) + "…" : trig) + (e.ts.length > 1 ? " +" + (e.ts.length - 1) : "");
      var full = e.ts.map(function (t) { return (t.initial ? "start" : t.from || "(not stated)") + " → " + t.to + ": " + t.trigger + t.props.map(function (x) { return " · " + x[1] + ": " + x[2].join(", "); }).join(""); }).join("\n");
      out += '<path d="M' + p1[0].toFixed(1) + " " + p1[1].toFixed(1) + " Q" + mx.toFixed(1) + " " + (my - bend).toFixed(1) + " " + p2[0].toFixed(1) + " " + p2[1].toFixed(1) + '" fill="none" stroke="#8E99AD" stroke-width="1.3" marker-end="url(#ms)"><title>' + esc(full) + "</title></path>" +
        (lab ? '<text class="gl" x="' + mx.toFixed(1) + '" y="' + (my - (back ? bend / 2 : 0) - 3).toFixed(1) + '" text-anchor="middle"><title>' + esc(full) + "</title>" + esc(lab) + "</text>" : "");
    });
    all.forEach(function (n) {
      if (n.start) { out += '<circle class="sgs" cx="' + n.x.toFixed(1) + '" cy="' + n.y.toFixed(1) + '" r="9" fill="#1B2A47"><title>start</title></circle>'; return; }
      var pseudo = /^\(/.test(n.label);
      /* a terminal state (the owner marks it final) gets a second, inner outline */
      if (n.terminal) out += '<rect class="sgt" x="' + (n.x - n.w / 2 - 4).toFixed(1) + '" y="' + (n.y - 18).toFixed(1) + '" width="' + (n.w + 8).toFixed(1) + '" height="36" rx="18" fill="none" stroke="#1B2A47" stroke-width="1.4"><title>terminal state</title></rect>';
      out += '<rect x="' + (n.x - n.w / 2).toFixed(1) + '" y="' + (n.y - 14).toFixed(1) + '" width="' + n.w.toFixed(1) + '" height="28" rx="14" fill="' + (pseudo ? "#F6F7FA" : "#fff") + '" stroke="' + (pseudo ? "#B5BFCE" : "#1B2A47") + '" stroke-width="1.4"' + (pseudo ? ' stroke-dasharray="4 3"' : "") + "/>" +
        '<text class="nl" x="' + n.x.toFixed(1) + '" y="' + (n.y + 4).toFixed(1) + '" text-anchor="middle">' + esc(n.label) + "</text>";
    });
    return out + "</svg>" + (loose.length ? '<p class="mute">No stated transition: ' + loose.map(function (n) { return esc(n.label); }).join(" · ") + "</p>" : "");
  }
  function uniqSrc(list) { return Array.from(new Set(list.map(function (e) { return e.src; }).filter(Boolean))).join(" · "); }
  function entityLifecycle(c, states) {
    var h = "";
    if (c.trans.length) {
      h += '<div class="fsw">' + fsHead("Status model · " + plural(c.states.length, "state") + " · " + plural(c.trans.length, "transition")) + stateGraph(c) + "</div>";
      /* Other predicates stated on a transition node (e.g. its actor) get a column when any transition of the class states one. */
      var M = model(), anyP = c.trans.some(function (t) { return t.props.length; });
      h += '<div class="k2">Transitions</div><table class="t rsp"><tr><th>from</th><th>to</th><th>trigger</th>' + (anyP ? "<th>other properties</th>" : "") + "<th>source</th></tr>" + c.trans.map(function (t) {
        var e = t.ev[0];
        return '<tr><td data-l="from">' + (t.initial ? '<span class="st0" title="start">●</span> start' : esc(t.from || "–")) + '</td><td data-l="to">' + esc(t.to) + '</td><td data-l="trigger">' + esc(t.trigger || "–") + (t.triggerType ? ' <span class="mute">· ' + esc(t.triggerType) + "</span>" : "") +
          (anyP ? '</td><td data-l="other properties">' + (t.props.length ? t.props.map(function (x) { return '<span class="mute">' + esc(x[1]) + ":</span> " + propVals(M, x[2]); }).join("<br>") : "–") : "") +
          '</td><td data-l="source">' + (e ? '<details class="ev"><summary>' + esc(e.src) + " ▸</summary><div class=\"evq\">" + qt(e.q, e.src) + '<span class="loc">' + srcLink(e.src) + kindTag(e.src) + "</span></div></details>" : "–") + "</td></tr>";
      }).join("") + "</table>";
    } else if (c.states.length) {
      /* No transitions stated: draw the states as boxes in their stated order, without invented arrows. */
      var col = AC[c.areaId] || AC.other;
      h += '<div class="k2">Status model · ' + plural(c.states.length, "state") + '</div><div class="stl">' + c.states.map(function (s) {
        return '<span class="stb' + (s.terminal ? " tm" : "") + '" style="border-color:' + col + '" title="' + esc(plain(s.desc || "") + (s.terminal ? " · terminal state" : "")) + '">' + esc(s.name) + "</span>";
      }).join("") + "</div>";
    }
    /* a terminal state is marked; the quote of the mark sits with the state's source */
    function quotes(list, label) {
      return list.length ? '<details class="ev"><summary>' + esc(label) + " ▸</summary>" + list.map(function (e) {
        return '<div class="evq">' + qt(e.q, e.src) + '<span class="loc">' + srcLink(e.src) + kindTag(e.src) + (e.loc ? " · " + esc(e.loc) : "") + "</span></div>";
      }).join("") + "</details>" : "";
    }
    h += '<div class="k2">States</div>' + (states.length ? '<table class="t states rsp"><tr><th>state</th><th>stated description</th><th>source</th></tr>' + states.map(function (s) {
      var tq = s.terminal ? quotes(s.termEv, "terminal · " + uniqSrc(s.termEv)) : "";
      return '<tr><td data-l="">' + esc(s.name) + (s.terminal ? ' <span class="term">terminal</span>' : "") + '</td><td data-l="">' + rich(s.desc) + '</td><td data-l="source">' + (s.ev.length || s.srcs.length || !tq ? ev(s) : "") + tq + "</td></tr>";
    }).join("") + "</table>" : '<p class="empty">–</p>');
    /* values of the state list that the owner marks as not a state: listed apart, never drawn as states */
    if (c.notStates.length) h += '<div class="k2">Values that are not states</div><table class="t states rsp"><tr><th>value</th><th>stated description</th><th>source</th></tr>' + c.notStates.map(function (s) {
      return '<tr><td data-l="">' + esc(s.name) + '</td><td data-l="">' + rich(s.desc) + '</td><td data-l="source">' + (quotes(s.ev, uniqSrc(s.ev)) || "–") + "</td></tr>";
    }).join("") + "</table>";
    var d = c.obls.filter(function (o) { return o.strength === "must" || o.strength === "must-not"; }).length;
    if (d) h += '<p><a href="' + link(["e", c.key, "obligations"]) + '">' + plural(d, "must / must-not statement") + " for " + esc(c.stem) + " ›</a></p>";
    return h;
  }

  /* ---------- journey: register -> revoke; stage first, areas inside ---------- */
  function stageRank(cls, s) {
    var stc = new Map();
    cls.forEach(function (c) { c.obls.forEach(function (o) { if (o.stage === s) stc.set(c, (stc.get(c) || 0) + 1); }); });
    return cls.filter(function (c) { return c.stages.indexOf(s) >= 0 || stc.has(c); }).map(function (c) {
      /* Stage-specific first: a concept with duties in every stage ranks below one whose duties sit in this stage. */
      var n = stc.get(c) || 0, share = c.obls.length ? n / c.obls.length : 0, own = c.stages.indexOf(s) >= 0 ? 1 : 0;
      return { c: c, n: n, core: EM.isCore(c, s), score: Math.sqrt(n) * (0.4 + share) * 3 + own * (c.stages.length <= 2 ? 4 : 2) + (EM.isCore(c, s) ? 4 : 0) + Math.min(c.degree, 30) / 15 };
    }).sort(function (a, b) { return (b.core ? 1 : 0) - (a.core ? 1 : 0) || b.score - a.score || a.c.label.localeCompare(b.c.label); });
  }
  /* Concepts related to a stage: tagged to it, or carrying obligations at it. Same word, several meanings -> one group. */
  function wordGroups(ranked) {
    var by = new Map(), out = [];
    ranked.forEach(function (x) {
      var k = x.c.stem.toLowerCase(), g = by.get(k);
      if (!g) { g = { stem: x.c.stem, items: [], n: 0 }; by.set(k, g); out.push(g); }
      g.items.push(x); g.n += x.n || 0;
    });
    return out;
  }
  function wordItem(g) {
    if (g.items.length === 1) { var x = g.items[0]; return eLink(x.c, { tag: false }) + (x.n ? ' <span class="mute">· ' + x.n + "</span>" : ""); }
    return '<a class="e" href="' + link(["w", g.stem]) + '">' + esc(g.stem) + '</a> <span class="mute">· ' + g.items.length + " meanings" + (g.n ? " · " + g.n : "") + '</span><span class="wq">' +
      g.items.map(function (x) { return '<a href="' + link(["e", x.c.key]) + '">' + esc(x.c.qual || x.c.label) + "</a>"; }).join("") + "</span>";
  }
  function wordList(ranked, open) {
    var gs = wordGroups(ranked), li = function (g) { return "<li>" + wordItem(g) + "</li>"; };
    if (!gs.length) return '<p class="empty">–</p>';
    if (gs.length <= open) return '<ul class="jkl">' + gs.map(li).join("") + "</ul>";
    return '<ul class="jkl">' + gs.slice(0, open).map(li).join("") + '</ul><details class="jmore"><summary>' + (gs.length - open) + " more ▸</summary><ul class=\"jkl\">" + gs.slice(open).map(li).join("") + "</ul></details>";
  }
  /* Concept x stage grid for one area: dot = related to that stage; filled = tagged; size = obligations at that stage. */
  function dotGrid(M, areaId, cur) {
    var cls = M.classes.filter(function (c) { return c.areaId === areaId; }), col = AC[areaId] || AC.other, rows = new Map(), order = [], withStage = 0;
    cls.forEach(function (c) {
      var per = STAGES.map(function (s) {
        var o = c.obls.filter(function (x) { return x.stage === s; });
        return { tag: c.stages.indexOf(s) >= 0, n: o.length, must: o.filter(function (x) { return x.strength === "must"; }).length };
      });
      if (!per.some(function (p) { return p.tag || p.n; })) return;
      withStage++;
      var k = c.stem.toLowerCase(), r = rows.get(k);
      if (!r) { r = { stem: c.stem, cls: [], per: STAGES.map(function () { return { tag: false, n: 0, must: 0 }; }) }; rows.set(k, r); order.push(r); }
      r.cls.push(c); r.core = r.core || EM.isCore(c, cur);
      per.forEach(function (p, i) { r.per[i].tag = r.per[i].tag || p.tag; r.per[i].n += p.n; r.per[i].must += p.must; });
    });
    if (!order.length) return "";
    order.forEach(function (r) { r.tot = r.per.reduce(function (t, p) { return t + p.n + (p.tag ? 2 : 0); }, 0); r.tagged = r.per.some(function (p) { return p.tag; }); });
    /* On a stage view the rows related to that stage come first (their own total decides inside each group); the area page keeps the total. */
    var ci = STAGES.indexOf(cur), rel = function (r) { return ci >= 0 && (r.per[ci].tag || r.per[ci].n > 0) ? 1 : 0; };
    order.sort(function (a, b) { return rel(b) - rel(a) || b.tot - a.tot || a.stem.localeCompare(b.stem); });
    /* Filter: All, tagged to a stage, core (at the viewed stage x area; core anywhere on the area page). The area page opens on
       Core; an area without a core concept opens on Tagged, then All. A stage view opens on All. dg=all|tagged|core overrides. */
    var all = order, F = [["all", "All", all], ["tagged", "Tagged to a stage", all.filter(function (r) { return r.tagged; })], ["core", "Core", all.filter(function (r) { return r.core; })]];
    var byF = {}; F.forEach(function (x) { byF[x[0]] = x; });
    var def = cur ? "all" : byF.core[2].length ? "core" : byF.tagged[2].length ? "tagged" : "all";
    var dg = byF[R.params.get("dg")] ? R.params.get("dg") : def;
    order = byF[dg][2];
    var filt = '<div class="facet"><span class="fl">Show</span>' + F.map(function (x) {
      return '<a class="fc' + (dg === x[0] ? " on" : "") + '" href="' + here({ dg: x[0] === def ? null : x[0] }) + '">' + x[1] + " <small>" + x[2].length + "</small></a>";
    }).join("") + "</div>";
    var noCore = !cur && !byF.core[2].length, fellToAll = dg === "all" && def === "all" && noCore && !R.params.get("dg");
    var shownAs = fellToAll ? " (All; no core or tagged concept in this area)"
      : dg === "all" ? "" : " (" + byF[dg][1] + (dg !== "core" && noCore ? "; no core concept in this area" : "") + ")";
    function row(r) {
      var name = r.cls.length > 1 ? '<a href="' + link(["w", r.stem]) + '">' + esc(r.stem) + '</a> <span class="mute">· ' + r.cls.length + "</span>" : eLink(r.cls[0], { tag: false });
      return "<tr><td>" + name + "</td>" + r.per.map(function (p, i) {
        var s = STAGES[i], on = s === cur ? ' class="on"' : "";
        if (!p.tag && !p.n) return "<td" + on + "></td>";
        var d = Math.round(8 + Math.min(14, Math.sqrt(p.n) * 2.6)), href = r.cls.length > 1 ? link(["w", r.stem]) : link(["e", r.cls[0].key, "obligations"], { os: s });
        var t = r.stem + " · " + cap(s) + ": " + (p.tag ? "tagged" : "not tagged") + " · " + plural(p.n, "obligation") + (p.must ? " (" + p.must + " must)" : "");
        return "<td" + on + '><a href="' + href + '" title="' + esc(t) + '"><span class="dot" style="width:' + d + "px;height:" + d + "px;" + (p.tag ? "background:" + col : "border:2px solid " + col) + (d >= 14 && p.n ? ";color:" + (p.tag ? "#fff" : col) : "") + '">' + (d >= 14 && p.n ? p.n : "") + "</span></a></td>";
      }).join("") + "</tr>";
    }
    var head = '<tr><th></th>' + STAGES.map(function (s) { return "<th" + (s === cur ? ' class="on"' : "") + '><a href="' + link(["j", s], { ar: areaId }) + '">' + esc((STAGE_DEF.get(s) || {}).label || cap(s)) + "</a></th>"; }).join("") + "</tr>";
    var OPEN = 30, body = order.slice(0, OPEN).map(row).join("");
    /* Classes without any stage (no tag, no obligation at a stage) have no dot: say how many the grid leaves out. */
    var noStage = cls.length - withStage, left = noStage ? '<p class="mute dlg">' + noStage + " of " + plural(cls.length, "class", "classes") + " " + (noStage === 1 ? "has" : "have") + " no stage and no row in the grid; " + withStage + " " + (withStage === 1 ? "has" : "have") + " a stage.</p>" : "";
    return '<div class="k2">Concepts across the journey · ' + plural(order.length, "name") + esc(shownAs) + '</div>' + left + '<p class="mute dlg"><span class="dot" style="width:10px;height:10px;background:' + col + '"></span> tagged to the stage · <span class="dot" style="width:10px;height:10px;border:2px solid ' + col + '"></span> obligations only · size and number = obligations</p>' + filt +
      (order.length ? '<div class="jmw"><table class="t dg">' + head + body + "</table>" : '<p class="empty">–</p><div class="jmw">') +
      (order.length > OPEN ? '<details class="jmore"><summary>' + (order.length - OPEN) + ' more ▸</summary><table class="t dg">' + head + order.slice(OPEN).map(row).join("") + "</table></details>" : "") + "</div>";
  }
  function stageStrip(cur) {
    return '<div class="jstrip">' + STAGES.map(function (s, i) {
      var d = STAGE_DEF.get(s) || {};
      return (i ? '<span class="jar">→</span>' : "") + '<a class="jst' + (s === cur ? " on" : "") + '" href="' + link(["j", s]) + '"><small>' + (i + 1) + "</small> " + esc(d.label || cap(s)) + "</a>";
    }).join("") + "</div>";
  }
  function strengthChips(obl, href) {
    var by = new Map(); obl.forEach(function (o) { by.set(o.strength, (by.get(o.strength) || 0) + 1); });
    return STRENGTH.filter(function (x) { return by.get(x[0]); }).map(function (x) {
      return '<a href="' + href(x[0]) + '"><span class="vb ' + x[0] + '">' + esc(x[1]) + "</span> " + by.get(x[0]) + "</a>";
    }).join(" ");
  }
  /* Readable verb for display: "issued_by__authorizationserver" -> "issued by", "actsOnBehalfOf" -> "acts on behalf of". */
  var verbText = EM.verbText;
  function adjacency(M) {
    if (M._adj) return M._adj;
    var adj = new Map(M.classes.map(function (c) { return [c, new Set()]; }));
    M.rels.forEach(function (r) { if (r.from !== r.to) { adj.get(r.from).add(r.to); adj.get(r.to).add(r.from); } });
    return (M._adj = adj);
  }
  /* Stage map: this stage's key concepts plus the concepts that connect them (shortest paths with at most three concepts
     in between, tinted). Key concepts with no such path are named under the map instead of drawn as loose boxes. */
  function stageGraph(M, stage, shown) {
    var one = shown.length === 1, ranked = [], narrow = window.innerWidth < 700;
    shown.forEach(function (a) {
      ranked = ranked.concat(stageRank(M.classes.filter(function (c) { return c.areaId === a.id; }), stage).slice(0, one ? 40 : 3));
    });
    /* Core at this stage x area first, whatever the obligation count; inside each group the stageRank score. */
    ranked.sort(function (a, b) { return (b.core ? 1 : 0) - (a.core ? 1 : 0) || b.score - a.score; });
    var N = one ? 9 : 12, cand = ranked.map(function (x) { return x.c; }), coreSet = new Set(ranked.filter(function (x) { return x.core; }).map(function (x) { return x.c; }));
    /* One box per word: the best-ranked meaning that can be linked stands for the others. */
    function perWord(list) { var seen = new Set(); return list.filter(function (c) { var k = c.stem.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; }); }
    if (cand.length < 2) return "";
    var adj = adjacency(M), CAP = narrow ? 12 : 20;
    /* Join key concepts through shortest paths (at most three concepts in between); greedy, shortest first. */
    function connect(keys, cap) {
      var isK = new Set(keys), paths = [];
      keys.forEach(function (k, ki) {
        var par = new Map([[k, null]]), dep = new Map([[k, 0]]), q = [k];
        while (q.length) {
          var x = q.shift(); if (dep.get(x) >= 4) continue;
          adj.get(x).forEach(function (y) { if (!par.has(y)) { par.set(y, x); dep.set(y, dep.get(x) + 1); q.push(y); } });
        }
        keys.slice(ki + 1).forEach(function (o) {
          if (!par.has(o)) return;
          var pth = [], z = par.get(o); while (z && z !== k) { pth.push(z); z = par.get(z); }
          paths.push({ a: k, b: o, mid: pth, len: dep.get(o), deg: pth.reduce(function (t, m) { return t + m.degree; }, 0) });
        });
      });
      var grp = new Map(keys.map(function (k) { return [k, k]; })), mids = new Set(), joined = new Set();
      function root(x) { while (grp.get(x) !== x) x = grp.get(x); return x; }
      paths.sort(function (p1, p2) { return p1.len - p2.len || p2.deg - p1.deg; });
      paths.forEach(function (pt) {
        var ra = root(pt.a), rb = root(pt.b); if (ra === rb) return;
        var add = pt.mid.filter(function (m) { return !mids.has(m) && !isK.has(m); });
        if (mids.size + add.length > cap) return;
        add.forEach(function (m) { mids.add(m); }); grp.set(ra, rb); joined.add(pt.a); joined.add(pt.b);
      });
      return { mids: mids, joined: joined };
    }
    /* Pass 1 over the top 30 candidates finds which can be joined at all; the map takes the best-ranked N of those.
       Top-N candidates that cannot be joined are named under the map. */
    var pool = cand.slice(0, 30), j1 = connect(pool, CAP).joined;
    var keys = perWord(pool.filter(function (c) { return j1.has(c); })).slice(0, N), isKey = new Set(keys);
    var keyWords = new Set(keys.map(function (c) { return c.stem.toLowerCase(); }));
    /* A core concept with no path to the others is still drawn, dashed (capped); other unlinked concepts are named under the map. */
    var DCAP = narrow ? 3 : 6, offMap = perWord(cand).filter(function (c) { return !keyWords.has(c.stem.toLowerCase()); });
    var dashed = offMap.filter(function (c) { return coreSet.has(c); }).slice(0, DCAP), isDash = new Set(dashed);
    /* Connecting boxes never outnumber the key boxes drawn (linked keys + dashed): tighten the cap until that holds. */
    function plan(cap) {
      var j = keys.length >= 2 ? connect(keys, cap) : { mids: new Set(), joined: new Set() }, st = new Set(keys.concat(Array.from(j.mids))), lk = new Set();
      M.rels.forEach(function (r) { if (r.from !== r.to && st.has(r.from) && st.has(r.to)) { lk.add(r.from); lk.add(r.to); } });
      return { mids: j.mids, drawn: keys.filter(function (k) { return lk.has(k); }).length + dashed.length };
    }
    var capM = Math.min(CAP, keys.length), pl = plan(capM);
    while (pl.mids.size > pl.drawn && capM > 0) { capM = Math.max(0, Math.min(capM - 1, pl.drawn)); pl = plan(capM); }
    var mids = pl.mids;
    /* A concept core at this stage that has relations is drawn, never only named under the map: in rank order, one with no
       link on the map is joined by its shortest path (at most three concepts in between) to the nearest box drawn, while
       connecting boxes stay no more than the key boxes; one that cannot be joined that way is drawn dashed. */
    function linkedAmong(list) {
      var s = new Set(list), l = new Set();
      M.rels.forEach(function (r) { if (r.from !== r.to && s.has(r.from) && s.has(r.to)) { l.add(r.from); l.add(r.to); } });
      return l;
    }
    perWord(cand).filter(function (c) { return coreSet.has(c) && c.degree > 0; }).forEach(function (c) {
      var onMap = keys.concat(Array.from(mids)), lk = linkedAmong(onMap.concat([c]));
      /* already linked (as a key, or used as a connecting box): it is a key box, drawn once */
      if (lk.has(c)) { mids.delete(c); dashed = dashed.filter(function (d) { return d !== c; }); if (keys.indexOf(c) < 0) keys.push(c); return; }
      var drawn = new Set(onMap), par = new Map([[c, null]]), dep = new Map([[c, 0]]), q = [c], hit = null;
      while (q.length && !hit) {
        var x = q.shift(); if (dep.get(x) >= 4) continue;
        adj.get(x).forEach(function (y) { if (hit || par.has(y)) return; par.set(y, x); dep.set(y, dep.get(x) + 1); if (drawn.has(y)) hit = y; else q.push(y); });
      }
      var add = []; for (var z = hit && par.get(hit); z && z !== c; z = par.get(z)) add.push(z);
      var ks = keys.indexOf(c) < 0 ? keys.concat([c]) : keys, lk2 = linkedAmong(ks.concat(Array.from(mids), add));
      var nDrawn = ks.filter(function (k) { return lk2.has(k); }).length + dashed.filter(function (d) { return d !== c; }).length;
      if (hit && mids.size + add.length <= nDrawn) {
        add.forEach(function (m) { mids.add(m); });
        if (keys.indexOf(c) < 0) keys.push(c);
        dashed = dashed.filter(function (d) { return d !== c; });
      } else {
        keys = keys.filter(function (k) { return k !== c; });
        if (dashed.indexOf(c) < 0) dashed.push(c);
      }
    });
    isKey = new Set(keys); isDash = new Set(dashed);
    var unjoined = offMap.slice(0, N).filter(function (c) { return !isDash.has(c) && !isKey.has(c); });
    var all = keys.concat(Array.from(mids)), set = new Set(all), linked = new Set();
    M.rels.forEach(function (r) { if (r.from !== r.to && set.has(r.from) && set.has(r.to)) { linked.add(r.from); linked.add(r.to); } });
    var loose = unjoined.concat(keys.filter(function (k) { return !linked.has(k); })), top = all.filter(function (c) { return linked.has(c); });
    var looseHtml = loose.length ? '<p class="jloose"><span class="mute">Not linked:</span> ' + loose.map(function (c) { return eLink(c, { tag: false }); }).join(" · ") + "</p>" : "";
    var head = plural(top.filter(function (c) { return isKey.has(c); }).length + dashed.length, "key concept") + (mids.size ? " + " + mids.size + " connecting" : "");
    /* Fewer than three linked concepts: no drawing, just the stage's key concepts as a plain list. */
    if (top.length < 3) return '<div class="k2">Key concepts in this stage</div><p class="jloose">' + perWord(cand).slice(0, N).map(function (c) { return eLink(c, { tag: false }); }).join(" · ") + "</p>";
    top = top.concat(dashed);
    /* Layout: start on a ring (area order), then a few hundred steps of spring/repulsion, then remove overlaps. */
    var ord = shown.map(function (a) { return a.id; });
    top.sort(function (a, b) { return (ord.indexOf(a.areaId) + 99) % 99 - (ord.indexOf(b.areaId) + 99) % 99 || a.label.localeCompare(b.label); });
    /* Frame fits the window: width fixed in drawing units, height follows the space left on screen. */
    var vw = Math.max(320, ($("#view") || document.body).clientWidth - 48), W = narrow ? 520 : 1000;
    var H = Math.round(Math.max(360, Math.min(900, W * (window.innerHeight - 420) / vw))), nodes = [], at = new Map();
    var PY = 24;
    top.forEach(function (c, i) {
      var ang = -Math.PI / 2 + (i + 0.5) * 2 * Math.PI / top.length, nd = { cls: c, tint: mids.has(c), dash: isDash.has(c), ux: 0, uy: 0 };
      nodes.push(nd); at.set(c, nd);
    });
    var pairs = new Map();
    M.rels.forEach(function (r) {
      if (!set.has(r.from) || !set.has(r.to) || r.from === r.to || !at.has(r.from) || !at.has(r.to)) return;
      var a = r.from.label < r.to.label ? r.from : r.to, b = a === r.from ? r.to : r.from, k = a.key + "|" + b.key;
      var e = pairs.get(k); if (!e) { e = { a: at.get(a), b: at.get(b), ab: [], ba: [], abT: [], baT: [] }; pairs.set(k, e); }
      (r.from === a ? e.ab : e.ba).push(verbText(r.verb)); (r.from === a ? e.abT : e.baT).push(verbText(r.verb) + provSuffix(r));
    });
    var E = Array.from(pairs.values());
    /* Connected groups are laid out on their own and get a share of the frame width in proportion to their size; boxes with
       no link at all form one last group. So a small cluster does not leave the frame half empty. */
    var comp = new Map(nodes.map(function (n) { return [n, n]; }));
    function croot(x) { while (comp.get(x) !== x) x = comp.get(x); return x; }
    E.forEach(function (e) { comp.set(croot(e.a), croot(e.b)); });
    var byRoot = new Map(), groups = [], singles = [];
    nodes.forEach(function (n) { var r = croot(n), g = byRoot.get(r); if (!g) { g = []; byRoot.set(r, g); } g.push(n); });
    byRoot.forEach(function (g) { if (g.length > 1) groups.push(g); else singles.push(g[0]); });
    groups.sort(function (g1, g2) { return g2.length - g1.length; });
    if (singles.length) groups.push(singles);
    /* Slot widths: in proportion to the number of boxes, none narrower than one box column; the rest shares what is left. */
    var wsum = groups.reduce(function (t, g) { return t + g.length; }, 0), sw = groups.map(function (g) { return W * g.length / wsum; });
    var mins = groups.map(function (g) { return Math.min(W / 2, Math.max.apply(null, g.map(function (n) { return nodeW(n.cls.shown); })) + 12); });
    var small = sw.map(function (x, i) { return x < mins[i]; }), bigSum = sw.reduce(function (t, x, i) { return t + (small[i] ? 0 : x); }, 0);
    var room = W - mins.reduce(function (t, x, i) { return t + (small[i] ? x : 0); }, 0), sx0 = 0;
    groups.forEach(function (g, gi) { g.s0 = sx0; g.sw = small[gi] ? mins[gi] : sw[gi] * room / bigSum; sx0 += g.sw; });
    /* Fruchterman-Reingold per group, in box units (BW x BH pixels per unit): repulsion 1/d between all boxes, attraction d
       along links, and a pull to the centre that follows the slot's own aspect in box units (slots are tall in these units,
       so the pull is weaker along y); the group then fills its slot. */
    var BW = 180, BH = 46;
    groups.forEach(function (g) {
      var Rx = Math.max(1, (g.sw - 2 * Math.min(75, g.sw / 2)) / BW + 1), Ry = Math.max(1, (H - 2 * PY) / BH);
      var gset = new Set(g), GE = E.filter(function (e) { return gset.has(e.a); });
      g.forEach(function (n, i) { var ang = -Math.PI / 2 + (i + 0.5) * 2 * Math.PI / g.length; n.ux = Rx * 0.4 * Math.cos(ang); n.uy = Ry * 0.4 * Math.sin(ang); });
      for (var it = 0; it < 400; it++) {
        var temp = 0.6 * (1 - it / 400) + 0.02;
        g.forEach(function (n) { n.dx = -2 * n.ux / (Rx * Rx); n.dy = -2 * n.uy / (Ry * Ry); });
        g.forEach(function (n, i) {
          g.slice(i + 1).forEach(function (m) {
            var dx = n.ux - m.ux, dy = n.uy - m.uy, d = Math.sqrt(dx * dx + dy * dy) || 0.01, f = 1 / d / d;
            n.dx += dx * f; n.dy += dy * f; m.dx -= dx * f; m.dy -= dy * f;
          });
        });
        GE.forEach(function (e) {
          var dx = e.a.ux - e.b.ux, dy = e.a.uy - e.b.uy, d = Math.sqrt(dx * dx + dy * dy) || 0.01, f = d;
          e.a.dx -= dx * f; e.a.dy -= dy * f; e.b.dx += dx * f; e.b.dy += dy * f;
        });
        g.forEach(function (n) {
          var d = Math.sqrt(n.dx * n.dx + n.dy * n.dy) || 1, s2 = Math.min(d, temp) / d;
          n.ux += n.dx * s2; n.uy += n.dy * s2;
        });
      }
      g.x0 = Math.min.apply(null, g.map(function (n) { return n.ux; })); g.x1 = Math.max.apply(null, g.map(function (n) { return n.ux; }));
      g.y0 = Math.min.apply(null, g.map(function (n) { return n.uy; })); g.y1 = Math.max.apply(null, g.map(function (n) { return n.uy; }));
    });
    /* Fit each group into its slot (x and y scaled separately so the whole slot is used), then push overlapping boxes apart.
       A dense map that still overlaps gets up to 30 % more height (three tries) before it is accepted. */
    function overlaps(n, m) {
      var wx = (nodeW(n.cls.shown) + nodeW(m.cls.shown)) / 2 + 8, hy = (nodeH(n.cls.shown) + nodeH(m.cls.shown)) / 2 + 6;
      return { wx: wx, hy: hy, dx: m.x - n.x, dy: m.y - n.y, hit: Math.abs(m.x - n.x) < wx && Math.abs(m.y - n.y) < hy };
    }
    function place(Hh) {
      groups.forEach(function (g) {
        var pad = Math.min(75, g.sw / 2);
        g.forEach(function (n) {
          n.x = g.x1 > g.x0 ? g.s0 + pad + (n.ux - g.x0) / (g.x1 - g.x0) * (g.sw - 2 * pad) : g.s0 + g.sw / 2;
          n.y = g.y1 > g.y0 ? PY + (n.uy - g.y0) / (g.y1 - g.y0) * (Hh - 2 * PY) : Hh / 2;
        });
      });
      for (var it2 = 0; it2 < 300; it2++) {
        var moved = false;
        nodes.forEach(function (n, i) {
          nodes.slice(i + 1).forEach(function (m) {
            var o = overlaps(n, m); if (!o.hit) return;
            var px = (o.wx - Math.abs(o.dx)) / 2, py = (o.hy - Math.abs(o.dy)) / 2;
            if (px < py * 3) { var sx = o.dx >= 0 ? 1 : -1; n.x -= sx * px; m.x += sx * px; } else { var sy = o.dy >= 0 ? 1 : -1; n.y -= sy * py; m.y += sy * py; }
            moved = true;
          });
        });
        nodes.forEach(function (n) { var hw = nodeW(n.cls.shown) / 2 + 4, hh = nodeH(n.cls.shown) / 2 + 4; n.x = Math.max(hw, Math.min(W - hw, n.x)); n.y = Math.max(hh, Math.min(Hh - hh, n.y)); });
        if (!moved) break;
      }
      return nodes.some(function (n, i) { return nodes.slice(i + 1).some(function (m) { return overlaps(n, m).hit; }); });
    }
    /* Boxes that still overlap after pushing (a dense group) are put into rows: rows by y, boxes in a row by x, spread over the
       slot and the full height. Only a group that needs more rows than fit makes the frame taller. */
    var GAPMAX = 70;
    function legalize(Hh) {
      var plans = groups.map(function (g) {
        var sorted = g.slice().sort(function (a, b) { return a.y - b.y || a.x - b.x; }), rows = [], cur = null;
        sorted.forEach(function (n) {
          var w = nodeW(n.cls.shown) + 8;
          if (!cur || (cur.w + w > g.sw && cur.ns.length)) { cur = { ns: [], w: 0, h: 0 }; rows.push(cur); }
          cur.ns.push(n); cur.w += w; cur.h = Math.max(cur.h, nodeH(n.cls.shown));
        });
        rows.forEach(function (r, ri) { r.i = ri; r.ns.forEach(function (n) { n.row = ri; n.px = n.x; }); });
        /* Order the boxes of each row by the mean position of their neighbours in other rows (three sweeps). */
        for (var sw3 = 0; sw3 < 3; sw3++) rows.forEach(function (r) {
          r.ns.forEach(function (n) {
            var xs = []; E.forEach(function (e) { var o = e.a === n ? e.b : e.b === n ? e.a : null; if (o && o.row !== n.row) xs.push(o.px); });
            n.key = xs.length ? xs.reduce(function (t, x) { return t + x; }, 0) / xs.length : n.px;
          });
          r.ns.sort(function (a, b) { return a.key - b.key; });
          r.ns.forEach(function (n, k) { n.px = g.s0 + (k + 0.5) / r.ns.length * g.sw; });
        });
        return rows;
      });
      var need = 0, want = 0;
      plans.forEach(function (rows) {
        var sumH = rows.reduce(function (t, r) { return t + r.h; }, 0);
        need = Math.max(need, sumH + 8 * (rows.length - 1) + 2 * PY); want = Math.max(want, sumH + GAPMAX * (rows.length - 1) + 2 * PY);
      });
      if (need > Hh) return Math.ceil(need);
      var Hf = Math.round(Math.max(Math.min(Hh, want), need, 220));
      plans.forEach(function (rows, gi) {
        var g = groups[gi], sumH = rows.reduce(function (t, r) { return t + r.h; }, 0), gap = rows.length > 1 ? (Hf - 2 * PY - sumH) / (rows.length - 1) : 0, y = rows.length > 1 ? PY : Hf / 2 - rows[0].h / 2;
        rows.forEach(function (r) {
          var free = (g.sw - (r.w - 8 * r.ns.length)) / (r.ns.length + 1), x = g.s0 + free;
          r.ns.forEach(function (n) { var w = nodeW(n.cls.shown); n.x = Math.max(w / 2 + 2, Math.min(W - w / 2 - 2, x + w / 2)); n.y = y + r.h / 2; x += w + free; });
          y += r.h + gap;
        });
      });
      H = Hf;
      return 0;
    }
    if (place(H)) { var need = legalize(H); if (need) { H = need; legalize(H); } }
    /* A link label is dropped when it would sit under a box or does not fit on the visible part of the line (the link title stays on hover). */
    function covered(e, text) {
      var mx = (e.a.x + e.b.x) / 2, my = (e.a.y + e.b.y) / 2, aw = nodeW(e.a.cls.shown), bw = nodeW(e.b.cls.shown);
      var p1 = clip(e.a.x, e.a.y, e.b.x, e.b.y, aw / 2 + 2, nodeH(e.a.cls.shown) / 2 + 2), p2 = clip(e.b.x, e.b.y, e.a.x, e.a.y, bw / 2 + 2, nodeH(e.b.cls.shown) / 2 + 2);
      if (Math.abs(p2[0] - p1[0]) < text.length * 6.3 + 14 && Math.abs(p2[1] - p1[1]) < 18) return true;
      return nodes.some(function (n) { return n !== e.a && n !== e.b && Math.abs(mx - n.x) < nodeW(n.cls.shown) / 2 + text.length * 3.2 && Math.abs(my - n.y) < nodeH(n.cls.shown) / 2 + 8; });
    }
    var edges = E.map(function (e) {
      var v = e.ab.length ? e.ab : e.ba;
      return { a: e.a, b: e.b, title: [e.a.cls.shown + " → " + e.b.cls.shown + ": " + e.abT.join(", "), e.ba.length ? e.b.cls.shown + " → " + e.a.cls.shown + ": " + e.baT.join(", ") : ""].filter(function (x) { return x && !/: $/.test(x); }).join("\n"), fwd: e.ab.length > 0, back: e.ba.length > 0, label: E.length <= 12 && !covered(e, relLabel(v, e.ab.length + e.ba.length)) ? relLabel(v, e.ab.length + e.ba.length) : "" };
    });
    return '<div class="fsw">' + fsHead("Key concepts in this stage · " + head + " · " + plural(edges.length, "link")) + svgGraph(W, H, nodes, edges, "j") + looseHtml + "</div>";
  }
  /* Lanes: one lane per area, its top concepts as bars from the first to the last stage they are active in (tagged, or
     obligations there). Segment shade = obligations at that stage against the largest such count on the chart (an instance
     without obligations: one fill); a spanned stage the concept is not active in = thin line. Connectors: relations between
     drawn concepts at the first stage both are active in, capped per lane pair (EM.journeyLanes). */
  function journeyLanesHtml(M) {
    var L = EM.journeyLanes(M, { top: 5, cap: 3 }), nS = L.stages.length;
    if (!nS) return '<p class="empty">–</p>';
    /* Connectors are drawn for the selected concept only (route param sel = its key); none selected = none drawn. */
    var selKey = R.params.get("sel") || "", sel = null;
    L.lanes.forEach(function (l) { l.items.forEach(function (x) { if (x.c.key === selKey) sel = x; }); });
    var shownLinks = sel ? L.all.filter(function (p) { return p.a === sel || p.b === sel; }) : [];
    /* neighbours of the selected concept that are not on the drawing (not among the lane's top, or no shared active stage) */
    var offDraw = sel ? EM.neighbours(sel.c).length - shownLinks.length : 0;
    var vw = Math.max(320, ($("#view") || document.body).clientWidth - 40);
    var W = Math.round(Math.max(vw, 16 + nS * 112)), PX = 8, CW = (W - 2 * PX) / nS, HEAD = 40, LH = 30, ROW = 32, LGAP = 12, CH = 6.4;
    var maxN = 0; L.lanes.forEach(function (l) { l.items.forEach(function (x) { x.per.forEach(function (p) { maxN = Math.max(maxN, p.n); }); }); });
    function cx(i) { return PX + i * CW; }
    /* Each concept takes a row slot from its bar start to the end of its bar or label, whichever is further; rows are filled
       first-fit in rank order, so short bars share a row. A label that would run past the right edge ends there instead. */
    L.lanes.forEach(function (l) {
      var rows = [];
      l.items.forEach(function (x) {
        var x0 = cx(x.first) + 2, x1 = cx(x.last + 1) - 2, full = x.c.shown, lw = full.length * CH + 6, maxW = W - 2 * PX;
        if (lw > maxW) { var keep = Math.max(4, Math.floor((maxW - 6) / CH) - 1); full = full.slice(0, keep) + "…"; lw = full.length * CH + 6; }
        var lx = x0, anchor = "start";
        if (x0 + lw > W - PX) { lx = Math.max(PX, x1); anchor = "end"; if (lx - lw < PX) { lx = PX; anchor = "start"; } }
        var s0 = Math.min(x0, anchor === "end" ? lx - lw : lx), s1 = Math.max(x1, anchor === "end" ? lx : lx + lw);
        x.x0 = x0; x.x1 = x1; x.lx = lx; x.anchor = anchor; x.text = full;
        var r = 0; while (rows[r] && rows[r].some(function (iv) { return s0 < iv[1] + 10 && iv[0] < s1 + 10; })) r++;
        (rows[r] = rows[r] || []).push([s0, s1]); x.row = r;
      });
      l.rows = Math.max(1, rows.length);
    });
    var y = HEAD;
    L.lanes.forEach(function (l) { l.y = y; l.h = LH + l.rows * ROW + 6; l.items.forEach(function (x) { x.by = y + LH + x.row * ROW + 18; }); y += l.h + LGAP; });
    var H = y;
    var o = '<svg class="lanes' + (sel ? " sel" : "") + '" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="Concepts by area across the stages">';
    /* empty space under everything: a click there clears the selection */
    if (sel) o += '<a href="' + here({ sel: null }) + '" class="lclr"><rect x="0" y="0" width="' + W + '" height="' + H + '" fill="transparent"/></a>';
    /* columns: alternating background, head links to the stage view */
    L.stages.forEach(function (s, i) {
      if (i % 2) o += '<rect x="' + cx(i).toFixed(1) + '" y="' + (HEAD - 6) + '" width="' + CW.toFixed(1) + '" height="' + (H - HEAD + 6) + '" fill="#F4F6FA"/>';
      o += '<a href="' + link(["j", s]) + '" class="lh"><title>' + esc((STAGE_DEF.get(s) || {}).label || cap(s)) + '</title><text x="' + (cx(i) + CW / 2).toFixed(1) + '" y="22" text-anchor="middle"><tspan class="ln">' + (i + 1) + "</tspan> " + esc((STAGE_DEF.get(s) || {}).label || cap(s)) + "</text></a>";
    });
    /* lane frames and heads */
    L.lanes.forEach(function (l) {
      var a = l.area, col = AC[a.id] || AC.other;
      o += '<line x1="0" x2="' + W + '" y1="' + (l.y - LGAP / 2).toFixed(1) + '" y2="' + (l.y - LGAP / 2).toFixed(1) + '" stroke="#DCE2EB"/>' +
        '<rect x="0" y="' + (l.y + 4) + '" width="4" height="' + (l.h - 8) + '" fill="' + col + '"/>' +
        '<text class="lt" x="' + (PX + 4) + '" y="' + (l.y + 17) + '"><a href="' + link(["a", a.id]) + '"><tspan class="la" fill="' + col + '">' + esc(a.id === "other" || a.id.toLowerCase() === a.name.toLowerCase() ? "" : a.id) + "</tspan> " + esc(a.name) + "</a>" +
        (l.n ? '<tspan class="lm"> · ' + l.items.length + " of " + plural(l.n, "concept") + "</tspan>" : "") +
        (l.more > 0 ? ' <a href="' + link(["a", a.id]) + '" class="lmore"><tspan>' + l.more + " more ›</tspan></a>" : "") + "</text>";
    });
    /* connectors: spread inside their stage column, drawn under the bars */
    var perCol = new Map(); shownLinks.forEach(function (p) { perCol.set(p.stage, (perCol.get(p.stage) || 0) + 1); });
    var seen = new Map(), dots = "";
    o += '<g class="lks">';
    shownLinks.forEach(function (p) {
      var k = seen.get(p.stage) || 0; seen.set(p.stage, k + 1);
      var x = cx(p.stage) + CW * (0.18 + 0.64 * (k + 0.5) / perCol.get(p.stage)), y1 = p.a.by, y2 = p.b.by, bend = Math.min(26, 8 + Math.abs(y2 - y1) / 12);
      var t = p.rels.map(function (r) { return r.from.shown + " " + verbText(r.verb) + " " + r.to.shown + provSuffix(r); }).join("\n");
      var d = y1 === y2 ? "M" + (x - 12).toFixed(1) + " " + y1 + " Q" + x.toFixed(1) + " " + (y1 - 14) + " " + (x + 12).toFixed(1) + " " + y1
        : "M" + x.toFixed(1) + " " + y1 + " C" + (x + bend).toFixed(1) + " " + y1 + " " + (x + bend).toFixed(1) + " " + y2 + " " + x.toFixed(1) + " " + y2;
      o += '<g class="lk"><title>' + esc(t) + '</title><path d="' + d + '"/></g>';
      dots += '<circle cx="' + (y1 === y2 ? x - 12 : x).toFixed(1) + '" cy="' + y1 + '" r="2.6"/><circle cx="' + (y1 === y2 ? x + 12 : x).toFixed(1) + '" cy="' + y2 + '" r="2.6"/>';
    });
    o += "</g>";
    /* bars */
    L.lanes.forEach(function (l) {
      var col = AC[l.area.id] || AC.other;
      if (!l.items.length) { o += '<text class="lm" x="' + (PX + 8) + '" y="' + (l.y + LH + 16) + '">–</text>'; return; }
      l.items.forEach(function (x) {
        var t = x.c.shown + " · " + x.per.map(function (p, i) { return p.active ? cap(L.stages[i]) + (p.n ? " " + p.n : "") : ""; }).filter(Boolean).join(" · ");
        /* a bar selects its concept (again: clears); the entity page is linked from the selection line above the drawing */
        var on = x === sel, nb = sel && !on && shownLinks.some(function (p) { return p.a === x || p.b === x; });
        o += '<a href="' + here({ sel: on ? null : x.c.key }) + '" class="lb' + (on ? " on" : nb ? " nb" : "") + '" data-l="' + esc(l.area.id) + '" data-k="' + esc(x.c.key) + '"><title>' + esc(t) + "</title>";
        for (var i = x.first; i <= x.last; i++) {
          var p = x.per[i], sx = cx(i) + (i === x.first ? 2 : 0), ex = cx(i + 1) - (i === x.last ? 2 : 0);
          if (p.active) {
            var al = maxN ? (p.n ? 0.3 + 0.7 * Math.sqrt(p.n / maxN) : 0.18) : 0.6;
            o += '<rect class="sg" x="' + sx.toFixed(1) + '" y="' + (x.by - 5) + '" width="' + Math.max(1, ex - sx - (i < x.last ? 1 : 0)).toFixed(1) + '" height="10" rx="2" fill="' + col + '" fill-opacity="' + al.toFixed(2) + '"' + (i === x.dom ? ' stroke="' + col + '" stroke-width="1.5"' : "") + "/>";
          } else o += '<rect x="' + sx.toFixed(1) + '" y="' + (x.by - 1) + '" width="' + (ex - sx).toFixed(1) + '" height="2" fill="' + col + '" fill-opacity="0.45"/>';
        }
        o += '<text class="bl" x="' + x.lx.toFixed(1) + '" y="' + (x.by - 8) + '"' + (x.anchor === "end" ? ' text-anchor="end"' : "") + ">" + esc(x.text) + (x.core ? ' <tspan class="bc">core</tspan>' : "") + "</text></a>";
      });
    });
    o += '<g class="lkd">' + dots + "</g></svg>";
    var notDrawn = L.hidden + L.noStage;
    return '<div class="k2">' + plural(L.lanes.reduce(function (t, l) { return t + l.items.length; }, 0), "concept") + " · " + plural(L.links.length, "link") +
      (notDrawn ? " · " + notDrawn + " not drawn" : "") + '</div>' +
      (sel ? '<p class="lsel">' + eLink(sel.c, { tag: false }) + ' <span class="mute">· ' + plural(shownLinks.length, "link") + (offDraw > 0 ? ' · <a href="' + link(["e", sel.c.key, "relations"]) + '">' + offDraw + " more related concepts not on the drawing</a>" : "") + "</span></p>" : "") +
      '<div class="lnw">' + o + "</div>";
  }
  function viewJourney(M, stage) {
    if (stage && STAGES.indexOf(stage) < 0) stage = "";
    var h = crumb(stage ? [["Domain", link(["d"])], ["Journey", link(["j"])], [cap(stage)]] : [["Domain", link(["d"])], ["Journey"]]) + '<div class="main">' + stageStrip(stage);
    var areas = M.areas.filter(function (a) { return a.id !== "other"; }).concat(M.areas.filter(function (a) { return a.id === "other"; }));
    if (!stage) {
      /* Overview: heatmap (default) or lanes (r=sl). */
      var mode = R.params.get("r") === "sl" ? "sl" : "hm";
      h += '<div class="facet"><span class="fl">View</span>' + [["hm", "Heatmap"], ["sl", "Lanes"]].map(function (x) {
        return '<a class="fc' + (mode === x[0] ? " on" : "") + '" href="' + here({ r: x[0] === "hm" ? null : x[0] }) + '">' + x[1] + "</a>";
      }).join("") + "</div>";
      if (mode === "sl") return h + journeyLanesHtml(M) + "</div>";
      /* Heatmap: stages across, areas down. Shade = concepts related to the stage; text = leading names (stageRank order), obligations, must. */
      var cells = new Map(), max = 1, NAMES = 6;
      areas.forEach(function (a) {
        var cls = M.classes.filter(function (c) { return c.areaId === a.id; });
        STAGES.forEach(function (s) {
          var top = stageRank(cls, s), ob = 0, must = 0;
          cls.forEach(function (c) { c.obls.forEach(function (o) { if (o.stage === s) { ob++; if (o.strength === "must") must++; } }); });
          cells.set(a.id + "|" + s, { top: top, ob: ob, must: must }); max = Math.max(max, top.length);
        });
      });
      h += '<div class="jmw"><table class="t jm hm"><tr><th></th>' + STAGES.map(function (s) { return '<th><a href="' + link(["j", s]) + '">' + esc((STAGE_DEF.get(s) || {}).label || cap(s)) + "</a></th>"; }).join("") + "</tr>";
      areas.forEach(function (a) {
        h += '<tr><td><a href="' + link(["a", a.id]) + '">' + areaTag(a.id) + " " + esc(a.name) + "</a></td>" + STAGES.map(function (s) {
          var x = cells.get(a.id + "|" + s);
          if (!x.top.length) return '<td class="mute">–</td>';
          var al = (0.05 + 0.5 * Math.sqrt(x.top.length / max)).toFixed(2), gs = wordGroups(x.top), shown = gs.slice(0, NAMES);
          var rest = x.top.length - shown.reduce(function (t, g) { return t + g.items.length; }, 0), at = link(["j", s], { ar: a.id }), n = x.top.length;
          return '<td style="background:rgba(58,110,165,' + al + ')"><a class="hc" href="' + at + '"><b>' + n + "</b> " + (n === 1 ? "concept" : "concepts") + "</a>" +
            '<span class="hn">' + shown.map(function (g) {
              return g.items.length > 1 ? '<a href="' + link(["w", g.stem]) + '">' + esc(g.stem) + " ×" + g.items.length + "</a>" : '<a href="' + link(["e", g.items[0].c.key]) + '">' + esc(g.stem) + "</a>";
            }).join("") + "</span>" +
            (rest > 0 ? '<a class="hmore" href="' + at + '">' + rest + " more ›</a>" : "") +
            '<span class="ho">' + plural(x.ob, "obligation") + (x.must ? " · " + x.must + " must" : "") + "</span></td>";
        }).join("") + "</tr>";
      });
      return h + "</table></div></div>";
    }
    var i = STAGES.indexOf(stage), def = STAGE_DEF.get(stage) || {}, f = F();
    var all = M.obls.filter(function (o) { return o.stage === stage; });
    h += '<div class="jhead"><h2><small>' + (i + 1) + "</small> " + esc(def.label || cap(stage)) + "</h2>" + (def.definition ? '<p class="jd">' + esc(def.definition) + "</p>" : "") +
      '<p class="jo">' + (all.length ? strengthChips(all, function (v) { return link(["d", "obligations"], { os: stage, vb: v }); }) + ' <a href="' + link(["d", "obligations"], { os: stage }) + '">all ' + all.length + " ›</a>" : "–") + "</p>" +
      '<p class="jpn">' + (i ? '<a href="' + link(["j", STAGES[i - 1]]) + '">‹ ' + esc(cap(STAGES[i - 1])) + "</a>" : "") + (i < STAGES.length - 1 ? '<a href="' + link(["j", STAGES[i + 1]]) + '">' + esc(cap(STAGES[i + 1])) + " ›</a>" : "") + "</p></div>";
    var shown = areas.filter(function (a) { return !f.ar || a.id === f.ar; }), stageTop = [];
    h += '<div class="facet"><span class="fl">Area</span><a class="fc' + (f.ar ? "" : " on") + '" href="' + here({ ar: null }) + '">All</a>' +
      areas.map(function (a) { return '<a class="fc' + (f.ar === a.id ? " on" : "") + '" href="' + here({ ar: a.id }) + '">' + areaTag(a.id) + " " + esc(a.name) + "</a>"; }).join("") + "</div>";
    h += stageGraph(M, stage, shown);
    var one = shown.length === 1, NK = one ? 999 : 8;
    h += '<div class="ja' + (one ? " one" : "") + '">';
    shown.forEach(function (a) {
      var cls = M.classes.filter(function (c) { return c.areaId === a.id; }), top = stageRank(cls, stage);
      var obl = all.filter(function (o) { return o.cls.areaId === a.id; });
      if (!top.length && !obl.length) return;
      stageTop = stageTop.concat(top.slice(0, 5).map(function (x) { return x.c; }));
      var legal = obl.filter(function (o) { return o.strength === "must" && oblKind(o) === "legal"; }).slice(0, one ? 8 : 2);
      var lc = top.filter(function (x) { return x.c.trans.length || x.c.states.length; }).slice(0, one ? 99 : 3);
      h += '<section class="js"><h3><a href="' + link(["a", a.id]) + '">' + areaTag(a.id) + " " + esc(a.name) + "</a></h3>" +
        '<div class="jk">Concepts · ' + top.length + '</div>' + wordList(top, NK) +
        '<div class="jk">Obligations</div><p class="jo">' + (obl.length ? strengthChips(obl, function (v) { return link(["a", a.id, "obligations"], { os: stage, vb: v }); }) + ' <a href="' + link(["a", a.id, "obligations"], { os: stage }) + '">all ' + obl.length + " ›</a>" : "–") + "</p>" +
        (legal.length ? '<div class="jk">Legal: must</div><div class="jql">' + legal.map(function (o) {
          return '<div class="jq">' + (o.q ? esc(plain(o.q).slice(0, 160)) + (o.q.length > 160 ? "…" : "") : qt("", o.srcs[0])) + '<span class="loc">' + srcLink(o.srcs[0]) + kindTag(o.srcs[0]) + " · " + eLink(o.cls, { tag: false }) + "</span></div>";
        }).join("") + "</div>" : "") +
        (lc.length ? '<div class="jk">Status models</div><p>' + lc.map(function (x) { return '<a href="' + link(["e", x.c.key, "lifecycle"]) + '">' + esc(x.c.shown) + "</a> " + '<span class="mute">' + plural(x.c.states.length, "state") + "</span>"; }).join(" · ") + "</p>" : "") +
        "</section>";
    });
    h += "</div>";
    if (one) h += dotGrid(M, shown[0].id, stage);
    /* Hand-over: relations between this stage's key concepts and the next stage's. */
    if (i < STAGES.length - 1) {
      var nx = STAGES[i + 1], cur = new Set(stageTop), nxt = new Set();
      shown.forEach(function (a) { stageRank(M.classes.filter(function (c) { return c.areaId === a.id; }), nx).slice(0, 5).forEach(function (x) { nxt.add(x.c); }); });
      var links = M.rels.filter(function (r) { return r.from !== r.to && ((cur.has(r.from) && nxt.has(r.to)) || (nxt.has(r.from) && cur.has(r.to))); }).slice(0, 8);
      var seq = (M.sequence || []).filter(function (q) { return q.a === stage && q.b === nx; });
      h += '<div class="k2">Hand-over to <a href="' + link(["j", nx]) + '">' + esc(cap(nx)) + "</a></div>" +
        (links.length ? links.map(function (r) { return '<div class="jl">' + eLink(r.from) + " <b>" + esc(verbText(r.verb)) + "</b> " + eLink(r.to) + (r.prov.length ? ' <span class="mute">(Provenance: ' + esc(r.prov.join("; ")) + ")</span>" : "") + "</div>"; }).join("") : "") +
        (seq.length ? '<details class="ev"><summary>' + plural(seq.length, "source statement") + " ▸</summary>" + seq.map(function (q) { return '<div class="evq">' + qt(q.q, q.src) + '<span class="loc">' + srcLink(q.src) + kindTag(q.src) + (q.rec ? " · " + esc(q.rec) : "") + "</span></div>"; }).join("") + "</details>" : "") +
        (!links.length && !seq.length ? '<p class="empty">–</p>' : "");
    }
    return h + "</div>";
  }

  /* ---------- one name, all meanings ---------- */
  function viewFamily(M, stem) {
    var sl = String(stem || "").toLowerCase(), fam = M.classes.filter(function (c) { return c.stem.toLowerCase() === sl; });
    var h = crumb([["Domain", link(["d"])], ['"' + esc(stem) + '" · ' + plural(fam.length, "meaning")]]) + '<div class="main">';
    if (!fam.length) return h + '<p class="empty">–</p></div>';
    var kOrd = function (c) { var i = KIND_ORDER.indexOf(sKind(c.defSrc)); return i < 0 ? 9 : i; };
    fam.sort(function (a, b) { return kOrd(a) - kOrd(b) || a.label.localeCompare(b.label); });
    var set = new Set(fam), between = M.rels.filter(function (r) { return set.has(r.from) && set.has(r.to) && r.from !== r.to; });
    h += '<div class="k2">By source type of the definition</div><table class="t meta fk">' + KIND_ORDER.filter(Boolean).concat(["none"]).map(function (k) {
      var xs = fam.filter(function (c) { return (sKind(c.defSrc) || "none") === k; });
      return xs.length ? "<tr><td>" + esc(KIND_LABEL[k] || "Type not stated") + "</td><td>" + xs.map(function (c) {
        return eLink(c) + (c.def ? ' <span class="mute">– ' + esc(plain(c.def).split(/(?<=\.)\s/)[0].slice(0, 110)) + "</span>" : "");
      }).join("<br>") + "</td></tr>" : "";
    }).join("") + "</table>";
    h += '<div class="k2">Relations between these meanings</div>' + (between.length ? between.map(function (r) { return "<p>" + eLink(r.from) + " <b>" + esc(r.verb) + "</b> " + eLink(r.to) + " " + ev(r) + "</p>"; }).join("") : '<p class="empty">–</p>');
    h += '<div class="vv fam">' + fam.map(function (c) {
      var by = new Map(); c.obls.forEach(function (o) { by.set(o.strength, (by.get(o.strength) || 0) + 1); });
      var kinds = new Map(); EM.classSources(c).forEach(function (id) { var k = sKind(id) || "none"; kinds.set(k, (kinds.get(k) || 0) + 1); });
      return '<div class="vcol"><h3>' + eLink(c) + "</h3>" + (c.defSrc ? '<div class="mute">Defined by ' + srcLink(c.defSrc) + kindTag(c.defSrc) + "</div>" : "") +
        (c.def ? '<div class="def" style="margin-top:6px">' + esc(plain(c.def).slice(0, 360)) + (c.def.length > 360 ? "…" : "") + "</div>" : "") +
        '<table class="t meta" style="margin-top:10px">' +
        "<tr><td>Sources</td><td>" + (kinds.size ? Array.from(kinds.entries()).map(function (e) { return esc(KIND_LABEL[e[0]] || "Type not stated") + " " + e[1]; }).join(" · ") : "–") + "</td></tr>" +
        "<tr><td>Fields</td><td>" + (c.fields.length ? '<span class="mute">' + c.fields.length + '</span><ul class="fl1 mono">' + c.fields.map(function (x) { return "<li>" + wbr(x.name) + "</li>"; }).join("") + "</ul>" : "–") + "</td></tr>" +
        "<tr><td>States</td><td>" + (c.states.length ? c.states.map(function (s) { return wbr(s.name); }).join(" · ") : "–") + (c.trans.length ? ' · <a href="' + link(["e", c.key, "lifecycle"]) + '">' + plural(c.trans.length, "transition") + " ›</a>" : "") + "</td></tr>" +
        "<tr><td>Obligations</td><td>" + (c.obls.length ? STRENGTH.filter(function (x) { return by.get(x[0]); }).map(function (x) { return '<span class="vb ' + x[0] + '">' + esc(x[1]) + "</span> " + by.get(x[0]); }).join(" ") + ' · <a href="' + link(["e", c.key, "obligations"]) + '">open ›</a>' : "–") + "</td></tr>" +
        "<tr><td>Relations</td><td>" + (c.rels.length ? '<a href="' + link(["e", c.key, "relations"]) + '">' + c.rels.length + " ›</a>" : "–") + "</td></tr></table></div>";
    }).join("") + "</div></div>";
    return h;
  }

  /* ---------- search ---------- */
  function index(M) {
    if (searchIdx) return searchIdx;
    var ms = new window.MiniSearch({ fields: ["label", "text"], storeFields: ["kind", "ref"], searchOptions: { prefix: true, fuzzy: function (t) { return t.length >= 8 ? 1 : false; }, boost: { label: 4 } } });
    var docs = [];
    M.all.forEach(function (c, i) { docs.push({ id: "c" + i, label: c.label, text: c.def, kind: "c", ref: i }); });
    M.fields.forEach(function (f, i) { docs.push({ id: "f" + i, label: f.name, text: f.desc, kind: "f", ref: i }); });
    M.states.forEach(function (s, i) { docs.push({ id: "s" + i, label: s.name, text: s.desc, kind: "s", ref: i }); });
    ms.addAll(docs);
    return (searchIdx = ms);
  }
  function search(M, q, inArea, max) {
    var out = { c: [], f: [], s: [] };
    if (!q || !q.trim()) return out;
    var ql = q.trim().toLowerCase();
    index(M).search(q.trim()).forEach(function (r) {
      var o = r.kind === "c" ? M.all[r.ref] : r.kind === "f" ? M.fields[r.ref] : M.states[r.ref];
      var cls = r.kind === "c" ? o : o.cls;
      if (inArea && cls.areaId !== inArea) return;
      out[r.kind].push(o);
    });
    // exact names first, then the index ranking
    out.c.sort(function (a, b) { return (b.stem.toLowerCase() === ql) - (a.stem.toLowerCase() === ql); });
    out.c = out.c.slice(0, max); out.f = out.f.slice(0, max); out.s = out.s.slice(0, max);
    return out;
  }
  var ddSel = -1;
  function renderDropdown() {
    var M = model(), q = $("#q").value, dd = $("#dd");
    if (!q.trim()) { dd.hidden = true; return; }
    var inA = R.parts[0] === "a" ? R.parts[1] : (R.parts[0] === "s" ? R.params.get("in") : null);
    var res = search(M, q, inA, 400), top = res.c.slice(0, 8);
    ddSel = -1;
    dd.innerHTML = top.map(function (c) {
      return '<a class="r" href="' + link(["e", c.key]) + '"><span class="e">' + esc(c.stem) + "</span>" + (c.qual ? ' <span class="qual">[' + esc(c.qual) + "]</span>" : "") + " " + areaTag(c.areaId) +
        ' <span class="mute">· ' + plural(c.fields.length, "field") + '</span><div class="d">' + esc(plain(c.def)) + "</div></a>";
    }).join("") + '<div class="f">' + (res.c.length ? '<a href="' + link(["s", q.trim()], { in: inA || null }) + '">Show all ' + plural(res.c.length, "class", "classes") + " ›</a>" : "No class") +
      (res.f.length || res.s.length ? " · also " + plural(res.f.length, "field") + " · " + plural(res.s.length, "state") : "") +
      (inA ? ' · <a href="' + link(["s", q.trim()]) + '">Search all areas</a>' : "") + "</div>";
    dd.hidden = false;
  }

  /* ---------- top bar ---------- */
  function updateTop() {
    var inA = R.parts[0] === "a" ? R.parts[1] : null;
    $("#q").placeholder = inA ? "Search in " + inA : "Search all areas";
  }

  /* ---------- peek ---------- */
  var peekT = null, fine = window.matchMedia && window.matchMedia("(pointer:fine)").matches;
  function hidePeek() { clearTimeout(peekT); var p = $("#peek"); if (p) p.hidden = true; }
  function showPeek(el) {
    var M = model(), c = M.byKey.get(el.getAttribute("data-k"));
    if (!c) return;
    var p = $("#peek"), r = el.getBoundingClientRect();
    p.innerHTML = "<b>" + esc(c.stem) + "</b>" + (c.qual ? ' <span class="qual">[' + esc(c.qual) + "]</span>" : "") + " " + areaTag(c.areaId) +
      (c.def ? '<div class="pd">' + rich(c.def) + "</div>" : "") + '<div class="mute">' + plural(c.degree, "relation") + " · " + plural(c.fields.length, "field") +
      (c.states.length ? " · " + plural(c.states.length, "state") : "") + (c.defSrc ? " · " + esc(c.defSrc) : "") + "</div>";
    p.hidden = false;
    var left = Math.min(window.scrollX + r.left, window.scrollX + document.documentElement.clientWidth - 345);
    p.style.left = Math.max(8, left) + "px";
    p.style.top = (window.scrollY + r.bottom + 6) + "px";
  }

  /* ---------- render + events ---------- */
  function render() {
    R = parse();
    var M = model(), p = R.parts, html;
    STAGES = M.stages; STAGE_DEF = M.stageDef;
    hidePeek(); $("#dd").hidden = true;
    document.body.classList.remove("fs-lock");
    if (!p.length || p[0] === "d") html = viewDomain(M, TAB_IDS.indexOf(p[1]) >= 0 ? p[1] : "overview");
    else if (p[0] === "a") html = viewArea(M, p[1], TAB_IDS.indexOf(p[2]) >= 0 ? p[2] : "overview");
    else if (p[0] === "e") html = viewEntity(M, p[1], TAB_IDS.indexOf(p[2]) >= 0 ? p[2] : "overview");
    else if (p[0] === "s") { html = viewSearch(M, p[1] || ""); $("#q").value = p[1] || ""; }
    else if (p[0] === "src") html = viewSource(M, p[1]);
    else if (p[0] === "j") html = viewJourney(M, p[1] || "");
    else if (p[0] === "w") html = viewFamily(M, p[1] || "");
    else html = viewDomain(M, "overview");
    $("#view").innerHTML = html;
    updateTop();
    var path = p.join("/");
    if (path !== lastPath) { window.scrollTo(0, 0); lastPath = path; }
    var title = p[0] === "e" && M.byKey.get(p[1]) ? M.byKey.get(p[1]).shown : p[0] === "a" ? areaName(M, p[1]) : p[0] === "j" ? (p[1] ? cap(p[1]) + " · Journey" : "Journey") : p[0] === "w" ? p[1] : "Domain";
    document.title = title + " · " + TITLE;
  }

  document.addEventListener("click", function (ev) {
    var t = ev.target.closest("[data-act],[data-href]");
    if (!t) {
      if (!ev.target.closest(".q")) $("#dd").hidden = true;
      var hm = $("#hmenu"); if (hm && !ev.target.closest(".came")) hm.hidden = true;
      return;
    }
    if (t.hasAttribute("data-href")) { ev.preventDefault(); go(t.getAttribute("data-href")); return; }
    var act = t.getAttribute("data-act"), k = t.getAttribute("data-k");
    ev.preventDefault();
    if (act === "more") { var key = t.getAttribute("data-key"); limits[key] = (limits[key] || PAGE) + PAGE; render(); }
    else if (act === "exp" || act === "grow") {
      var store = act === "exp" ? expanded : grown, owner = R.parts[1], s = store.get(owner) || new Set();
      if (s.has(k)) s.delete(k); else s.add(k);
      store.set(owner, s); render();
    } else if (act === "fs") {
      var w = t.closest(".fsw"), on = !w.classList.contains("fs-on");
      w.classList.toggle("fs-on", on); document.body.classList.toggle("fs-lock", on);
      t.textContent = on ? "✕ Close" : "⤢ Full screen";
    } else if (act === "back") history.back();
    else if (act === "hist") { var m = $("#hmenu"); if (m) m.hidden = !m.hidden; }
    else if (act === "fopen") t.closest(".fbar").classList.toggle("fopen");
  });
  document.addEventListener("change", function (ev) {
    var s = ev.target.closest("select[data-f]");
    if (!s) return;
    var x = {}; x[s.getAttribute("data-f")] = s.value || null;
    go(here(x));
  });
  document.addEventListener("keydown", function (ev) {
    if (ev.key === "Escape") {
      var fs = $(".fsw.fs-on");
      if (fs) { fs.classList.remove("fs-on"); document.body.classList.remove("fs-lock"); var b = $(".fsb", fs); if (b) b.textContent = "⤢ Full screen"; }
      $("#dd").hidden = true; hidePeek();
    }
    if (ev.key === "/" && document.activeElement !== $("#q") && !/input|select|textarea/i.test(document.activeElement.tagName)) { ev.preventDefault(); $("#q").focus(); }
  });
  var qT = null;
  $("#q").addEventListener("input", function () { clearTimeout(qT); qT = setTimeout(renderDropdown, 120); });
  $("#q").addEventListener("focus", function () { if ($("#q").value.trim()) renderDropdown(); });
  $("#q").addEventListener("keydown", function (ev) {
    var items = Array.from(document.querySelectorAll("#dd .r"));
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault(); if (!items.length) return;
      ddSel = (ddSel + (ev.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items.forEach(function (x, i) { x.classList.toggle("hi", i === ddSel); });
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      if (ddSel >= 0 && items[ddSel]) go(items[ddSel].getAttribute("href"));
      else if ($("#q").value.trim()) go(link(["s", $("#q").value.trim()], { in: R.parts[0] === "a" ? R.parts[1] : null }));
      $("#dd").hidden = true; $("#q").blur();
    }
  });
  if (fine) {
    document.addEventListener("mouseover", function (ev) {
      var a = ev.target.closest("a[data-k]");
      if (!a || a.closest("#dd") || a.closest(".grow") || a.closest(".ehead h2")) return;
      clearTimeout(peekT); peekT = setTimeout(function () { showPeek(a); }, 450);
    });
    document.addEventListener("mouseout", function (ev) { if (ev.target.closest("a[data-k]")) hidePeek(); });
  }
  /* Drag boxes in any graph: the box follows the pointer, its links follow the box. A drag never opens the link. */
  var drag = null, dragged = false;
  document.addEventListener("pointerdown", function (ev) {
    var a = ev.target.closest && ev.target.closest("svg.g a[data-i]"); if (!a || ev.button) return;
    var svg = a.ownerSVGElement, m = svg.getScreenCTM().inverse(), pt = svg.createSVGPoint(); pt.x = ev.clientX; pt.y = ev.clientY; pt = pt.matrixTransform(m);
    drag = { a: a, svg: svg, m: m, sx: pt.x, sy: pt.y, x0: +a.dataset.x, y0: +a.dataset.y, moved: false }; dragged = false;
  });
  document.addEventListener("pointermove", function (ev) {
    if (!drag) return;
    var pt = drag.svg.createSVGPoint(); pt.x = ev.clientX; pt.y = ev.clientY; pt = pt.matrixTransform(drag.m);
    var dx = pt.x - drag.sx, dy = pt.y - drag.sy;
    if (!drag.moved && dx * dx + dy * dy < 16) return;
    if (!drag.moved) { drag.moved = true; try { drag.a.setPointerCapture(ev.pointerId); } catch (e) { /* not capturable */ } hidePeek(); }
    ev.preventDefault();
    var a = drag.a, i = a.dataset.i; a.dataset.x = drag.x0 + dx; a.dataset.y = drag.y0 + dy; a.setAttribute("transform", "translate(" + dx.toFixed(1) + " " + dy.toFixed(1) + ")");
    var node = function (k) { var n = drag.svg.querySelector('a[data-i="' + k + '"]'); return { x: +n.dataset.x, y: +n.dataset.y, w: +n.dataset.w, h: +n.dataset.h }; };
    drag.svg.querySelectorAll('.ge[data-a="' + i + '"],.ge[data-b="' + i + '"],text.gl[data-a="' + i + '"],text.gl[data-b="' + i + '"]').forEach(function (g) {
      var p = node(g.dataset.a), q = node(g.dataset.b), p1 = clip(p.x, p.y, q.x, q.y, p.w / 2 + 2, p.h / 2 + 2), p2 = clip(q.x, q.y, p.x, p.y, q.w / 2 + 2, q.h / 2 + 2);
      if (g.tagName.toLowerCase() === "text") { var t = 0.5; g.setAttribute("x", (p1[0] + (p2[0] - p1[0]) * t).toFixed(1)); g.setAttribute("y", (p1[1] + (p2[1] - p1[1]) * t + 4).toFixed(1)); return; }
      g.querySelectorAll("line").forEach(function (l) { l.setAttribute("x1", p1[0].toFixed(1)); l.setAttribute("y1", p1[1].toFixed(1)); l.setAttribute("x2", p2[0].toFixed(1)); l.setAttribute("y2", p2[1].toFixed(1)); });
    });
  });
  document.addEventListener("pointerup", function () { if (drag) { dragged = drag.moved; drag = null; } });
  document.addEventListener("click", function (ev) { if (dragged && ev.target.closest && ev.target.closest("svg.g a")) { ev.preventDefault(); ev.stopPropagation(); } dragged = false; }, true);
  window.addEventListener("hashchange", render);
  document.addEventListener("submit", function (ev) {
    var fm = ev.target; if (!fm.classList || !fm.classList.contains("oqf")) return;
    ev.preventDefault(); var v = fm.querySelector("input").value.trim(); go(here({ oq: v || null }));
  });
  var brand = $(".brand"); if (brand) brand.textContent = TITLE;
  render();
})();
