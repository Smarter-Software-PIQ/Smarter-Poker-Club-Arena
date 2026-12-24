# holdemTournamentBigBlindCallShareIsReplicated: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261224162607_horse_option_register_big_blind_call_share_replicated`. **Evidence NOT MET (not graded yet).** Its bars were written and hashed before any option code (lane record `plo-lead16-01BNteGa/nlh28/BARS-SHAPE.md`, sha256 `f2684c1d48aaeb05703f1b5677e3bb6d83a9b2368679e139800a4d0879cc3a9c`). Nothing here claims MET.

Built 2026-12-24 by lane lead-25 worker nlh28 from the diagnosis of the parent's first grade (`succ27/B/WHY.md` section 3). Root cause: `docs/horse-root-causes.d/the-big-blind-call-share-kept-one-weeks-hand-shape-noise.md`.

## What It Does

It acts only where its parent `holdemTournamentBigBlindCallIsPricedAtEffectiveDepth` acts: No Limit Hold'em tournaments, the big blind's fold to one small open at 25 big blinds effective or less. With the parent off it does nothing.

The parent's price multiplies the hand's equity against the opener's measured range by a realised share: a base, a term for blind against blind, a term for 12 big blinds or less, and a term for the hand's shape (12 shapes). With this option on the same price is taken with the share read without the hand-shape term (`HorseHoldemTournamentBigBlindCallReplicated.ts`). The base and the two terms that are kept come from the parent's own table. Ranges, the opener's fold to an all in, the 0.7 lower share, the 0.25 big blind margin and the all-in rule are the parent's, unchanged.

It never folds a hand the parent calls: the parts kept stand above the 0.7 lower share in every cell. It adds calls for the shapes whose term was negative, and it can move the choice between the call and the all in. The parent's module and table are not edited; the new file holds a copy of the parent's price with the share handed in, and the law holds that copy to the original. No identity, no random draw. Off: identical.

## Prior anchor

- Baseline: the parent's answer, kept wherever the two prices agree.
- Population weight: the parent's table (`HorseHoldemTournamentBigBlindCall.data.ts`, hands of 2026-12-04 to 2026-12-10); this option reads fewer of its numbers, and adds none.
- Own record: none read.
- No unshown cards: public actions, stacks and the deciding Horse's own cards.

## Evidence

Not graded. Development figures (seen hands, never grade evidence):

- The shape terms do not repeat. Fitted on Dec 4-10 and on Dec 16-22 apart (the repository fit): small pairs +0.108 then -0.288, ace suited -0.299 then +0.102, broadway offsuit +0.267 then +0.015. Fitted on both weeks together (38,270 played calls of 1,000 Horses; lane record `nlh28/item5/tables-two-weeks.json`) with a term kept only as far as the two weeks repeat it, the precision-weighted covariance of the weeks' twelve shape terms is -0.0013: every shape term is 0. Blind against blind (+0.026) and 12 big blinds or less (+0.008) repeat.
- In chips on Dec 16-22 (succ27): small pairs were priced 1.00 +/- 0.24 big blinds above what they realised.
- Inside Dec 16-22 the two halves of the week do agree with each other (covariance +0.0085): the terms move between weeks, which is a change of play, not noise inside a week. A table refitted on the newest week alone would carry terms the following week may not repeat.

Not proven: that the calls it adds earn. No decision of this option has been replayed on real hands yet.

- Off status: waiting for its grade. Built 2026-12-24 (nlh28); bars hashed before the code. It is graded with its parent on; the parent's own last grade is booked on hands from 2026-12-25.

## Replay

- Replay: NOT RUN (the lane's one grade replays the recorded decisions of its window through the pinned build)

## Tests

`server/src/engine/aHoldemTournamentBigBlindCallShareIsReplicated.law.test.ts`.
