export PATH=/opt/homebrew/bin:$PATH LC_ALL=en_US.UTF-8
X=/Volumes/SmarterWork/agent-work/shared-capacity/frozen-lead2/audit; export TMPDIR=$X/tmp; O=$X/undo; L=$X/run; cd $X/wt-gift; f=supabase/migrations/20991231000001_undo.sql; T=tests/a-club-can-always-become-empty.law.test.ts
git checkout -q --detach refs/audit/15685 && python3 $X/cases85.py && npx prettier --write $T >/dev/null && git diff > $X/15685-missing-cases.patch
t() { nice -n 10 npx vitest run $T > $L/$1.log 2>&1; echo "#$1 $? $(grep -E 'Tests  ' $L/$1.log)"; grep -E "^ +×|Error:|Expected|Received" $L/$1.log | cut -c1-260 | head -${2:-3}; }
t 85new 14
for k in 85-no-lock 85-no-club-lock 85-no-lane 85-no-freeze 85-no-session 85-no-factor; do { echo "BEGIN;"; cat $O/$k.sql; echo "COMMIT;"; } > $f; t new-$k; rm -f $f; done
echo DONE
