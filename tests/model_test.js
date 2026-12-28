// Explorer model checks on the exported data (site/ref/data.js), ported from the explorer's model test.
// Each number is checked twice: against the independent rdflib recount of ontology/ (build/recount.json, tools/recount.py)
// and against the pinned value below (re-pinned 28 Dec 2026 on the public export of release 0.4).
// Run: node tests/model_test.js              (tests/run.sh writes build/recount.json first)
//      node tests/model_test.js --bite       every check must go red on its own broken copy of the data
"use strict";
const fs = require("fs"), path = require("path"), vm = require("vm"), assert = require("assert");
const ROOT = path.join(__dirname, "..");
const EM = require(path.join(ROOT, "site", "app", "model.js"));
const RC = JSON.parse(fs.readFileSync(path.join(ROOT, "build", "recount.json"), "utf8"));
const SOURCES = fs.readFileSync(path.join(ROOT, "tools", "sources.csv"), "utf8");

function load() {
  const ctx = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, "site", "ref", "data.js"), "utf8"), ctx);
  return ctx.window.D;
}
const D0 = load();
const PIN = {
  listed: 1187, deprecated: 10, outOfScope: 44, obligations: 3969, obligationsRefOnly: 964, obligationsMUST: 606,
  transitions: 89, initialTransitions: 25, terminalMarks: 18, notAStateMarks: 108, transitionActor: 37,
  areas: "A1:211 A2:62 A3:235 A4:41 A5:94 A6:156 A7:55 A8:123 unplaced:210", sourcesListed: 137,
  grantObligations: 2, grantDefinition: "OAUTH-GM#7", relationEvidenceWithQuote: 1035, provenanceRows: 2,
};
const policy = new Map(SOURCES.trim().split("\n").slice(1).map((l) => {
  const cols = l.match(/("([^"]|"")*"|[^,]*)(,|$)/g).map((x) => x.replace(/,$/, "").replace(/^"|"$/g, "").replace(/""/g, '"'));
  return [cols[0], cols[9]];
}));

const CHECKS = [];
function check(name, fn, bite) { CHECKS.push({ name, fn, bite }); }
const ar = (M) => M.areas.map((a) => a.id + ":" + a.classes.length).filter((x) => !x.startsWith("other:") && !x.startsWith("A9:") && !x.startsWith("out:")).join(" ");

