# tournamentBubbleNeedsAPrizeBelowFirst: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. Not graded: Evidence NOT MET. This file does not switch anything on. Its bars were written and hashed before any option code (lane record `plo-lead16-01BNteGa/spinsfix26/BARS.md`, sha256 `b0235a490aa0f383...`, 2026-12-22 about 10:55 PM Chicago), on hands dealt from 2026-12-23 00:00 Chicago; one grade runs once from `spinsfix26/job/grade.sh B` through the lane's grade guard (`spinsfix26/RUN-GRADE.sh B`), earliest END 2027-01-16 (200 played-out changes). Two of its bars as first hashed cannot be met by a working option; an amendment marked looser (`BARS-AMEND-2.md`, hashed before the window opened) was accepted by the lane lead on 2026-12-23 before any grade data was read, and the verdict prints both readings.

Built 2026-12-22 by PLO lane worker spinsfix26 (branch `agent/plo-lead25/spins-rejam-and-bubble`) on the owner's order of 2026-12-22 to deep dive on the Spins, after the read-only audit `spins26/REPORT.md` (section 3.2) was re-tested with independent code.

## Why

`TournamentBrainContext` calls a decision near the bubble when the event is not in the money and the players left are at most max(paid + 1, ceil(paid x 1.15)). With ONE paid place and two players left that is true. Every heads-up Horse decision of a one-prize Spin carried the flag (11,557 of 11,557 stored Hold'em decisions, and every Omaha one, Nov 1 - Dec 22 2026), and every decision of a heads-up Sit & Go (2,290 of 2,290). One prize pays the last player standing: its prize equity is each stack's share of the chips. Two players left split what is unpaid the same way under any payout. Neither has a bubble.

What the flag did: the Hold'em bubble overlay (`x.bubble_medium_check`) checks one pair on wet turns and rivers when the Horse is covered with 15 to 45 big blinds. In that spot Horses check 83% +/- 2 heads-up (n 230) against 61% +/- 3 three-handed where the flag is false (n 212); the control (not covered) reads 61% against 65%; both halves of the period agree. Root cause: `docs/horse-root-causes.d/heads-up-for-one-prize-was-told-it-was-the-bubble.md`.

## What It Does

One statement of the fact, `tournamentBubbleFromPayout` (`TournamentBubbleFromPayout.ts`): the context's near-bubble line AND a paid place below first AND more than two players left. It is computed from three fields `TournamentBrainContext` already carries (`nearBubble`, `spotsPaid`, `playersLeft`); the context file itself is not changed (it is graded code of a switched-on option). With the option on, the outer frame of `HorseLogic.decide` hands the whole decision a tournament context whose `nearBubble` is that statement, so every reader inside the decision gets the same answer: the Hold'em overlay, the preflop charts, the Omaha first-in rule, the risk terms, in every game. Nothing else of the context changes. A Spin that pays second place (10x and up) keeps its real bubble three-handed. An incomplete context (unknown paid places or field) keeps the flag it was told.

Receipts: `tournament_bubble_from_payout_seen` (occurrence counter), `tournament_bubble_from_payout_decided` (per hand: the option read the hand).

## Prior anchor

- Baseline: the event's real payout rows and field, as the context already carries them.
- Population weight: none.
- Own record: none.
- No unshown cards: no card is read.

## Evidence

Not graded. The cost of the false flag is not measured: the grade plays each changed decision out on the real cards.

## Replay

- Replay: NOT RUN (the grade replays stored decisions of the window, arms off / on / off again)

## Tests

`server/src/engine/aBubbleNeedsAPrizeBelowFirst.law.test.ts` (the statement at every paid / left pair, Malmuth-Harville linearity computed in the test, every Spin multiplier's real payout, the context's own line, the decision with its RED arm, a real bubble kept, off equal to absent, receipts, cost).

## Off Status

- Off status: booked 2027-01-16. spinsfix26/RUN-GRADE.sh (option B): one build, one grade, on its hashed bars; the date is the estimate of when the window holds enough changed decisions, and the lane lead sets the end.
