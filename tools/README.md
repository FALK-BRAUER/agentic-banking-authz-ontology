# tools

Build and release scripts. `build.sh` regenerates the site from `ontology/`; `release_check.py` gates a release;
`recount.py` recounts the ontology with rdflib for the tests; `export.py` is the one-off export that produced `ontology/`.
Data tables: `sources.csv` (sources, licence, quote policy), `ietf-words.csv`, `exclude.csv`, `instances.json`.
No generated output here (that goes to `site/` and `build/`).
