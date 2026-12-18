#!/usr/bin/env bash
# Native regression for scripts/ci/rehearse-ordinary-migrations.sh on PostgreSQL 17
# (2026-12-18: #13646 and #13648 broke each other; #13672's fixes failed only after push):
#   1. a pull request's ordinary file that depends on a file main holds and
#      production has not installed installs after it, runs its probe, and its
#      @live-proof passes; a conjunct that reads rows is NOT JUDGED, never failed;
#   2. a file that installs but whose @live-proof is false fails, naming the conjunct;
#   3. a file whose DO probe raises fails, naming the probe's error;
#   4. the same broken file already on main is reported and does not fail an
#      unrelated pull request;
#   5. two files of one pull request where the second undoes the first's proof
#      fail at the end of the queue (the #13646 / #13648 shape);
#   6. a pull request with no ordinary migration passes with nothing to prove;
#   7. a later file of the same pull request that rewrites a body an earlier
#      file pinned is named, not failed, and a proof written as a whole SELECT
#      statement with a semicolon is asked as one expression.
# Usage: PG_BIN=/usr/lib/postgresql/17/bin bash scripts/ci/test-ordinary-migration-proofs.sh
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PG_BIN="${PG_BIN:-/usr/lib/postgresql/17/bin}"
WORK="${REHEARSAL_WORK:-/var/tmp/pg-ordinary-proofs}"
PORT="${REHEARSAL_PORT:-55447}"
EVIDENCE_ROOT="${REHEARSAL_EVIDENCE:-$ROOT/artifacts/ordinary-migration-proofs}"
FIX="$ROOT/scripts/ci/fixtures/ordinary-migration-proofs"
as_pg() { if [ "$(id -u)" = 0 ]; then runuser -u postgres -- "$@"; else "$@"; fi; }
rm -rf "$WORK"; mkdir -p "$WORK" "$EVIDENCE_ROOT"; if [ "$(id -u)" = 0 ]; then chown postgres "$WORK"; fi
as_pg "$PG_BIN/initdb" -D "$WORK/data" -U postgres --auth-local=trust >/dev/null
as_pg "$PG_BIN/pg_ctl" -D "$WORK/data" -o "-p $PORT -k $WORK -c listen_addresses=''" -l "$WORK/pg.log" -w start >/dev/null
trap 'as_pg "$PG_BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true' EXIT
fail() { echo "FAIL: $*" | tee -a "$EVIDENCE_ROOT/result.txt"; exit 1; }
pass() { echo "PASS: $*" | tee -a "$EVIDENCE_ROOT/result.txt"; }
: > "$EVIDENCE_ROOT/result.txt"

# case_db <db> <changed...> -- <main files...>
case_db() {
  local db="$1"; shift
  as_pg "$PG_BIN/createdb" -h "$WORK" -p "$PORT" -U postgres "$db"
  as_pg "$PG_BIN/psql" -X -q -h "$WORK" -p "$PORT" -U postgres -d "$db" -v ON_ERROR_STOP=1 -f "$FIX/schema.sql"
  local dir="$WORK/$db"; mkdir -p "$dir/mig"; : > "$dir/changed.txt"
  local main=0
  for f in "$@"; do
    if [ "$f" = -- ]; then main=1; continue; fi
    cp "$FIX/$f" "$dir/mig/"
    [ "$main" = 1 ] || echo "supabase/migrations/$f" >> "$dir/changed.txt"
  done
  echo 20991231100000 > "$dir/installed.txt"
  echo "$dir"
}
rehearse() {
  local db="$1" dir="$2"
  REHEARSAL_PSQL="$(if [ "$(id -u)" = 0 ]; then echo "runuser -u postgres --"; fi) $PG_BIN/psql -h $WORK -p $PORT -U postgres -d $db" \
    MIG_DIR="$dir/mig" INSTALLED="$dir/installed.txt" CHANGED="$dir/changed.txt" EVIDENCE="$EVIDENCE_ROOT/$db" \
    bash "$ROOT/scripts/ci/rehearse-ordinary-migrations.sh"
}
expect_exit() { local want="$1" db="$2" dir="$3" log="$4" code; set +e; rehearse "$db" "$dir" 2> "$EVIDENCE_ROOT/$log"; code=$?; set -e; [ "$code" = "$want" ] || fail "$db exited $code, expected $want (see $log)"; }
S() { cat "$EVIDENCE_ROOT/$1/summary.md"; }

