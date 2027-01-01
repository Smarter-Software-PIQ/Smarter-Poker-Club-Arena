# holdemTournamentHeadsUpShortBigBlindCallsASmallOpenAtItsPrice: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. Not graded: Evidence NOT MET. This file does not switch anything on. Its bars (lane record `plo-lead16-01BNteGa/huopen3/bbcall/BARS-BBCALL.md`, sha256 45a8a5e299bd) were hashed and countersigned before any line of the code existed and before any hand of the test window was dealt.

Built 2026-12-28 by PLO/NLH lane worker huopen3 for lead-28.

## Why

Heads-up at 15 big blinds or less in play the big blind folded 502 of 615 small opens and called once. Cause: `docs/horse-root-causes.d/the-short-heads-up-big-blind-had-no-call.md`.

## What It Does

The last two players of a no-limit hold'em tournament (one board, no straddle, never All-In-Or-Fold, never a satellite, the tournament context trusted), the Horse the big blind on its first decision, facing the one raise of the hand, 3 big blinds or less, neither the raise nor the call all in, under 20 big blinds in play (the smaller of the two stacks, chips already in included): where the engine's answer is a FOLD, it becomes the CALL if `q x P - (1 - q) x C > 0.10` big blinds. P is the pot with the antes, C the call, q the lower of 0.7 of the hand's equity and the repo's measured out-of-position share at the stack-to-pot ratio the call leaves (`HorseHoldemTournamentHeadsUpShortBigBlindCall.ts`). A call, a raise or an all-in the engine chose is never changed and no all-in is added.

One owner per decision: with `holdemTournamentHeadsUpBigBlindDefenceIsPriced`, `holdemTournamentShortHandedBlindsArePriced`, `holdemTournamentShortHandedBlindsReadTheOpener`, `holdemTournamentShortStackAndBountyIsPriced` or `holdemTournamentCommittedRaiseIsPriced` on, it adds nothing. From 20 big blinds in play `huBbDefendsUnreadToPrice` (live) answers.

Receipts: `holdem_tournament_hu_short_bb_call_call` (per hand), and the counters `_priced_seen`, `_fold_kept_seen`, `_opener_record_seen`, `_unpriced_seen`.

## Prior anchor

- Baseline: the engine's own answer, kept everywhere but at a fold whose call pays.
- Population weight: the measured heads-up open share at the stack in play (`HU_OPEN_RAISE_SHARE`, each player counted once) sets the opener's range where he has no record of his own.
- Own record: his own heads-up first-in raise share replaces it at 10 chances or more, past two standard errors.
- No unshown cards: public actions and stacks and the deciding Horse's own two cards.

## Evidence

Not graded, and no replay has run. Known limits: nobody has played these calls at 15 big blinds or less, so the grade takes what the Horse earns after the flop from deeper calls (12 to 25 big blinds) and judges a second time at a flat 0.7. By the lead's ruling an ON is provisional until 40 of its own calls are played out. Four earlier options at this node failed their grades; this one was narrowed after reading why.

## Replay

- Replay: NOT RUN (the audited-decision scorer was not run; no replay of this option had run when this file was written)

## Tests

`server/src/engine/aHeadsUpShortBigBlindCallsASmallOpen.law.test.ts` and `aHeadsUpShortBigBlindCallsASmallOpenIsFast.law.test.ts`.

## Off Status

- Off status: booked 2027-01-12. Built 2026-12-28, not proven on results. Its test is declared and countersigned (BARS-BBCALL, lead-28, 2026-12-28, sha256 45a8a5e299bd): hands dealt from 2026-12-29 00:00 Central with the option off, read weekly from the END of 2027-01-12 00:00 Central if the minimums are met, the last at 2027-02-09 00:00 Central. Until a pass the option stays off.
