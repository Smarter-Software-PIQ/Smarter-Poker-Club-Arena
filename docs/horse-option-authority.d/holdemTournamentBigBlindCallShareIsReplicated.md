# holdemTournamentBigBlindCallShareIsReplicated: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261224162607_horse_option_register_big_blind_call_share_replicated`. **Evidence NOT MET (not graded yet).** Its bars (second design) were written and hashed before the code that makes it (lane record `plo-lead16-01BNteGa/nlh28/BARS-SHAPE-2.md`, sha256 `18a6126ab947f3c4fc0ca4ecf43bbd601c8f876c327edd7a01642cb2966f97b8`; they supersede `BARS-SHAPE.md`, sha256 `f2684c1d...`, which is kept). Nothing here claims MET.

Built 2026-12-24 by lane lead-25 worker nlh28 from the diagnosis of the parent's first grade (`succ27/B/WHY.md` section 3). Root cause: `docs/horse-root-causes.d/the-big-blind-call-share-kept-one-weeks-hand-shape-noise.md`.

## What It Does

It acts only where its parent `holdemTournamentBigBlindCallIsPricedAtEffectiveDepth` acts: No Limit Hold'em tournaments, the big blind's fold to one small open at 25 big blinds effective or less. With the parent off it does nothing.

The parent's price multiplies the hand's equity against the opener's measured range by a realised share: a base, a term for blind against blind, a term for 12 big blinds or less, and a term for the hand's shape (12 shapes). With this option on the same price is taken with the share read without the hand-shape term for eleven shapes, and with a fixed -0.081 for ace-high offsuit (`HorseHoldemTournamentBigBlindCallReplicated.ts`, `BIG_BLIND_CALL_A_OFF_SHAPE_TERM`; the parent's table holds -0.103 for that shape). The base and the two terms that are kept come from the parent's own table. Ranges, the opener's fold to an all in, the 0.7 lower share, the 0.25 big blind margin and the all-in rule are the parent's, unchanged.

It never folds a hand the parent calls: eleven shapes stand above the 0.7 lower share without their term, and ace-high offsuit at -0.081 stands above the parent's own share for it. It adds calls for shapes whose term was negative, and it can move the choice between the call and the all in.

Second design, and a selection: the first design dropped all twelve terms. Its development rehearsal showed that nearly all the calls it added were ace-high offsuit, the one shape whose term read negative in every period looked at. The lead ruled the ace-high offsuit term is kept, fixed at the pooled read of two weeks (-0.081), never refitted for this option's grade. Keeping the ace-high offsuit term was chosen AFTER looking at the hands of Dec 4 to Dec 23 (one shape picked out of twelve), so nothing dealt before 2026-12-25 00:00 Chicago is evidence for this option. The parent's module and table are not edited; the new file holds a copy of the parent's price with the share handed in, and the law holds that copy to the original. No identity, no random draw. Off: identical.

## Prior anchor

- Baseline: the parent's answer, kept wherever the two prices agree.
- Population weight: the parent's table (`HorseHoldemTournamentBigBlindCall.data.ts`, hands of 2026-12-04 to 2026-12-10); this option reads fewer of its numbers, and adds none.
- Own record: none read.
- No unshown cards: public actions, stacks and the deciding Horse's own cards.

## Evidence

Not graded, and NO EVIDENCE YET. Keeping the ace-high offsuit term was chosen AFTER looking at the hands of Dec 4 to Dec 23 (one shape picked out of twelve), so nothing dealt before 2026-12-25 00:00 Chicago is evidence for this option. The figures below are why the option was designed this way; they are seen hands and support nothing:

- The shape terms do not repeat. Fitted on Dec 4-10 and on Dec 16-22 apart (the repository fit): small pairs +0.108 then -0.288, ace suited -0.299 then +0.102, broadway offsuit +0.267 then +0.015. Fitted on both weeks together (38,270 played calls of 1,000 Horses; lane record `nlh28/item5/tables-two-weeks.json`) with a term kept only as far as the two weeks repeat it, the precision-weighted covariance of the weeks' twelve shape terms is -0.0013: every shape term is 0. Blind against blind (+0.026) and 12 big blinds or less (+0.008) repeat.
- In chips on Dec 16-22 (succ27): small pairs were priced 1.00 +/- 0.24 big blinds above what they realised.
- Inside Dec 16-22 the two halves of the week do agree with each other (covariance +0.0085): the terms move between weeks, which is a change of play, not noise inside a week. A table refitted on the newest week alone would carry terms the following week may not repeat.

- Ace-high offsuit: Dec 4-10 -0.103, Dec 16-22 -0.050 +/- 0.057, both weeks pooled -0.081 +/- 0.040. The pooled twelve-shape rule would set it to 0 with the rest; it is kept by the selection stated above.

Not proven: that the calls it adds earn, or that its moves between the call and the all in earn. No decision of this build has been graded.

- Off status: booked 2026-12-30. nlh28/shape2/RUN-GRADE.sh (bars nlh28/BARS-SHAPE-2.md, hashed before the code): one build, one grade, on hands dealt from 2026-12-25 only (the kept ace-high offsuit term was selected after looking at Dec 4-23); graded with its parent on; five whole days needed.

## Replay

- Replay: NOT RUN (the lane's one grade replays the recorded decisions of its window through the pinned build)

## Tests

`server/src/engine/aHoldemTournamentBigBlindCallShareIsReplicated.law.test.ts`.
