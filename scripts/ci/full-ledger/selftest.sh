#!/usr/bin/env bash
# DOES THE FULL-LEDGER CHECK STILL SEE WHAT IT WAS BUILT TO SEE? Runs on a throwaway copy of production's schema.
#
#   REHEARSAL_ADMIN_PSQL   superuser psql prefix      TABLE_STATS   the captured table-stats.json      OUT   a directory
#
# 1. An unchanged copy measured twice is FINE, and every path plays.
# 2. December 26 again: without the four indexes on bought chips, the same paths are SLOWER and fn_ca_net_deposits is named.
# 3. A trigger that starts reading a player's whole history inside a purchase is SLOWER, by name.
# 4. An install that asks every member about every chip he ever moved is SLOWER.
# 4b. Two self-checks that production refused at its 8 s limit are SLOWER on production's rows, and their bounded fixes
#     are fine: a function asked of every tournament table (20261218170931) and every invoice joined to the ledger
#     (20261218141053).
# 4c. A repair whose own check asks for rows no copy holds is named and is no "could not tell" (PR 14910); the same
#     refusal without the file's own word for it, or beside a schema change, still is.
# 5. A path that no longer plays is COULD NOT TELL, not fine.
# 6. Three copies of one hand save move the chips once; with the per-hand lock taken away the race fails.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${REHEARSAL_ADMIN_PSQL:?}" "${TABLE_STATS:?}" "${OUT:?}"
read -r -a ADMIN <<<"$REHEARSAL_ADMIN_PSQL"
mkdir -p "$OUT"
m() { python3 "$HERE/measure.py" "$@"; }
sql() { "${ADMIN[@]}" -X -q -v ON_ERROR_STOP=1 > /dev/null; }
expect() { # expect <exit code> <words the answer must hold> <what this proves> <command...>
  local want="$1" words="$2" what="$3" got=0; shift 3
  "$@" > "$OUT/answer.txt" || got=$?
  if [ "$got" != "$want" ] || ! grep -qF -- "$words" "$OUT/answer.txt"; then
    echo "FAIL  $what: exit $got (wanted $want), and the answer should hold '$words'"; cat "$OUT/answer.txt"; exit 1
  fi
  echo "PASS  $what"
}

m load "$TABLE_STATS"
m paths "$OUT/before.json" > /dev/null
m paths "$OUT/again.json" > /dev/null
expect 0 "FINE" "an unchanged copy, measured twice, is fine" m compare "$OUT/before.json" "$OUT/again.json"

# The example must still be on a path, or taking the indexes away proves nothing: from 2026-12-27 to 28 no played path
# asked fn_ca_net_deposits, and this step failed as if the check were blind (issue 14866).
if ! jq -e 'any(.[]; .functions.fn_ca_net_deposits)' "$OUT/before.json" > /dev/null; then
  echo "COULD NOT TELL: no played path asks fn_ca_net_deposits any more, so losing its indexes proves nothing. Name a read a path still makes here and in paths.json (\"asks\")."
  exit 3
fi

sql <<'SQL'
CREATE TABLE fullsize.taken AS SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname IN
  ('idx_chip_ledger_member_deposits', 'idx_chip_ledger_member_claims', 'idx_chip_ledger_bought_by_player', 'idx_chip_ledger_claimed_from_player');
DROP INDEX IF EXISTS public.idx_chip_ledger_member_deposits, public.idx_chip_ledger_member_claims,
  public.idx_chip_ledger_bought_by_player, public.idx_chip_ledger_claimed_from_player;
SQL
m paths "$OUT/no-index.json" > /dev/null
expect 1 "fn_ca_net_deposits" "December 26 again: the lost indexes are slower, and the function is named" m compare "$OUT/before.json" "$OUT/no-index.json"

cat > "$OUT/every-member.sql" <<'SQL'
DO $$ BEGIN PERFORM fn_ca_net_deposits(club_id, user_id) FROM public.club_members; END $$;
SQL
m install "$OUT/every-member.sql" "$OUT/every-member.json" > /dev/null
expect 1 "SLOWER: every-member.sql" "an install that asks every member about his whole history is slower" m compare "$OUT/before.json" "$OUT/again.json" "$OUT/every-member.json"
# The real shapes, cut down to their self-checks. They read almost nothing here; production has 1.1 million tables.
cat > "$OUT/every-tournament-table.sql" <<'SQL'
DO $probe$ BEGIN
  IF EXISTS (SELECT 1 FROM public.tables t WHERE t.tournament_id IS NOT NULL AND public.fn_cash_horse_start_unpaced(t.id) LIMIT 1) THEN
    RAISE NOTICE 'unpaced';
  END IF;
END $probe$;
SQL
cat > "$OUT/twenty-tournament-tables.sql" <<'SQL'
DO $probe$ BEGIN
  IF EXISTS (SELECT 1 FROM (SELECT x.id FROM public.tables x WHERE x.tournament_id IS NOT NULL LIMIT 20) t
              WHERE public.fn_cash_horse_start_unpaced(t.id)) THEN
    RAISE NOTICE 'unpaced';
  END IF;
END $probe$;
SQL
cat > "$OUT/every-invoice.sql" <<'SQL'
DO $probe$ DECLARE n integer; BEGIN
  SELECT count(*) INTO n FROM (SELECT i.id FROM public.settlement_invoices i JOIN public.chip_ledger l ON l.id = i.source_ledger_id
     WHERE l.category = 'correction' AND i.invoice_type <> 'accounting_correction' ORDER BY i.id LIMIT 100) s;
