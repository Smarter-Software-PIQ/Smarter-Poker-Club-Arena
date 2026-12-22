# A Decision Record Names The Branch That Decided (2026-12-22)

**Record only: no Horse decision changes.**

The audit of the week to December 21 read 954 No Limit hands and could not say why a Horse called, folded, checked or bet
in many of them. The stored decision record (`ca_horse_decision_records`) named a rule only when a receipted rule changed
the reference action. In the three days to December 22 (one hand in five, 466,000 decisions) 20% of all decisions said only
`reference` (about nine of ten No Limit postflop decisions) and 72% said only that the preflop range play decided.

## What changed

- Every exit of the reference evaluators (373 of them: `decidePostflop`, the preflop glue, the preflop range play and the
  legacy preflop evaluator) returns through `decidedAt('<code>', decision)`; three VPIP-floor steps that replace a preflop
  action without a receipt name themselves too. The codes are one declared list, `HorseDecisionBranch.ts`:
  `p.` preflop, `o.` postflop with nothing to call, `f.` facing a bet, `x.` before that split, `v.` VPIP floor, `l.` legacy.
- Three new fields of a stored decision: `b` the branch code; `ba` that branch's own action word when a later step changed
  it; `in` what it compared where that was computed: `s` where the sampled equity's opponent hands came from, `e` the
  equity estimate, `q` the equity it was judged on after caps and shades, `p` the price with rake, `n` the equity needed.
  `r` and every existing field are unchanged. No migration: the table's column is JSON.
- `scripts/ops/horse-decision-record-readback.mjs` now also counts the decisions whose record names no branch and FAILS
  (exit 11) above 2%.

## What it holds and does not hold

The Horse's own estimated equity (its own dealt cards are already kept, service role only), prices, and codes from closed
lists. Never an opponent's cards, never a player id, never whether a player is a person.

A branch code says where the action was chosen. When a named rule later replaced the action, `r` names that rule as before.
A later step that keeps the action word and changes only the size of a wager is not marked.
