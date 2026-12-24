# opponentMemoryCountsEveryHand: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`). Registered by its register migration in this pull request. **Evidence NOT MET**: not graded. Bars written and hashed before the option code (lane folder `plo-lead16-01BNteGa/adapt26/BARS-EVERYHAND.md`, sha256 `828760892cdbd7f2fd76f9ee54cc866defc156e19fbd1db2440a824e979ceeb2`).

Built 2026-12-22 by worker adapt26 of the PLO and No Limit Hold'em strategy lane (lead-24).

## Owner's Order

Dan, 2026-12-22, on a Horse deciding on less than the platform knows: "THIS CAN NEVER HAPPEN, AND ALSO THEY NEED TO SELF ADJUST TO REAL TIME PLAY, THEY HAVE INFO TO ALL THE REAL TIME DATA AND PREVIOUS DATA". And the standing rule: whether an opponent is a person or a Horse never selects a strategy.

## Why

Two memories shared by a decision worker's decisions were filled only from hands a person was dealt into.

- **The bet record** (`HorseHoldemBetRead`: what a player's No Limit Hold'em cash bets were shown to be). A live worker learns every hand, but the boot rebuild (`HorseExploitHydrator`) reads only hands with a person, so at every three-hourly cutover another Horse's record starts almost empty. On Dec 22 2026 the 72 hours before a boot held 2,575 Hold'em cash hands with a person and 38,218 without.
- **The style reference** (`HorseMind.styleHorseReference`: the raise rate an opponent's raise rate is compared with). It counts only hands with a person, live and at boot, so where few people play (most river cells, short-handed Omaha) there is no reference and the style read has no raise signal.

A person therefore met Horses that held his whole record, and a Horse met Horses that did not hold hers. Root cause: `docs/horse-root-causes.d/two-shared-memories-counted-only-hands-with-a-person.md`.

## What It Does

Only while switched on (`everyHandMemoryArming.ts`): the worker loads, off the decision path and inside one 60 s budget, the hands no person was dealt into (`services/HorseEveryHandBoot.ts`).

- **A.** Hold'em cash hands of the boot rebuild's own 72 hours that reached the turn (at most 20,000, newest first) go into a layer beside the bet record, by the learner's own arithmetic at weight 1. A decision's cash reads add the layer. A hand is counted once: the layer never takes a hand the record already holds, and it gives a hand up, whole, the moment the record learns it (a hand of before the boot that the worker is told again after it; fixed 2026-12-24, `aHandTheBootLayerHoldsIsCountedOnceWhenToldAgain`). The record itself learns exactly as it does with the option off.
- **B.** The newest 12,000 hands of any game, and from then on every such hand the worker's own tables complete, go into a second reference. A decision's style read adds it to today's.

Switched on at boot it loads before READY; switched on later it loads then, and until it is there decisions read what they read today (`opponent_memory_every_hand_not_ready_seen`). Switched off, a decision reads neither. With the option off a worker reads, learns and keeps nothing new.

Unchanged: every learner, threshold, prior and price; each Horse's own memory (`horseHoldsOneMemoryOfAnOpponent`); the Omaha bet record (`omahaBettorRecordCoversRaisesAndEveryHand`); tournament bet records; the durable own-record rows. No input says what kind of player an opponent is. No unshown or mucked card is read. No random draw.

## Receipts

Per hand: `opponent_memory_every_hand_changed` (the action differs from the same decision with the option off, same random position). Counters: `opponent_memory_every_hand_bets_read`, `_reference_read`, `_not_ready_seen`, `_boot_loaded`, `_boot_stopped_budget` / `_query` / `_page` / `_cap`, `_store_replaced`, `_boot_failed`, `_told_again` (a hand the boot layer held was told to the worker again and left the layer). `_reference_read` fires when a raise signal took another side or had a reference at all because of these hands; a smaller move of the same signal is not counted.

## Evidence

Not graded. Seen before the bars, so not evidence: on Horse-only Hold'em cash hands of Dec 15 to 22 a complete own record turned 140 of 835 river folds of top pair or better into calls at +27.2 +/- 7.1 big blinds each (lane worker rivercall25). Nothing is claimed against people: their record is already complete.

## Prior Anchor

- Baseline: the live prices and thresholds, untouched.
- Population weight: unchanged (people's measured river cells; the style read's own reference).
- Own record: the same counts at the same weight, from more of his hands.
- No unshown cards: the showdown list and the holdings revealed at it; a mucked hand counts as mucked.

## Replay

- Replay: NOT RUN (not graded yet: the audited sets hold hands with a person, where part A changes nothing; the lane's grade job reads Horse-only hands from the first midnight after the pin)

## Tests

`server/src/engine/opponentMemoryCountsEveryHand.law.test.ts`, `server/src/engine/anOpponentMemoryThatCountsEveryHandIsFast.law.test.ts`.

## Off Status

- Off status: booked 2026-12-29. adapt26/job/RUN-GRADE.sh, re-pinned on the build that carries the told-again fix of 2026-12-24 (a hand of before the boot delivered again after it was counted twice in the bet record; fixed by fix28): window from 2026-12-25, four full days. The lane lead moves the pin and this date.
