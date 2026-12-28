#!/bin/sh
# Rebuild everything generated from ontology/: site/ref/data.js (explorer), site/download/ (Turtle + JSON-LD) and site/api/.
# Extra arguments go to build_bundle.py (e.g. --selftest). Python needs rdflib (pip install -r tools/requirements.txt);
# set PY to choose the interpreter. Node is needed for the model audit.
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
PY="${PY:-python3}"
cd "$HERE/.."
"$PY" -I tools/build_bundle.py "$@"
"$PY" -I tools/build_static.py
