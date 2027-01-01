export PATH=/opt/homebrew/bin:$PATH LC_ALL=en_US.UTF-8
X=/Volumes/SmarterWork/agent-work/shared-capacity/frozen-lead2/audit; export TMPDIR=$X/tmp; O=$X/undo; L=$X/run; cd ~/ca-agent-trees/audit2-scratch; f=supabase/migrations/20991231000001_undo.sql
t() { k=$1; shift; nice -n 10 npx vitest run "$@" > $L/$k.log 2>&1; echo "#$k $? $(grep -E 'Tests  ' $L/$k.log)"; grep -E "^ +×" $L/$k.log | sort -u | cut -c1-160 | head -3; }
u() { k=$1; b=$2; shift 2; { echo "BEGIN;"; cat $O/$b.sql; echo "COMMIT;"; } > $f; t $k "$@"; rm -f $f; }
rm -f $f; git checkout -q --detach origin/main
S=tests/unit/theRunningDiamondSupplyIsCompared.pg.test.ts
for k in 71-watch 71-trigger 71-check; do u $k $k $S; done
u 83-back 83-back tests/the-unused-diamond-buy-in-stays-retired.law.test.ts
git checkout -q --detach refs/audit/15660; t 60-base tests/a-burned-diamond-leaves-its-pack.law.test.ts
python3 $X/sab.py $O/60-burn.sql fn_ca_burn 'PERFORM public\.fn_ca_clip_purchase_lots\(p_target_id\);' ''; u 60-burn 60-burn tests/a-burned-diamond-leaves-its-pack.law.test.ts
git checkout -q --detach refs/audit/15696; t 96-base tests/the-old-sit-down-error-names-what-replaced-it.law.test.ts
python3 $X/sab.py $O/96-old.sql orb1_buyin_transaction 'fn_micro_task_convert_diamonds' 'fn_atomic_buyin'; u 96-old 96-old tests/the-old-sit-down-error-names-what-replaced-it.law.test.ts
git checkout -q --detach refs/audit/15656; A="tests/a-second-game-is-never-hidden.law.test.ts tests/unit/aSecondGameIsNeverHidden.pg.test.ts"; B="tests/unit/anAlertNeverHoldsUpItsWriter.pg.test.ts tests/an-alert-never-holds-up-its-writer.law.test.ts"
t 56-base $A $B
cp $X/gen.law.test.ts tests/zz-gen.law.test.ts; UNDO_OUT=$O UNDO_V=20270101062111 npx vitest run tests/zz-gen.law.test.ts 2>&1 | grep GEN; rm tests/zz-gen.law.test.ts
for b in $O/20270101062111-*.sql; do n=$(basename $b .sql); u 56-$n $n $A; done
for n in fn_ca_alert_route_drill ca_owner_alert_trial_watch ca_promo_sweep_error_is_heard; do u 56-32-$n 20270101051111-$n $B; done
echo DONE
