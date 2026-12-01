#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR/.."

if ! command -v lake >/dev/null 2>&1 && [ -x "$HOME/.elan/bin/lake" ]; then
  export PATH="$HOME/.elan/bin:$PATH"
fi

export LEAN_NUM_THREADS="${LEAN_NUM_THREADS:-2}"

lake build FvsDocs
lake env lean --run FvsDocsMain.lean --output _out/site

test -f _out/site/html-multi/index.html
test -f _out/site/html-multi/-verso-data/blueprint-manifest.json
test -f _out/site/html-multi/-verso-data/blueprint-html-cache.json
test -f _out/site/html-multi/quick-start/index.html
test -f _out/site/html-multi/auto-track/index.html
test -f _out/site/html-multi/starter-kit/index.html
test -f _out/site/html-multi/fc-track/index.html
test -f _out/site/html-multi/crypto-track/index.html
test -f _out/site/html-multi/all-tracks/index.html
grep -q 'id="quick-start"' _out/site/html-multi/quick-start/index.html
grep -q 'id="auto-track"' _out/site/html-multi/auto-track/index.html
grep -q 'id="starter-kit"' _out/site/html-multi/starter-kit/index.html
grep -q 'id="fc-track"' _out/site/html-multi/fc-track/index.html
grep -q 'id="crypto-track"' _out/site/html-multi/crypto-track/index.html
grep -q 'id="all-tracks"' _out/site/html-multi/all-tracks/index.html
test -f _out/site/html-multi/assets/swvf-lifecycle.svg
test -f _out/site/html-multi/assets/swvf-trust-boundary.svg
test -f _out/site/html-multi/assets/fc-workflow.svg
test -f _out/site/html-multi/assets/crypto-workflow.svg
