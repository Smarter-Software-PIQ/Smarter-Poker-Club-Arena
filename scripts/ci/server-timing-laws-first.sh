#!/usr/bin/env bash
# A TIMING LAW IS MEASURED ALONE (2026-12-11).
#
#   (cd server && bash ../scripts/ci/server-timing-laws-first.sh <vitest command ...>)
#
# Runs one server Vitest command as two processes, one after the other:
#
#   1. SERVER_TIMING_LAWS=alone  the timing laws the command selects, one file at a
#                                time in one worker (server/src/testing/timingLaws.ts);
#   2. SERVER_TIMING_LAWS=apart  everything else it selects, in parallel as before.
#
# So a cost quotient is never read while the other test files of the same push
# compete for the machine, and each selected file still runs exactly once.
#
# WHY IT IS A WRAPPER AND NOT TWO LINES IN THE HOOK. The pre-push hook hands
# Vitest an explicit selection (changed tests, source contracts, `related`).
# Either half of a selection may be empty, and Vitest fails a run that finds no
# test file. The hook must keep failing when the WHOLE selection is empty, and
# must not fail because only one half is. This reads what the first run said:
#
#   - it found no test file: the selection holds no timing law, so the second
#     run is the original command, unchanged, with its original verdict;
#   - it failed: that is the verdict, and the second run does not start;
#   - it passed: the second run may now be empty, so it alone is given
#     --passWithNoTests (unless the command already carries it: Vitest refuses
#     the flag twice).
#
# tests/a-timing-law-is-measured-alone.law.test.ts runs this file against a
# recording Vitest for each of those cases.
set -u
if [ "$#" -eq 0 ]; then
  echo "usage: server-timing-laws-first.sh <vitest command ...>" >&2
  exit 2
fi
ca_timing_log=$(mktemp "${TMPDIR:-/tmp}/ca-timing-laws.XXXXXX") || exit 1
trap 'rm -f "$ca_timing_log"' EXIT
echo "[timing laws first] the timing laws of this selection, one file at a time in one worker:"
SERVER_TIMING_LAWS=alone "$@" 2>&1 | tee "$ca_timing_log"
ca_timing_status=${PIPESTATUS[0]}
if grep -q 'No test files found' "$ca_timing_log"; then
  echo "[timing laws first] this selection holds no timing law (that is the line above); running it as given:"
  SERVER_TIMING_LAWS=apart "$@"
  exit $?
fi
if [ "$ca_timing_status" -ne 0 ]; then
  echo "[timing laws first] a timing law failed with the machine's test workers to itself; the rest was not started."
  exit "$ca_timing_status"
fi
echo "[timing laws first] the rest of this selection, in parallel:"
# The hook already gives --passWithNoTests to a selection that holds changed tests or source contracts
# (.husky/pre-push RELATED_TEST_ARGS, SERVER_RELATED_ARGS). Vitest refuses the flag twice ("Expected a single value
# for option --passWithNoTests", 2026-12-18, PR #13693's push), so it is added only when the command lacks it.
ca_pass_empty=(--passWithNoTests)
for ca_arg in "$@"; do
  case "$ca_arg" in --passWithNoTests | --passWithNoTests=*) ca_pass_empty=() ;; esac
done
SERVER_TIMING_LAWS=apart "$@" ${ca_pass_empty[@]+"${ca_pass_empty[@]}"}
