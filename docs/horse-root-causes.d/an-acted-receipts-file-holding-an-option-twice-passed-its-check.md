---
group: Process Defects Found On The Way
options: []
kind: process
guards: [server/src/engine/everyShadowOptionKnowsItsActedReceipts.law.test.ts]
---

### An acted-receipts file holding an option twice passed its check

- Symptom: during the 2026-12-10 requeue of #13060, `scripts/ops/horse-option-acted-receipts.json` held `omahaFacingBetIsDefendedAtIndifference` twice after a git auto-merge (main's entry and the branch's moved copy), and `npx tsx scripts/gen-horse-option-acted-receipts.ts --check` reported the file current.
- Why: the generator's `--check` and the law compared parsed JSON; `JSON.parse` keeps the last of two equal keys, so a duplicate is invisible to any parsed comparison.
- Guard: `HorseOptionActedReceipts.actedReceiptsFileProblems` scans the file text (`jsonDuplicateKeys`) as well as comparing the data; the generator's `--check` and `server/src/engine/everyShadowOptionKnowsItsActedReceipts.law.test.ts` both use it, and the law injects a duplicated option whose parsed data still match and requires the failure.
- Gaps: none. A merge that touches the file still regenerates it rather than resolving it by hand.
