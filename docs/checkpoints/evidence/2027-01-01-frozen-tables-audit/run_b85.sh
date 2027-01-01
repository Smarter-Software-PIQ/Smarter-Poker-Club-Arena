export PATH=/opt/homebrew/bin:$PATH LC_ALL=en_US.UTF-8
X=/Volumes/SmarterWork/agent-work/shared-capacity/frozen-lead2/audit; export TMPDIR=$X/tmp; O=$X/undo; L=$X/run
cd $X/wt; f=supabase/migrations/20991231000001_undo.sql
T="tests/a-club-can-always-become-empty.law.test.ts tests/chips-never-leave-a-club-outside-a-union.law.test.ts tests/turning-spins-off-returns-the-whole-pool.law.test.ts"
go() { n=$1; fn=$2; shift 2; python3 $X/sab.py $O/$n.sql $fn "$@" || return; { echo "BEGIN;"; cat $O/$n.sql; echo "COMMIT;"; } > $f; nice -n 10 npx vitest run $T > $L/$n.log 2>&1; echo "#$n exit $? $(grep -E 'Tests  ' $L/$n.log)"; grep -E "^ +×" $L/$n.log | sort -u | cut -c1-150 | head -4; rm -f $f; }
nice -n 10 npx vitest run $T tests/components/clubBankPanel.test.tsx > $L/b85.log 2>&1; echo "#base85 $? $(grep -E 'Tests  ' $L/b85.log)"
go 85-no-receipt fn_club_empties_its_bank 'IF FOUND THEN\s+IF v_receipt' 'IF false THEN IF v_receipt'
go 85-no-total fn_club_empties_its_bank 'IF v_total IS DISTINCT FROM p_total THEN' 'IF false THEN'
go 85-no-owner fn_club_empties_its_bank 'IF c\.owner_id IS DISTINCT FROM v_me THEN' 'IF false THEN'
go 85-no-reason fn_club_empties_its_bank 'IF v_reason IS NOT NULL THEN' 'IF false THEN'
go 85-no-lock fn_club_empties_its_bank "PERFORM pg_advisory_xact_lock\(hashtextextended\('club-bank-emptying" "PERFORM 1; -- PERFORM pg_advisory_xact_lock(hashtextextended('club-bank-emptying"
go 85-no-club-lock fn_club_empties_its_bank 'WHERE id = p_club_id FOR UPDATE' 'WHERE id = p_club_id'
go 85-no-lane fn_club_empties_its_bank 'PERFORM public\.fn_ca_lock_settlement_lane_for_club\(p_club_id\);' ''
go 85-no-freeze fn_club_empties_its_bank 'IF public\.fn_platform_frozen\(\) THEN' 'IF false THEN'
go 85-no-session fn_club_empties_its_bank 'IF NOT public\.fn_caller_session_is_live\(\) THEN' 'IF false THEN'
go 85-no-factor fn_club_empties_its_bank 'PERFORM public\.fn_ca_require_second_factor\(\);' ''
go 85-owes club_bank_emptying_reason 'IF v_rakeback > 0 OR v_commission > 0 THEN' 'IF false THEN'
echo DONE
