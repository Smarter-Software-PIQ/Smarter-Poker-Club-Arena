#!/usr/bin/env bash
# AN ORDINARY MIGRATION APPLIES, PROBES AND PROVES ON PRODUCTION'S SCHEMA
# BEFORE IT MERGES (2026-12-18; #13646/#13648 broke each other, #13672's three
# fixes each failed only after push). The shell half of
# scripts/ci/ordinary-migration-proofs.mjs, run against a THROWAWAY database
# that already holds production's schema (restore-schema-for-rehearsal.sh):
#
#   1. every ordinary migration main holds that production has not installed,
#      in version order (a failure is reported; it is not this PR's);
#   2. every ordinary migration this pull request adds or changes, in version
#      order: it must install (its DO probes run inside it), and right after it
#      installs every `-- @live-proof:` line it declares must be true;
#   3. at the end of the queue each changed file's proofs are asked again, so
#      a later file of the same pull request cannot quietly turn one false.
#
#   REHEARSAL_PSQL        psql argv prefix for the throwaway database (SQL on stdin)
#   REHEARSAL_ADMIN_PSQL  optional superuser prefix (session-guard disarm); falls back
#   MIG_DIR               main's migrations overlaid with the pull request's files
#   INSTALLED             file of 14-digit versions production holds
#   CHANGED               file of migration names the pull request adds or modifies
#   EVIDENCE              output directory
#   INSTALL_WINDOW_QUEUE_FOR_EVENING=1  also install the window queue when a window
#                         file this pull request changes touches the prime-time evening
# Exit 1 when a changed ordinary file does not install or a proof it declares
# is false; 0 otherwise.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
: "${REHEARSAL_PSQL:?}" "${MIG_DIR:?}" "${INSTALLED:?}" "${CHANGED:?}" "${EVIDENCE:?}"
read -r -a PSQL <<<"$REHEARSAL_PSQL"
if [ -n "${REHEARSAL_ADMIN_PSQL:-}" ]; then read -r -a ADMIN_PSQL <<<"$REHEARSAL_ADMIN_PSQL"; else ADMIN_PSQL=("${PSQL[@]}"); fi
TOOL="$ROOT/scripts/ci/ordinary-migration-proofs.mjs"
mkdir -p "$EVIDENCE"
SUMMARY="$EVIDENCE/summary.md"
: > "$SUMMARY"
say() { echo "$*" | tee -a "$SUMMARY" >&2; echo "$*" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"; }

PLAN="$(node "$TOOL" plan "$MIG_DIR" "$INSTALLED" "$CHANGED")"
echo "$PLAN" > "$EVIDENCE/plan.json"
mapfile -t PRE < <(jq -r '.prerequisites[]' <<<"$PLAN")
mapfile -t MINE < <(jq -r '.changed[]' <<<"$PLAN")
say "### Ordinary migrations apply, probe and prove on production's schema"
say ""
say "- queue: ${#PRE[@]} ordinary migration(s) main holds and production has not installed, then ${#MINE[@]} this pull request adds or changes."
disarm_session_guards() {
  node "$ROOT/scripts/ci/window-queue-rehearsal.mjs" disarm-session-guards \
    | "${ADMIN_PSQL[@]}" -X -q -v ON_ERROR_STOP=1 >> "$EVIDENCE/disarm-session-guards.log" 2>&1 \
    || say "- note: session guards could not be disarmed on the copy (see disarm-session-guards.log)"
}

FAIL=0
for f in "${PRE[@]}"; do
  if "${PSQL[@]}" -X -q -v ON_ERROR_STOP=1 < "$MIG_DIR/$f" > "$EVIDENCE/$f.log" 2>&1; then
    say "- queued on main \`$f\`: installed"
    disarm_session_guards
  else
    say "- queued on main \`$f\`: did not install here ($(grep -m1 -E 'ERROR' "$EVIDENCE/$f.log" | cut -c1-200)); continuing, it is not this pull request's file"
  fi
done

if [ "${#MINE[@]}" -eq 0 ]; then
  say "- this pull request adds or changes no ordinary migration that production has not installed; nothing to prove."
fi

# ask_proofs <file> <phase>: prints pass|fail|none|not-judged, writes evidence.
ask_proofs() {
  local f="$1" phase="$2" out="$EVIDENCE/$f.proofs.$2.log" verdict
  node "$TOOL" proof-sql "$MIG_DIR" "$f" | "${PSQL[@]}" -X -q > "$out" 2>&1 || true
  if verdict="$(node "$TOOL" judge "$MIG_DIR" "$f" "$out")"; then :; fi
  echo "$verdict" > "$EVIDENCE/$f.proofs.$phase.json"
  local v; v="$(jq -r '.verdict' <<<"$verdict")"
  local judged; judged="$(jq -r '[.proofs[] | select(.verdict=="not-judged")] | length' <<<"$verdict")"
  if [ "$v" = pass ] && [ "$judged" -gt 0 ]; then v=not-judged; fi
  echo "$v"
}

declare -A PROVEN=()
for f in "${MINE[@]}"; do
  if ! "${PSQL[@]}" -X -q -v ON_ERROR_STOP=1 < "$MIG_DIR/$f" > "$EVIDENCE/$f.log" 2>&1; then
    err="$(grep -m1 -E 'ERROR' "$EVIDENCE/$f.log" | cut -c1-300)"
    exempt="$(node "$ROOT/scripts/ci/window-queue-rehearsal.mjs" schema-only-exempt "$MIG_DIR" "$f" || true)"
    if [ -n "$exempt" ]; then
      say "- \`$f\` (@rehearsal-schema-only-exempt: $exempt): did not install on a schema-only copy ($err); its proofs are not asked"
    else
      FAIL=1
      say "- **REFUSED** \`$f\` does not install against production's schema with the queue ahead of it: $err"
    fi
    continue
  fi
  disarm_session_guards
  probes="$(grep -c -E '^-- @probe-for:' "$MIG_DIR/$f" || true)"
  v="$(ask_proofs "$f" after-install)"
  case "$v" in
    pass) say "- \`$f\`: installed, its probes ran ($probes @probe-for block(s)), every \`@live-proof\` is TRUE"; PROVEN[$f]=1 ;;
    not-judged)
      say "- \`$f\`: installed, its probes ran ($probes @probe-for block(s)), its \`@live-proof\` holds except conjuncts that read rows a schema-only copy does not have (NOT JUDGED):"
      jq -r '.notJudged[] | "  - " + .' "$EVIDENCE/$f.proofs.after-install.json" | cut -c1-400 | while IFS= read -r l; do say "$l"; done
      PROVEN[$f]=1 ;;
    none) say "- \`$f\`: installed, its probes ran ($probes @probe-for block(s)); it declares no \`-- @live-proof:\`" ;;
    *)
      FAIL=1
      say "- **REFUSED** \`$f\`: installed, but its \`-- @live-proof:\` is FALSE right after it installs:"
      jq -r '.failures[] | "  - " + .' "$EVIDENCE/$f.proofs.after-install.json" | cut -c1-500 | while IFS= read -r l; do say "$l"; done ;;
  esac
