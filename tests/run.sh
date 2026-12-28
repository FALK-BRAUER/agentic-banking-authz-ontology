#!/usr/bin/env bash
# Runs every test: export self-check (release check), independent recount, explorer model checks, rendered UI checks.
# PY = a Python with rdflib (default python3). Chrome is needed for the UI checks (CHROME=<path> to choose).
set -euo pipefail
cd "$(dirname "$0")/.."
PY="${PY:-python3}"
mkdir -p build
"$PY" -I tools/build_bundle.py --selftest
"$PY" -I tools/recount.py > build/recount.json
node tests/model_test.js
"$PY" -I tests/ui_test.py
