export PATH=/opt/homebrew/bin:$PATH LC_ALL=en_US.UTF-8
X=/Volumes/SmarterWork/agent-work/shared-capacity/frozen-lead2/audit; export TMPDIR=$X/tmp; cd $X/wt-gift
k=$1; export SEEDS=$2; cp $X/hunt3.law.test.ts tests/zz-h2$k.law.test.ts; nice -n 10 npx vitest run tests/zz-h2$k.law.test.ts > $X/h2$k.log 2>&1; rm -f tests/zz-h2$k.law.test.ts; echo over >> $X/h2$k.log
