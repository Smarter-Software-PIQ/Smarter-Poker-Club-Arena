#!/usr/bin/env bash
# pull-request.sh end to end, as the rehearsal workflow calls it, with three invented migrations: the first costs a
# player nothing and must be named fine, the second makes an add-on read a whole history and must be the reason the
# answer is SLOWER, the third needs a live row the copy does not hold, says so, and must be named not installed. Same variables as pull-request.sh; MIG_DIR and CHANGED are written here.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${MIG_DIR:?}" "${CHANGED:?}" "${EVIDENCE:?}"
mkdir -p "$MIG_DIR"
cat > "$MIG_DIR/29990101000000_costs_nothing.sql" <<'SQL'
CREATE FUNCTION public.fullsize_costs_nothing() RETURNS integer LANGUAGE sql AS 'SELECT 1';
SQL
cat > "$MIG_DIR/29990101000001_reads_a_whole_history.sql" <<'SQL'
CREATE FUNCTION public.fullsize_reads_a_whole_history() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  PERFORM count(*) FROM public.chip_ledger l
    WHERE l.club_id = NEW.club_id AND l.from_entity_id = NEW.user_id AND l.description = 'never';
  RETURN NULL;
END $$;
CREATE TRIGGER zz_fullsize_reads_a_whole_history AFTER UPDATE OF add_on ON public.tournament_players
  FOR EACH ROW EXECUTE FUNCTION public.fullsize_reads_a_whole_history();
SQL
cat > "$MIG_DIR/29990101000002_needs_a_live_row.sql" <<'SQL'
-- @rehearsal-schema-only-exempt: lifts the hold of one option by name; the copy holds no option
BEGIN;
SET LOCAL lock_timeout = '3s';
SELECT public.fn_ca_horse_option_unlock('fullsizeNotHere', ARRAY['29990101000001_reads_a_whole_history'], '29990101000002_needs_a_live_row');
COMMIT;
SQL
printf 'supabase/migrations/%s\n' 29990101000000_costs_nothing.sql 29990101000001_reads_a_whole_history.sql 29990101000002_needs_a_live_row.sql > "$CHANGED"
code=0
bash "$HERE/pull-request.sh" || code=$?
[ "$code" = 1 ] && [ "$(cat "$EVIDENCE/verdict")" = slower ] || { echo "FAIL  expected slower (1), got $(cat "$EVIDENCE/verdict") ($code)"; exit 1; }
grep -q '^SLOWER: add-on batch' "$EVIDENCE/answer.txt" && grep -q 'fullsize_reads_a_whole_history' "$EVIDENCE/answer.txt" \
  || { echo "FAIL  the add-on batch and the function that slowed it are not named"; exit 1; }
grep -q '^fine .*install of 29990101000000_costs_nothing.sql' "$EVIDENCE/answer.txt" || { echo "FAIL  the harmless install is not fine"; exit 1; }
grep -q '^NOT INSTALLED .*install of 29990101000002_needs_a_live_row.sql.*is not registered' "$EVIDENCE/answer.txt" || { echo "FAIL  the migration that needs a live row is not named not installed"; exit 1; }
grep -q '^FINE: 40 hands' "$EVIDENCE/race.txt" || { echo "FAIL  the double save race did not pass"; exit 1; }
echo "PASS  the runner names the slow path, its function and nothing else"