END $probe$;
SQL
cat > "$OUT/last-invoices.sql" <<'SQL'
DO $probe$ DECLARE n integer; BEGIN
  SELECT count(*) INTO n FROM (SELECT i.id FROM public.settlement_invoices i ORDER BY i.id DESC LIMIT 400) s;
END $probe$;
SQL
for f in every-tournament-table twenty-tournament-tables every-invoice last-invoices; do m install "$OUT/$f.sql" "$OUT/$f.json" > /dev/null; done
expect 1 "SLOWER: every-tournament-table.sql" "a self-check that asks every tournament table is slower on production's rows" m compare "$OUT/before.json" "$OUT/again.json" "$OUT/every-tournament-table.json"
expect 1 "SLOWER: every-invoice.sql" "a self-check that joins every invoice to the ledger is slower on production's rows" m compare "$OUT/before.json" "$OUT/again.json" "$OUT/every-invoice.json"
expect 0 "FINE" "their bounded fixes are fine" m compare "$OUT/before.json" "$OUT/again.json" "$OUT/twenty-tournament-tables.json" "$OUT/last-invoices.json"
printf -- '-- @install-volume-ok: the self-test accepts this whole-table read on purpose\n' | cat - "$OUT/every-invoice.sql" > "$OUT/every-invoice-accepted.sql"
m install "$OUT/every-invoice-accepted.sql" "$OUT/every-invoice-accepted.json" > /dev/null
expect 1 "SLOWER: every-invoice-accepted.sql" "an accepted install that still reads too much on this copy is slower" m compare "$OUT/before.json" "$OUT/again.json" "$OUT/every-invoice-accepted.json"
cat > "$OUT/repair.sql" <<'SQL'
-- @rehearsal-schema-only-exempt: pays a live winner from a live hand row, which no copy holds.
BEGIN;
DO $settle$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.club_members WHERE user_id = '00000000-0000-4000-8000-00000000dead') THEN
    RAISE EXCEPTION 'the winner is not the member that was read';
  END IF;
  UPDATE public.club_members SET chip_balance = chip_balance + 1 WHERE user_id = '00000000-0000-4000-8000-00000000dead';
END $settle$;
COMMIT;
SQL
grep -v '^-- @' "$OUT/repair.sql" > "$OUT/repair-unsaid.sql"
sed 's/^BEGIN;$/BEGIN; CREATE FUNCTION public.fullsize_new() RETURNS integer LANGUAGE sql AS $f$ SELECT 1 $f$;/' "$OUT/repair.sql" > "$OUT/repair-and-schema.sql"
for f in repair repair-unsaid repair-and-schema; do m install "$OUT/$f.sql" "$OUT/$f.json" > /dev/null; done
expect 0 "NOT INSTALLED   install of repair.sql" "a repair that finds no rows to repair here is named, and the paths are answered" m compare "$OUT/before.json" "$OUT/again.json" "$OUT/repair.json"
expect 3 "COULD NOT TELL: repair-unsaid.sql" "the same refusal, unexplained, is could not tell" m compare "$OUT/before.json" "$OUT/again.json" "$OUT/repair-unsaid.json"
expect 3 "COULD NOT TELL: repair-and-schema.sql" "a refusal that hides a schema change is could not tell" m compare "$OUT/before.json" "$OUT/again.json" "$OUT/repair-and-schema.json"
sql <<'SQL'
DO $$ DECLARE d text; BEGIN FOR d IN SELECT indexdef FROM fullsize.taken LOOP EXECUTE d; END LOOP; END $$;
CREATE FUNCTION public.fullsize_reads_everything() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM count(*) FROM public.chip_ledger l WHERE l.club_id = NEW.club_id AND l.from_entity_id = NEW.user_id AND l.description = 'never'; RETURN NULL; END $$;
CREATE TRIGGER zz_fullsize_fault AFTER UPDATE OF add_on ON public.tournament_players FOR EACH ROW EXECUTE FUNCTION public.fullsize_reads_everything();
SQL
m paths "$OUT/trigger.json" > /dev/null
expect 1 "fullsize_reads_everything" "a trigger that reads a whole history inside an add-on is slower, by name" m compare "$OUT/before.json" "$OUT/trigger.json"
grep -q "^SLOWER: add-on batch" "$OUT/answer.txt" || { echo "FAIL  the add-on batch is the path that got slower"; exit 1; }
printf -- '-- @full-ledger-cost-ok: add-on batch: the self-test accepts this cost\n-- @full-ledger-cost-ok: add-on that pays off a promo: the self-test accepts this cost\n' > "$OUT/accepts.sql"
expect 0 "the migration accepts it" "a cost the migration names and explains is let through" m compare "$OUT/before.json" "$OUT/trigger.json" --accepted "$OUT/accepts.sql"

sql <<'SQL'
DROP TRIGGER zz_fullsize_fault ON public.tournament_players;
CREATE OR REPLACE FUNCTION public.fullsize_reads_everything() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no entries today'; END $$;
CREATE TRIGGER zz_fullsize_fault BEFORE INSERT ON public.tournament_players FOR EACH ROW EXECUTE FUNCTION public.fullsize_reads_everything();
SQL
m paths "$OUT/refused.json" > /dev/null
expect 3 "no entries today" "a path that no longer plays is could not tell, not fine" m compare "$OUT/before.json" "$OUT/refused.json"
sql <<'SQL'
DROP TRIGGER zz_fullsize_fault ON public.tournament_players; DROP FUNCTION public.fullsize_reads_everything();
SQL

expect 0 "FINE: 40 hands" "three copies of every hand save move the chips once" python3 "$HERE/race.py"
expect 1 "SAVED TWICE OR REFUSED" "without the per-hand lock the same race fails" python3 "$HERE/race.py" --without-lock
