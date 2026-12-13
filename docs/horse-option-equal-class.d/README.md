# Equal-class receipts (one file per three-count Replay row)

This folder holds the receipts of three-count Replay rows (fixed / newly wrong / equal) of the option authority files in `docs/horse-option-authority.d/`. The rule is rule 5 of `server/src/engine/EveryHorseOptionRecordsItsReplay.law.test.ts` (2026-12-13); the code is `server/src/benchmark/EqualClassReplayRow.ts`. On 2026-12-13 the folder holds no receipt: the amendment converted no row.

## What a receipt is

`<option>.<slug>.json`, written by the scorer and committed unedited:

```
cd server && npx tsx scripts/audited-decision-replay.ts --placed <frozen nodes.jsonl> --replay <the option's replay.jsonl> \
  --row-equal <arm> --set "<set name>" --option <option> --ruling <YYYY-MM-DD> \
  --audit-record docs/audits/<the audit's committed record>.md --receipt <out.json>
```

It prints two rows, to be copied together into the option's file: the two-count row exactly as `--row` prints it, and the three-count row, which carries the sha256 of the receipt. The receipt holds the sha256 of the nodes file and of the replay file that were scored, both readings' counts, and for every decision counted equal a hash of its node key, the arm's action and amount, and the node's prices and tolerance as the audit froze them. It holds no hand, tournament or user id and no card.

## What "equal" is, and where its tolerance comes from

A changed decision, away from an action the audit marks CORRECT, to an action the node's own frozen prices put within the node's own tolerance of the best action the node prices, under every price model the node carries (`placedEqualWithinTol`, unchanged since #13169). The tolerance is a field of the audit set's node. No option, pull request or command-line flag supplies a tolerance, a price or a count. A set without prices (every HVH48 set) cannot have a three-count row: the scorer refuses.

## What the build checks, and what the reviewer checks

The law recomputes every listed node from the listed prices, requires the number of listed nodes to be the row's `equal`, the receipt's hash to be the row's, the receipt's option, set, arm, scorer and counts to be the row's, the nodes-file sha256 to be stated in the audit's own committed record under `docs/audits/`, the two-count row to stand beside the three-count row, and a dated lead ruling line in the file:

```
- Equal-class ruling: <YYYY-MM-DD>; lead <who>; set <set>; <what was ruled>
```

The frozen sets are not in this repository (they hold hand ids and Horse hole cards), so the build cannot prove that the listed prices are the set's own. The independent reviewer does, with the files in hand:

```
cd server && npx tsx scripts/audited-decision-replay.ts --placed <frozen nodes.jsonl> --replay <replay.jsonl> --verify-equal-receipt <committed receipt.json>
```

It exits 0 only when the receipt rebuilt from the two files is the committed one, byte for byte. This folder, the receipt code and the law are registered in `.github/CODEOWNERS` under `independent-review: required`: a pull request that adds or changes a receipt, or changes the law, needs the review comment of another agent session on its exact head (`scripts/ci/independent-security-review.mjs`; the comment line is that tool's "Independent security review: ACCEPT <head sha> - session <id>").

## What a three-count row does not say

Equal moves count on neither side: a file that claims "Evidence MET" still needs, in every row, newly wrong not above fixed, and in a three-count row fixed of at least 1. The class says nothing about whether the audit's price model still describes the opponents an option meets today: an audit set judged against a population that has since changed is a weaker forward gate, with or without this class (`docs/audits/2026-12-13-three-count-replay-row.md`).
