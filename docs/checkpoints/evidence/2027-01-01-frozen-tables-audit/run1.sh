export PATH=/opt/homebrew/bin:$PATH LC_ALL=en_US.UTF-8
X=/Volumes/SmarterWork/agent-work/shared-capacity/frozen-lead2/audit; export TMPDIR=$X/tmp; O=$X/undo; L=$X/run
cd ~/ca-agent-trees/audit2-scratch; f=supabase/migrations/20991231000001_undo.sql; rm -f $f
run() { n=$1; shift; nice -n 10 npx vitest run "$@" > $L/$n.log 2>&1; echo "#$n exit $? $(grep -E 'Tests  ' $L/$n.log)"; grep -E "^ +×| FAIL " $L/$n.log | sort -u | cut -c1-170 | head -5; }
one() { v=$1; n=$2; shift 2; { echo "BEGIN;"; cat $O/$v-$n.sql; echo "COMMIT;"; } > $f; run $v-$n "$@"; rm -f $f; }
SPLIT="tests/chips-follow-the-diamonds-that-paid.law.test.ts tests/purchased-diamond-spins-pay-unrestricted-chips.law.test.ts tests/a-prize-from-bought-diamonds-is-not-a-promo-leak.law.test.ts tests/a-purchase-names-every-ledger-reader-behind-its-triggers.law.test.ts"
UNION="tests/chips-never-leave-a-club-outside-a-union.law.test.ts tests/turning-spins-off-returns-the-whole-pool.law.test.ts"
DW=tests/unit/diamondWritersReadTheRunningSupply.pg.test.ts
echo "== baseline"; run base-split $SPLIT; run base-union $UNION; run base-dw $DW
run base-rest tests/unit/theRunningDiamondSupplyIsCompared.pg.test.ts tests/a-join-and-a-new-game-never-refuse-each-other.law.test.ts tests/a-private-match-ends-with-its-game.pg.law.test.ts tests/an-app-vip-month-earns-what-the-website-gives.pg.law.test.ts tests/an-alert-never-holds-up-its-writer.law.test.ts tests/unit/anAlertNeverHoldsUpItsWriter.pg.test.ts tests/a-certification-club-with-a-closed-private-match-retires.pg.law.test.ts tests/the-unused-diamond-buy-in-stays-retired.law.test.ts tests/an-unanswered-hourly-close-can-be-withdrawn.law.test.ts
echo "== undo"
for n in fn_club_union_join_blockers fn_enforce_club_enters_union_empty; do one 20270101082219 $n $UNION; done
for n in fn_spin_deactivate fn_spin_owner_command; do one 20270101082220 $n $UNION; done
one 20270101101659 fn_spin_expire_unfilled $UNION
one 20270101113055 guard_member_club_standalone_game tests/a-join-and-a-new-game-never-refuse-each-other.law.test.ts
for n in fn_diamond_spin_book fn_diamond_spin_settle_day fn_ca_diamond_sweep_cash_rake fn_ca_journal_profile_deletion; do one 20270101062952 $n $DW; done
for n in fn_poker_diamond_tournament_drain fn_poker_diamond_spin_draw; do one 20270101063514 $n $DW; done
one 20270101063924 fn_tournament_record_conclusion tests/a-private-match-ends-with-its-game.pg.law.test.ts
one 20270101052335 fn_ca_retire_heads_up_fixture tests/a-certification-club-with-a-closed-private-match-retires.pg.law.test.ts
for n in fn_sp_vip_signup_promo_award fn_sp_vip_renewal_promo_award fn_iap_settle_event; do one 20270101050752 $n tests/an-app-vip-month-earns-what-the-website-gives.pg.law.test.ts; done
for n in fn_ca_raise_drift_incident fn_ca_alert_route_drill ca_owner_alert_trial_watch reliability_trg_operational_alert_intake ca_promo_sweep_error_is_heard; do one 20270101051111 $n tests/an-alert-never-holds-up-its-writer.law.test.ts tests/unit/anAlertNeverHoldsUpItsWriter.pg.test.ts; done
for n in fn_diamond_game_pay_chips deduct_diamonds add_diamonds_to_balance fn_micro_task_convert_diamonds fn_diamond_game_take_bet fn_ca_promo_play_through_on_ledger fn_ca_promo_untracked_leak_check fn_ca_commerce_refund fn_poker_diamond_release fn_diamond_purchase_refund fn_ca_giftable_balance fn_wheel_purchased_available X_return_entry_lots X_restricted_rounds_down; do one 20270101034500 $n $SPLIT; done
echo DONE
