# tests

`run.sh` runs all tests. `model_test.js` checks the explorer's model of `site/ref/data.js` against the rdflib recount
(`tools/recount.py`) and pinned numbers; `ui_test.py` renders the pages in headless Chrome.
Each test has a `--bite` mode that breaks a copy of the data and must go red. No fixtures or generated files here.
