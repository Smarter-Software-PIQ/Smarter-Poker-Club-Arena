# A Decision Record Names The Branch That Decided (2026-12-22)

**Record only: no Horse decision changes.**

The audit of the week to December 21 read 954 No Limit hands and could not say why a Horse called, folded, checked or bet
in many of them. The stored decision record (`ca_horse_decision_records`) named a rule only when a receipted rule changed
the reference action. In the three days to December 22 (one hand in five, 466,000 decisions) 20% of all decisions said only
`reference` (about nine of ten No Limit postflop decisions) and 72% said only that the preflop range play decided.

## What changed

- Every exit of the reference evaluators (373 of them: `decidePostflop`, the preflop glue, the preflop range play and the
  legacy preflop evaluator) returns through `decidedAt('<code>', decision)`. The codes are one declared list, `HorseDecisionBranch.ts`:
  `p.` preflop, `o.` postflop with nothing to call, `f.` facing a bet, `x.` before that split, `l.` legacy.
- Every rule after the exit that can replace the action or its size runs through `namedStep('<name>', before, run)`
  (`HORSE_DECISION_STEPS`): the VPIP-floor steps, the later reference steps, every rule of the `wager_rules` node that had
  no receipt (PLO6 V58/V59 river folds among them) and a selected Phase 10-13 candidate. The trail `rt` holds
  `step:<name>:<before>><after>`, and `r` names the step where it used to say only `node:wager_rules`.
- Three new fields of a stored decision: `b` the branch code; `ba` that branch's own action word when a later step changed
  it; `in` what it compared where that was computed: `s` where the sampled equity's opponent hands came from, `e` the
  equity estimate, `q` the equity it was judged on after caps and shades, `p` the price with rake, `n` the equity needed.
  No existing field is removed. No migration: the table's column is JSON.
- `scripts/ops/horse-decision-record-readback.mjs` now also counts the decisions whose record names no branch and FAILS
  (exit 11) above 2%.

## What it holds and does not hold

The Horse's own estimated equity (its own dealt cards are already kept, service role only), prices, and codes from closed
lists. Never an opponent's cards, never a player id, never whether a player is a person.

A branch code says where the action was chosen. When a named rule later replaced the action, `r` names that rule as before.
A step that only resizes a wager is in the trail too.