check("one instance, titled by the config; no other instance, no absolute path in the build fields",
  (D, M) => {
    assert.deepStrictEqual([D.build.instance, D.build.title], ["ref", "Reference ontology 0.4"]);
    assert.deepStrictEqual(Object.keys(D.xlink.others), []);
    assert.ok(!/^\//.test(D.build.config) && D.ontology.files.every((f) => !/^\//.test(f.path)), "relative paths only");
  },
  (D) => { D.build.config = "/tmp/instances.json"; });

check("listed classes = recount (classes - merged - out of scope); merged hidden, out-of-scope apart",
  (D, M) => {
    assert.deepStrictEqual([M.classes.length, M.hidden.length, M.out.length], [RC.listed, RC.deprecated, RC.outOfScope]);
    assert.deepStrictEqual([M.classes.length, M.hidden.length, M.out.length], [PIN.listed, PIN.deprecated, PIN.outOfScope]);
  },
  (D) => { D.ontology.classes.pop(); });

check("area sizes = the ref:area annotations counted by rdflib",
  (D, M) => {
    assert.strictEqual(ar(M), Object.entries(RC.areas).map(([k, v]) => k + ":" + v).join(" "));
    assert.strictEqual(ar(M), PIN.areas);
  },
  (D) => { const c = D.ontology.classes.find((x) => x.areaId === "A4"); c.areaId = "A1"; c.area = "x"; });

check("obligations: every row carried; MUST as written; reference-only rows carry no quote",
  (D, M) => {
    assert.strictEqual(M.oblsAll.length, RC.obligations);
    assert.strictEqual(M.oblsAll.length, PIN.obligations);
    assert.strictEqual(M.oblsAll.filter((o) => o.verb === "MUST").length, RC.obligationsMUST);
    const refOnly = M.oblsAll.filter((o) => policy.get(o.srcs[0]) === "ref-only");
    assert.strictEqual(refOnly.length, RC.obligationsRefOnly);
    assert.strictEqual(refOnly.length, PIN.obligationsRefOnly);
    assert.ok(refOnly.every((o) => o.q === ""), "a reference-only row shows no quote");
  },
  (D) => { const o = D.ontology.obligations.find((x) => policy.get(x.src) === "ref-only"); o.q = "planted text"; });

check("every quote the model shows belongs to a quote-policy source (obligations, relation evidence, states, transitions, sequence)",
  (D, M) => {
    const bad = [];
    const recSrc = (r) => { const b = String(r || "").split(/[#@]/)[0]; for (const c of [b, b.replace(/-C08R?\d*$/, "")]) for (const x of [c, c.replace(/-(SPEC|ROW)$/, "")]) if (policy.has(x)) return x; return b; };
    M.oblsAll.forEach((o) => { if (o.q && policy.get(o.srcs[0]) !== "quote") bad.push(o.srcs[0]); });
    D.ontology.properties.forEach((p) => (p.evidence || []).forEach((e) => { if (e.quote && policy.get(recSrc(e.record)) !== "quote") bad.push(e.record); }));
    D.ontology.states.concat(D.ontology.notStates).forEach((s) => (s.evidence || []).forEach((e) => { if (e.quote && policy.get(recSrc(e.record)) !== "quote") bad.push(e.record); }));
    D.ontology.transitions.forEach((t) => { if (t.quote && policy.get(recSrc(t.record || t.sourceId)) !== "quote") bad.push(t.record); });
    D.ontology.sequence.forEach((q) => { if (q.q && policy.get(recSrc(q.src)) !== "quote") bad.push(q.src); });
    Object.values(D.ontology.annotationNodes).forEach((n) => { if (n.quote && policy.get(recSrc((n.recordId || [""])[0])) !== "quote") bad.push(n.recordId); });
    assert.deepStrictEqual(bad, []);
  },
  (D) => { const n = Object.values(D.ontology.annotationNodes).find((x) => x.recordId && policy.get(String(x.recordId[0]).split("#")[0]) === "ref-only"); n.quote = ["planted"]; });

check("lifecycle: transitions, creation transitions, terminal states, values not a state, actors (rdflib)",
  (D, M) => {
    const got = [M.transAll.length, M.transAll.filter((t) => t.initial).length, M.statesAll.filter((s) => s.terminal).length + 0,
      M.notStatesAll.length, D.ontology.transitions.filter((t) => (t.props || {}).transitionActor).length];
    assert.deepStrictEqual(got, [RC.transitions, RC.initialTransitions, RC.terminalMarks, RC.notAStateMarks, RC.transitionActor]);
    assert.deepStrictEqual(got, [PIN.transitions, PIN.initialTransitions, PIN.terminalMarks, PIN.notAStateMarks, PIN.transitionActor]);
  },
  (D) => { D.ontology.transitions.pop(); });

check("relation evidence: axioms with a quote and with a provenance sit on relation rows (rdflib axiom counts)",
  (D, M) => {
    const rows = D.ontology.properties.flatMap((p) => p.evidence || []);
    const withQ = new Set(rows.filter((e) => e.quote).map((e) => e.record + "|" + e.quote)).size;
    const axQ = D.ontology.axioms.filter((a) => a.quote).length;
    assert.ok(withQ + axQ <= RC.axiomsWithQuote && withQ > 0);
    assert.strictEqual(rows.filter((e) => e.provenance).length + D.ontology.axioms.filter((a) => a.provenance).length, RC.axiomsWithProvenance);
    assert.strictEqual(RC.axiomsWithProvenance, PIN.provenanceRows);
    assert.strictEqual(RC.axiomsWithQuote, PIN.relationEvidenceWithQuote);
  },
  (D) => { D.ontology.properties.find((p) => (p.evidence || []).some((e) => e.provenance)).evidence.forEach((e) => { delete e.provenance; }); });

check("sources: every listed source has a policy; the withdrawn source is not in the data",
  (D, M) => {
    assert.strictEqual(D.sources.length, PIN.sourcesListed);
    assert.strictEqual(D.sources.length, RC.sourcesByPolicy.quote + RC.sourcesByPolicy["ref-only"]);
    assert.ok(D.sources.every((s) => s.policy === "quote" || s.policy === "ref-only"));
    assert.ok(D.sources.every((s) => !/^sha256:/.test(s.id)));
  },
  (D) => { D.sources.push({ id: "sha256:x", policy: "drop" }); });

check("grant: definition record, area, obligations (rdflib)",
  (D, M) => {
    const g = M.byKey.get("Grant");
    assert.ok(g, "Grant is listed");
    assert.deepStrictEqual([g.obls.length, g.areaId], [RC.grant.obligations, RC.grant.area]);
    assert.deepStrictEqual(g.obls.length, PIN.grantObligations);
    const rec = (D.ontology.classes.find((c) => c.iri.endsWith("/Grant")).annotations.definitionRecord || [])[0];
    assert.strictEqual(rec, RC.grant.definitionRecord); assert.strictEqual(rec, PIN.grantDefinition);
  },
  (D) => { D.ontology.obligations = D.ontology.obligations.filter((o) => !o.cls.endsWith("/Grant")); });

check("audit: the data holds nothing the code cannot place",
  (D, M) => {
    const a = EM.audit(D);
    assert.deepStrictEqual([a.stages, a.areas, a.scopes, a.forces, a.strengths], [[], [], [], [], []]);
  },
  (D) => { D.sources[0].force = "unknown-force"; });

const bite = process.argv.includes("--bite");
let failed = 0;
for (const c of CHECKS) {
  const D = JSON.parse(JSON.stringify(D0));
  if (bite) c.bite(D);
  let ok = true, msg = "";
  try { c.fn(D, EM.build(D)); } catch (e) { ok = false; msg = e.message.split("\n")[0]; }
  if (bite) {
    console.log((ok ? "GREEN (dead check) " : "red (bites)        ") + c.name + (ok ? "" : "\n     " + msg));
    if (ok) failed++;
  } else {
    console.log((ok ? "ok   " : "FAIL ") + c.name + (ok ? "" : "\n     " + msg));
    if (!ok) failed++;
  }
}
console.log(bite ? (failed ? failed + " checks did not bite" : "every check went red on its broken copy") : (failed ? failed + " failed" : "all passed"));
process.exit(failed ? 1 : 0);