done

# At the end of the queue a later file of the same pull request may replace a
# body an earlier file pinned (md5 or text of a definition): that is named.
# Any other conjunct that turned false means a later file undid what an
# earlier one proved, and fails.
for f in "${!PROVEN[@]}"; do
  v="$(ask_proofs "$f" end-of-queue)"
  if [ "$v" != pass ] && [ "$v" != not-judged ]; then
    if [ "$(jq '.behaviour | length' "$EVIDENCE/$f.proofs.end-of-queue.json")" -gt 0 ]; then
      FAIL=1
      say "- **REFUSED** \`$f\`: its \`-- @live-proof:\` held right after it installed and is FALSE at the end of this pull request's queue (a later file of the pull request undid it):"
      jq -r '.behaviour[] | "  - " + .' "$EVIDENCE/$f.proofs.end-of-queue.json" | cut -c1-500 | while IFS= read -r l; do say "$l"; done
    else
      say "- \`$f\`: a later file of this pull request replaced a definition its proof pins (expected for a body a later file rewrites):"
      jq -r '.failures[] | "  - " + .' "$EVIDENCE/$f.proofs.end-of-queue.json" | cut -c1-300 | while IFS= read -r l; do say "$l"; done
    fi
  fi
done

# The prime-time evening (next step) reads this copy. A window file this pull
# request changes that touches what the evening reads is installed here too,
# with the whole window queue in the installer's order; whether it installs
# is the window rehearsal's verdict, not this one's.
if [ "${INSTALL_WINDOW_QUEUE_FOR_EVENING:-0}" = 1 ]; then
  WPLAN="$(node "$ROOT/scripts/ci/window-queue-rehearsal.mjs" plan "$MIG_DIR" "$INSTALLED" "$CHANGED")"
  mapfile -t WCHANGED < <(jq -r '.changedWindow[]' <<<"$WPLAN")
  if [ "${#WCHANGED[@]}" -gt 0 ] && printf 'supabase/migrations/%s\n' "${WCHANGED[@]}" > "$EVIDENCE/changed-window.txt" \
     && node "$ROOT/scripts/ci/lightning-prime-time-evening.mjs" touches "$MIG_DIR" "$EVIDENCE/changed-window.txt" > /dev/null; then
    while IFS= read -r w; do
      if node "$ROOT/scripts/ci/window-queue-rehearsal.mjs" sql "$MIG_DIR" "$w" | "${PSQL[@]}" -X -q -v ON_ERROR_STOP=1 > "$EVIDENCE/window-$w.log" 2>&1; then
        say "- window \`$w\`: installed for the prime-time evening"
        disarm_session_guards
      else
        say "- window \`$w\`: did not install here (the window rehearsal judges it)"
      fi
    done < <(jq -r '.window[]' <<<"$WPLAN")
  fi
fi

say ""
if [ "$FAIL" = 1 ]; then
  say "An ordinary migration this pull request adds or changes does not apply, probe and prove against production's schema with main's queue ahead of it. In production it would be refused, or install and leave its own proof false (MergedMigrationNotLive). Fix the file before it merges. Reproduce locally: scripts/dev/rehearse-migration.sh, or the local steps in docs/laws.d/tests-ordinary-migrations-apply-probe-and-prove-before-merge.md."
  exit 1
fi
if [ "${#MINE[@]}" -gt 0 ]; then
  say "OK: every ordinary migration this pull request adds or changes applies, runs its probes and proves itself against production's schema, after main's queue."
fi
