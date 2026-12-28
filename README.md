# Agentic banking authorisation reference ontology (0.4)

A reference ontology for the authorisation of software agents (AI agents, API clients, delegated services) in
banking: who may act for whom, under which grant, mandate or consent, with which checks, through which lifecycle.
It is generated from public standards and regulations (OAuth and related IETF documents, OpenID, W3C, FIBO,
ISO 20022 RA material, MCP, A2A, NIST, EU, UK, Australian, Singapore and Indian law and supervisory texts, among
others). Every class, relation, state and obligation points to the source record it was read from.

| | |
|---|---|
| Classes | 1,241 (1,187 listed, 10 merged into others, 44 out of scope) |
| Object / datatype properties | 622 / 1,132 |
| Obligations (MUST, SHOULD, MAY … as written) | 3,969 |
| Lifecycle | 342 states, 89 transitions |
| Sources | 137 ([tools/sources.csv](tools/sources.csv)): 90 quoted, 47 cited by reference only |

## Scope

Areas: A1 entitlement & authorisation · A2 API banking, open banking & TPP · A3 identity, credentials &
authentication · A4 delegation & mandate · A5 payments & approval workflows · A6 agentic workflows · A7 evidence,
audit & records · A8 legal & regulatory · A9 digital money instruments. 210 listed classes carry no area.

Concepts evidenced only by a single bank's product documentation (e.g. signatory roles, authorisation matrix, signing groups) are not part of this public release.

## Browse

Open [`site/ref/index.html`](site/ref/index.html) through any static web server:

```sh
cd site && python3 -m http.server 8000
# http://localhost:8000/ref/index.html   explorer
# http://localhost:8000/sparql.html      SPARQL in the browser (Oxigraph, WebAssembly)
```

## Files and endpoints

All endpoints are static files; they work from any web server or file host.

| Path | Content |
|---|---|
| `ontology/reference.owl.ttl` | OWL ontology (classes, properties, restrictions, lifecycle, evidence axioms) |
| `ontology/reference.shacl.ttl` | SHACL shapes |
| `ontology/obligations.ttl` | Obligations: verb, quote or reference, section, bound concept, process stage |
| `ontology/process.ttl` | Process stages (register, discover, authorize, decide, invoke, record, revoke) |
| `ontology/iri-map.csv` | Concept IRIs with labels and areas |
| `site/download/` | The same files for download, plus `reference.owl.jsonld` (JSON-LD of the OWL file) |
| `site/api/index.json` | Every concept: IRI, local name, label, area, URL of its record |
| `site/api/concept/<LocalName>.json` | One concept: definition, super/subclasses, relations, fields, evidence |
| `site/api/source/<ID>.json` | One source: title, issuer, licence, quote policy, concepts citing it |
| `site/sparql.html` | SPARQL over the four Turtle files, in the browser |

Details: [site/api/README.md](site/api/README.md). IRIs use `https://w3id.org/agentic-banking-authz/ref/`
(prefix `ref:`); the w3id redirect is not registered yet.

## Quotes and references

Each evidence record carries the source id, section and a link. Text is quoted only where the issuer's terms allow
it (`policy` column of `tools/sources.csv`); for the other sources the record keeps the reference and no text.
Quoted text from BCBS is capped at 400 words and from each IETF document at below 1/5 of the document.

## Rebuild

```sh
pip install -r tools/requirements.txt
tools/build.sh                    # ontology/ -> site/ref/data.js, site/api/, site/download/
python3 tools/release_check.py    # forbidden content, quote policy, caps, sizes, secrets
tests/run.sh                      # recount (rdflib) vs explorer model, rendered pages (needs Chrome and node)
```

`tools/export.py` is the one-off export that produced `ontology/` from the internal release; it is kept for the
record and needs that release to run.

## Licence

- Code (tools, tests, explorer app, pages): Apache-2.0, [LICENSE](LICENSE).
- Ontology data and generated site data: CC BY 4.0, [LICENSE-DATA](LICENSE-DATA).
- Quoted excerpts are not covered by either licence; they remain © their owners: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
- Bundled MiniSearch (MIT) and Oxigraph (MIT OR Apache-2.0): see [NOTICE](NOTICE).

Not affiliated with or endorsed by any issuer of the standards, specifications or regulations cited.

Copyright 2026 rAInvent.
