# The Multiway Value Bet Is Priced Once Per Decision (2026-12-11)

## What Broke

Engine release prequalification failed on `aStagedOmahaOptionHasNoSlowTail` for commits that did not touch the
Horse code it measures. Between December 10 and December 11, three of ten hosted runs read the staged option
`omahaMultiwayValueBetIsPriced` at tail 2.01 to 2.14 against the bar of 2 (range 1.71 to 2.14). A commit whose
prequalification fails cannot be selected by an engine cutover, so each failure risked a missed three-hourly cycle.

## Why It Broke

Two causes, fixed separately.

1. Measurement noise on shared runners. Fixed by #13191 (the tail cost reads the fastest reading per node and the
   clock's typical step) and by "a timing law is measured alone" (#13196).
2. A real repeated cost, fixed here. The wager rules node asks `omahaOwnerRuledFinal` twice in one decision: once
   for its own stage and once for the node's final answer. Each asking called `omahaMultiwayValueBetVerdict`, which
   prices the same check from nothing (six to thirteen joint samples of the hand). The second asking was about a
   third of the option's cost on the nodes it prices. On origin/main, 1,602 of the surveyed decisions drew the same
   joint sample twice.

## The Fix

`HorseLogic` keeps the verdict of the decision in progress (`omahaMultiwayValueBetVerdictOnce`), keyed on the same
player object, state object and rake. `omahaMultiwayValueBetRule` accepts the keeper as `ctx.verdictOf`. The verdict
reads only the player, the state and the rake, draws no random number and counts nothing, so the second asking gets
the first answer. The memo is cleared at the start and in the `finally` of every decision with the other
per-decision memos, and a verdict that throws is not kept. No decision changes and no bar moved.

## Proof

`server/src/engine/theMultiwayValueBetIsPricedOncePerDecision.law.test.ts`, on 3,148 real PLO4 and PLO5 nodes:

- every decision with the option on, every field but its clock readings, and every receipt with its count has the
  digest recorded from origin/main before the change (`theMultiwayValueBetIsPricedOncePerDecision.golden.json`);
- no joint sample is asked twice with the same arguments in one decision;
- nothing is held after a decision, and a changed state decided again gets the answer a fresh copy gets.

## Hardening

The law fails if any later change prices the verdict twice in a decision or changes a decision on the golden nodes.
The option stays default OFF; this change does not alter its evidence status.