Q=20991231200001_ord_proof_queued_on_main.sql
GOOD=20991231200002_ord_proof_good.sql
FALSE=20991231200003_ord_proof_false_proof.sql
BROKEN=20991231200004_ord_proof_broken_probe.sql
FIRST=20991231200005_ord_proof_first_of_two.sql
SECOND=20991231200006_ord_proof_second_undoes_the_first.sql
PIN=20991231200007_ord_proof_pins_a_body.sql
REWRITE=20991231200008_ord_proof_rewrites_the_pinned_body.sql

# 1
dir="$(case_db good "$GOOD" -- "$Q")"
expect_exit 0 good "$dir" 1.log
S good | grep -q "queued on main \`$Q\`: installed" || fail 'the file main holds was not installed first'
S good | grep -q "\`$GOOD\`: installed, its probes ran (1 @probe-for block(s)), its \`@live-proof\` holds except conjuncts that read rows" || fail 'the good file was not proven'
S good | grep -q 'ord_proof_seats' || fail 'the rows conjunct was not named as NOT JUDGED'
pass 'a file depending on main'"'"'s queue installs after it, runs its probe and proves itself; a rows conjunct is NOT JUDGED'

# 2
dir="$(case_db falseproof "$FALSE")"
expect_exit 1 falseproof "$dir" 2.log
S falseproof | grep -q "REFUSED\*\* \`$FALSE\`: installed, but its \`-- @live-proof:\` is FALSE" || fail 'the false proof was not refused'
S falseproof | grep -q 'fn_ord_proof_false() = 5' || fail 'the false conjunct was not named'
S falseproof | grep -q 'to_regprocedure' && fail 'a true conjunct was blamed'
pass 'a file that installs a body its own @live-proof contradicts fails, naming only the false conjunct'

# 3
dir="$(case_db broken "$BROKEN")"
expect_exit 1 broken "$dir" 3.log
S broken | grep -q "REFUSED\*\* \`$BROKEN\` does not install" || fail 'the broken probe was not refused'
S broken | grep -q 'probe_ord_proof_broken_returns_0' || fail 'the probe error was not named'
pass 'a file whose probe raises against production'"'"'s schema fails, naming the probe'

# 4
dir="$(case_db brokenmain "$GOOD" -- "$Q" "$BROKEN")"
expect_exit 0 brokenmain "$dir" 4.log
S brokenmain | grep -q "queued on main \`$BROKEN\`: did not install here" || fail 'the broken main file was not reported'
pass 'a broken file already on main is reported without failing an unrelated pull request'

# 5
dir="$(case_db undone "$FIRST" "$SECOND")"
expect_exit 1 undone "$dir" 5.log
S undone | grep -q "REFUSED\*\* \`$FIRST\`: its \`-- @live-proof:\` held right after it installed and is FALSE at the end" || fail 'the undone proof was not refused at the end of the queue'
pass 'a later file of the same pull request that undoes an earlier file'"'"'s proof fails (the #13646 / #13648 shape)'

# 6
dir="$(case_db none -- "$Q")"
expect_exit 0 none "$dir" 6.log
S none | grep -q 'nothing to prove' || fail 'a pull request with no ordinary migration did not pass with nothing to prove'
pass 'a pull request with no ordinary migration passes with nothing to prove'

# 7
dir="$(case_db pinned "$PIN" "$REWRITE")"
expect_exit 0 pinned "$dir" 7.log
S pinned | grep -q "\`$PIN\`: a later file of this pull request replaced a definition its proof pins" || fail 'the replaced pin was not named'
S pinned | grep -q "\`$REWRITE\`: installed, its probes ran (0 @probe-for block(s)), every \`@live-proof\` is TRUE" || fail 'a SELECT-statement proof was not asked as one expression'
pass 'a later file rewriting a pinned body is named, not failed; a SELECT-statement proof with a semicolon is asked whole'
