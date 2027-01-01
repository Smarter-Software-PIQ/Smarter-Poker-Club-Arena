export PATH=/opt/homebrew/bin:$PATH LC_ALL=en_US.UTF-8
X=/Volumes/SmarterWork/agent-work/shared-capacity/frozen-lead2/audit; export TMPDIR=$X/tmp; cd $X/wt; f=supabase/migrations/20991231000001_undo.sql; rm -f $f
git fetch -q origin; git merge -q --no-edit origin/main 2>&1 | tail -2
python3 $X/edit3.py && python3 $X/edit4.py && python3 $X/helper.py tests/helpers/promoStory.ts
npx prettier --write tests/helpers/carryForward.ts tests/helpers/promoStory.ts tests/chips-follow-the-diamonds-that-paid.law.test.ts tests/unit/aSecondGameIsNeverHidden.pg.test.ts tests/unit/anAlertNeverHoldsUpItsWriter.pg.test.ts | tail -1
t() { k=$1; shift; nice -n 10 npx vitest run "$@" > $X/run/$k.log 2>&1; echo "#$k $? $(grep -E 'Tests  ' $X/run/$k.log)"; grep -E "^ +×|Error:" $X/run/$k.log | sort -u | cut -c1-230 | head -6; }
u() { k=$1; b=$2; shift 2; { echo "BEGIN;"; cat $X/undo/$b.sql; echo "COMMIT;"; } > $f; t $k "$@"; rm -f $f; }
C=tests/chips-follow-the-diamonds-that-paid.law.test.ts; A="tests/unit/aSecondGameIsNeverHidden.pg.test.ts tests/unit/anAlertNeverHoldsUpItsWriter.pg.test.ts"
t n-split $C; t n-alerts $A; t n-spins tests/turning-spins-off-returns-the-whole-pool.law.test.ts
for b in settle_diamond_card_purchase_atomic fn_wheel_bonus_public_award fn_ca_promo_plinko_grants fn_ca_consume_purchase_lots; do u n-$b 20270101034500-$b $C; done
for b in $(cd $X/undo; ls 20270101062111-*.sql | sed 's/.sql//'); do u n-$b $b $A; done
for b in fn_ca_raise_drift_incident ca_owner_alert_trial_watch reliability_trg_operational_alert_intake ca_promo_sweep_error_is_heard; do u n-$b 20270101051111-$b $A; done
echo DONE
