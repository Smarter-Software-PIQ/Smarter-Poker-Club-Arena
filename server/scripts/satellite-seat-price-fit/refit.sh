#!/bin/bash
# The refit step scripts/ops/horse-measured-table-fits.mjs runs: pages of the pull kind nlh-satellite -> samples -> table.
# Usage: refit.sh <pages dir> <work dir>   (writes <work>/samples/*.csv and <work>/out.data.ts)
set -e
H=$(cd "$(dirname "$0")" && pwd)
"${PYTHON:-python3}" "$H/sample.py" --pages "$1" --out "$2/samples"
"${PYTHON:-python3}" "$H/fit.py" --samples "$2/samples" > "$2/out.data.ts"
