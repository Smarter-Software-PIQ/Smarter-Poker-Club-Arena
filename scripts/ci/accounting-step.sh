#!/usr/bin/env bash
# The shell of accounting_postgres (`defaults.run.shell` in ci.yml): the step runs exactly as GitHub's own shell
# runs it, `bash -e`, unless the plan left out this very step. Any doubt runs it: no plan, no node, no answer.
# scripts/ci/accounting-suites.mjs says what the plan is.
if [ -n "${ACCOUNTING_NOT_DUE:-}" ] &&
  said=$(node "$(dirname "${BASH_SOURCE[0]}")/accounting-suites.mjs" step "$1" 2>/dev/null) && [ -n "$said" ]; then
  echo "$said"
  exit 0
fi
exec bash -e "$1"
