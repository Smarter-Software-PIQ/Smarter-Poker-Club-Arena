#!/usr/bin/env bash
# Fast ~8-second pre-push Horse AST, ledger, tiny-bet, branch-exit, and determinism bundle.
# Runs all 7 fast TypeScript AST engine census laws (plus fast option declaration/ledger check)
# in a single Vitest invocation alongside check-server-test-determinism.mjs.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=8192}"
export VITEST_MAX_THREADS="${VITEST_MAX_THREADS:-3}"

AST_CENSUS_LAWS=(
  "src/engine/aPriceFacingAWagerNamesItsTournamentRead.law.test.ts"
  "src/engine/aRuntimeSourceImportsOnlyEmittedJson.law.test.ts"
  "src/engine/everyFoldOfACallKnowsTheTinyBetLine.law.test.ts"
  "src/engine/everyLeaveTableCallerClassifiesHandCount.law.test.ts"
  "src/engine/everyReferenceExitNamesItsBranch.law.test.ts"
  "src/engine/noGameOrCountIsLeftOutByEveryCaller.law.test.ts"
  "src/engine/AutoTimeBankAndTwoTimeouts.law.test.ts"
)

echo "[check-horse-ast-laws] 1/2 Running 7 fast engine AST census laws..."
(
  cd "$REPO_ROOT/server"
  npx vitest run "${AST_CENSUS_LAWS[@]}"
)

echo "[check-horse-ast-laws] 2/2 Running check-server-test-determinism.mjs..."
node "$REPO_ROOT/scripts/ci/check-server-test-determinism.mjs"

echo "[check-horse-ast-laws] PASS"
