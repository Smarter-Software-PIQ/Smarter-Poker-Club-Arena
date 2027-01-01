export PATH=/opt/homebrew/bin:$PATH LC_ALL=en_US.UTF-8
X=/Volumes/SmarterWork/agent-work/shared-capacity/frozen-lead2/audit; export TMPDIR=$X/tmp; cd $X/wt
U='tests/unit/diamondSpinFundingPreview.test.ts'; E=tests/e2e/css/diamond-spins-split.spec.ts
m(){ # name file from to runner
 cp "$2" $X/run/orig.bak; python3 - "$2" "$3" "$4" <<'P'
import sys
p,a,b=sys.argv[1:]; t=open(p).read(); assert t.count(a)>=1,(p,a); open(p,'w').write(t.replace(a,b))
P
 if [ $5 = u ]; then nice -n 10 npx vitest run $U > $X/run/p.$1 2>&1; else nice -n 10 npx playwright test --project=$P $E > $X/run/p.$1 2>&1; fi
 echo "#$1 $? $(grep -E 'Tests |passed|failed' $X/run/p.$1 | tail -3 | tr '\n' ' ')"; cp $X/run/orig.bak "$2"; }
F=src/utils/diamondSpinFunding.ts
m same $F "Math.ceil(" "Math.ceil(" u
m round $F "Math.ceil(" "Math.round(" u
m promise $F "if (splits === null) return null;" "if (splits === null) splits = true;" u
m tenths $F "splitsByShare: null," "splitsByShare: true," u
P=$(grep -n "name:" playwright.config.ts | grep -i css | head -1 | sed "s/.*name: '\([^']*\)'.*/\1/"); echo "project $P"
m e-same $F "Math.ceil(" "Math.ceil(" e
m e-service src/services/DiamondWheelService.ts "prize_split: raw.prize_split ?? undefined," "prize_split: undefined," e
m e-share src/services/DiamondWheelService.ts "splitsByShare: raw.splits_by_share === true," "splitsByShare: false," e
git status --short; echo DONE
