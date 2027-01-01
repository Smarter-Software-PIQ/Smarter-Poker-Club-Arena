export PATH=/opt/homebrew/bin:$PATH LC_ALL=en_US.UTF-8
X=/Volumes/SmarterWork/agent-work/shared-capacity/frozen-lead2/audit; export TMPDIR=$X/tmp; cd $X/wt
U=supabase/migrations/20991231000001_undo.sql; F=tests/unit/theRunningDiamondSupplyIsCompared.pg.test.ts
t(){ nice -n 10 npx vitest run $2 > $X/run/s5.$1 2>&1; echo "#$1 $? $(grep 'Tests ' $X/run/s5.$1)"; grep "×\|^Error\|^Assertion" $X/run/s5.$1 | sort -u | head -8; }
t sup-now $F
i=0; for q in 'DROP TRIGGER aaa_ca_refuse_replica_money_write ON public.ca_mint_ledger;' 'DROP TRIGGER IF EXISTS aaa_ca_refuse_replica_money_truncate ON ca_mint_ledger;' 'ALTER TABLE public.ca_mint_ledger DISABLE TRIGGER ALL;' 'ALTER TABLE public.ca_mint_ledger ENABLE TRIGGER aaa_ca_refuse_replica_money_write;'; do i=$((i+1)); printf 'BEGIN;\n%s\nCOMMIT;\n' "$q" > $U; t sup-$i $F; rm $U; done
for k in 1 2 3; do t split-$k tests/chips-follow-the-diamonds-that-paid.law.test.ts; done
SPLIT_SPINS=1500 t split-long tests/chips-follow-the-diamonds-that-paid.law.test.ts
echo DONE
