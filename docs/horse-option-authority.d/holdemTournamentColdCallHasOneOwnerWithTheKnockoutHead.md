# holdemTournamentColdCallHasOneOwnerWithTheKnockoutHead: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request (`supabase/migrations/20261226180208_horse_option_register_cold_call_has_one_owner_with_the_knock.sql`). **Evidence NOT MET**: not graded yet. One build, one grade, on hands dealt from the first Chicago midnight after the final pin of the built tree, at least three days (lane `coldcall30/RUN-GRADE.sh`, run by the lane lead through the lane's grade guard; bars lane `coldcall29/BARS.md`, sha256 2227012392482cb8, hashed 2026-12-26 before this code, declaration, migration or law existed and before any hand of the window existed). Until a grade is MET the option stays OFF.

Built 2026-12-26 by PLO lead-27 worker coldcall30 (branch `agent/plo-lead27/coldcall-one-owner-with-knockout-head`), the successor of `holdemTournamentColdCallPricesThePlayersBehind` (#14025; graded NOT MET on 2026-12-24, a reading fault, and on 2026-12-26 on determinism, 9 decisions: real). The predecessor keeps its code, its law and its two grades, and stays OFF. Standing rulings kept: no blanket rule (a price, not a list of weak hands), Horses are not made passive, a stack of 20 bb or more facing an all in of under 3 bb calls with almost anything, identity never selects a strategy, one owner per decision.

## Why

- The defect: `docs/horse-root-causes.d/the-first-call-had-two-priced-owners-and-the-tables-draw-chose.md`. In a No Limit Hold'em bounty tournament, preflop, a Horse's first decision facing a lone first-in all in with players behind had two priced owners, and the first-caller table's seeded draw chose between them. The predecessor's price was asked only where the table DREW the call. Where the table drew the fold, `holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole` (ON since 2026-12-24) could turn that fold into a call, and nobody priced that call with the players behind. Both on, the answer followed the draw (9 of 45,589 decisions in the 2026-12-26 grade; 18 of 85 candidates on the Dec 23 hands).
- The owner was measured before any code (lane `coldcall29`, definitions and rule hashed before any value was read; seen hands of 2026-12-23 and 2026-12-25; switch rows live on 2026-12-26): both prices apply and disagree on 838 decisions in 696 hands, mostly with no draw at all (the table folds on every seed, the knockout head calls, the chip price is never asked). In the free-buy progressive knockout events, where production called them, the call is worth -1.272 +/- 0.537 bb against the fold with the heads collected counted (n 181; chips only -2.714 +/- 0.409). By the rule stated beforehand the chip price with the players behind owns. Read after the verdict: the knockout calls this price keeps earn +0.818 +/- 0.422 (n 511).
- Limit of that measurement: heads are valued for the free-buy progressive knockout events only. In paid bounty events the owner is assumed, not proven (chips only -2.720 +/- 0.682, n 19); the grade reports them apart (bar B13r).

## What It Does

The predecessor's price, table, constants and three conditions, unchanged and not refitted (`server/src/engine/HorseHoldemTournamentColdCallBehind.ts`, `holdemColdCallBehindPrice`), with ONE change: the first call is priced whoever made it.

- At the first-caller table (`HorseLogic`, NASH CALL VS JAM), where that table answers CALL and somebody behind can still act: as the predecessor. The call becomes the fold only where it is worth less than folding by more than one standard error and still is with every answer behind at 0.75 of its rate; the crumbs rule and the short all-in rule keep their calls; where the prize price is on and prices the call, it owns.
- The hand-off (`coldCallOwnsTheHeadChartCall`, one function): where the table answers FOLD and a bounty-head chart price would turn it into the call (`holdemExactHeadChartCall` of the knockout option, and the chart calls of its three predecessors `holdemDueHeadChartCall`, `holdemPoolHeadChartCall`, `holdemBountyHeadChartCall`), that price asks `coldCallGivesWay` once, with the same player and state, before it takes the decision. Where the call loses by the same three conditions the table's fold stands; otherwise the head price's call stands as today. The price reads the state alone, never the draw, so both sites give one answer.
- With the knockout option off or absent it is the predecessor, answer for answer. With this option off nothing is read and nothing changes: `coldCallGivesWay` and `coldCallOwnsTheHeadChartCall` return false first.
- It only ever turns a call into the fold. It adds no call and no wager, reads no identity, no unshown card and no clock, and draws nothing.
- Where both this option and its predecessor are on, this option reads (one note, its receipts).

What a reader of the notes should know: on a decision the hand-off folds, the knockout option's note (`holdemExactHeadOfLastDecision`) still says what its price found (`path chart_call`, `changed true`); the owner is named by this option's note (`coldCallBehindOfLastDecision`: `asked: 'head_call'`, `changed: true`) and by the receipt below. The knockout option's own change receipt is not written for that decision.

Order (`docs/horse-option-preemption.json`): `holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls` owns a call it prices and this option then does nothing (unchanged); this option owns the first call with players behind over `holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole` (the site is the line in `holdemExactHeadChartCall` that asks it).

Receipts: `holdem_tournament_cold_call_one_owner_priced_seen`, `_unpriced_seen`, and two per-hand rule receipts at the change site: `holdem_tournament_cold_call_one_owner_fold` (the table's call folded) and `holdem_tournament_cold_call_one_owner_head_call_fold` (the hand-off: a head price's call folded).

Shared lines edited in `HorseLogic.ts` (every other option's behaviour is unchanged with this switch off): `coldCallGivesWay` reads this option beside its predecessor, takes the call it is asked about, and can be read without deciding (`holdemColdCallBehindRead`, for the law and the grade); the note gains an optional field written only by this option; the four chart-call prices gain one line each. No file on a Graded-Code line of an option whose record says Evidence MET is touched (`scripts/ci/graded-code-touch.mjs`: no graded code touched).

## Drift and refit rule

The table is the predecessor's (`HorseHoldemTournamentColdCallBehind.data.ts`, fitted on hands of 2026-12-16 to 2026-12-22); its drift check and refit rule are the predecessor's and apply to both options: `horse-measured-table-pull.mjs` (kind `nlh-tournament-first-in-all-in`), then `npx tsx scripts/holdem-tournament-cold-call-behind-fit/fit.ts --pages <dir> --check` from `server/`. REFIT (exit 11): the ratio less two standard errors is below 0.75; WATCH (exit 10): outside 0.88 to 1.12 beyond error. Read it weekly and seven days after this option or any option that changes answers to an all in is switched on.

## Prior anchor

- Baseline: every player behind is the measured population of his cell (callers so far, role, chips to add, stack share); each player once; 30 players a cell, none over 30%. The predecessor's table, read through the predecessor's price.
- Population weight: none; a thin cell reads the next broader one.
- Own record: none.
- No unshown cards: the engine reads only the deciding Horse's own cards; the all-in ranges are every all in a Horse made, called or not; no person's cards or class are in the pull.

## Evidence

Not graded. Before the grade only seen-data work, none of it a grade:

- The owner's measurement (lane `coldcall29/read2.out`), above.
- The regression set of bar B0c, on the seen hands of 2026-12-23 and 2026-12-25 replayed with the switch rows live on 2026-12-26 (the knockout option ON): recorded in the lane log `coldcall30/LOG.md` with the head it was run on.
- Bars (lane `coldcall29/BARS.md`): the predecessor's bars carried over, determinism stated with the live switch rows (B8), the pair with the knockout option one seed at a time (B14, B14L), the owner is right with heads counted (B13: the calls given up in the conflict set, n >= 450, mean + 2 SE < 0), the knockout calls it keeps do not lose (B13k), the regression set (B0c), the pre-emption record (B10).

## Replay

- Replay: NOT RUN (not graded yet; no audited set of first calls with players behind exists in the repo, so no audited-decision scorer row is part of its bars)

## Tests

`server/src/engine/aHoldemTournamentColdCallHasOneOwnerWithTheKnockoutHead.law.test.ts`: see `docs/laws.d/server-src-engine-aHoldemTournamentColdCallHasOneOwnerWithTheKnockoutHead.md`. The predecessor's law (`aHoldemTournamentColdCallPricesThePlayersBehind.law.test.ts`) holds the price itself, which both options read.

## Off Status

- Off status: needs a test. Its one grade on its hashed bars (lane `coldcall29/BARS.md`; job `coldcall30/job`, prepared and not run), on hands dealt from the first Chicago midnight after the final pin, at least three days: determinism and the pair with the knockout option on the live switch rows, and the value of the calls it gives up and keeps with heads counted.
