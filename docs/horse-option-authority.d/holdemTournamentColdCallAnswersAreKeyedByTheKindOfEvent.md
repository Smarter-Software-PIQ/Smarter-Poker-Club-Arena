# holdemTournamentColdCallAnswersAreKeyedByTheKindOfEvent: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request (`supabase/migrations/20261227222418_horse_option_register_cold_call_answers_keyed_by_event_kind.sql`). **Evidence NOT MET**: not graded. Its bars were hashed and countersigned before any of its code, its table or a hand of its window existed (lane `item13b28/v2/BARS.md`, sha256 d9eedfe86aa9..., 2026-12-27 3:46 PM Central).

Built 2026-12-27 by PLO lead-28 worker item13v2-28 (branch `agent/plo-lead28/coldcall-answers-keyed-by-event-kind`) on the bars and design of worker item13b28, for fix-list item 13 (calling all ins before the flop without pricing the players still to act). It is the next version of `holdemTournamentColdCallHasOneOwnerWithTheKnockoutHead` (lane coldcall30, graded first on 2026-12-30). That option, its scope `holdemTournamentColdCallOneOwnerStandsAsideInBountyEvents`, the predecessor `holdemTournamentColdCallPricesThePlayersBehind`, their table, laws and grades are not changed.

## Why

- The cause: `docs/horse-root-causes.d/the-cold-call-table-has-no-key-for-the-kind-of-event.md`. The one-owner option prices the first call of a lone first-in all in over what the players still behind can do, from a measured table of how often they come in. The table has no key for the kind of event. Since `holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole` went on (2026-12-24) Horses behind come in far more often in bounty events: on the held-out day 2026-12-26, 1.481 +/- 0.021 times as often as the table says in bounty events (8,952 answers) and 0.968 +/- 0.016 times in other events (6,453 answers).
- A refit with the same keys cannot cure it: one table for every event, refitted on the new play, read 1.147 +/- 0.015 in bounty events and 0.806 +/- 0.013 in other events on the held-out day, which is the harmful side (the price would fold calls that win). The same fit made on each kind of event alone read 0.980 +/- 0.013 and 1.017 +/- 0.017. The rule that chose between the two was declared and hashed before any rate was read (lane `repair28/refit/REFIT-DECL.md`; result `repair28/refit/out/forms.txt`).

## What It Does

- The one-owner price with ONE change: what a player still to act does once the all in has been called is read from the answer table of the EVENT'S KIND. Same price, same three conditions (the call loses by more than the error of what was read; it still loses with the answers behind a quarter rarer; the crumbs rule keeps its call), same one hand-off to the four bounty-head chart-call prices (`coldCallOwnsTheHeadChartCall`), same hand-off to the prize price.
- A bounty event is the grader's meaning and the scope's: `isPko`, `isBounty` or `isMysteryBounty` of the event's public stage (`tournaments.is_pko`, `is_bounty`, `is_mystery_bounty`), read at `HorseLogic.coldCallEventKind`. An event whose kind is not known (`bounty_type_state_missing`) is out of the price's scope, as today.
- The table is a NEW file, `server/src/engine/HorseHoldemTournamentColdCallBehindByEventKind.data.ts` (136 cells for bounty events, 116 for other events); the old table is not edited. Its rates are the final table of the declared refit (28,574 hands of 2026-12-24 06:30 UTC to 2026-12-27 06:00 UTC: 12,601 in bounty events, 15,973 in others; public actions, stacks and the event's flags only, no card). Not fitted, and v1's: the hand classes of the all in (`COLD_CALL_JAMS`) and the two band numbers of each answer cell.
- Where it is on it reads, whatever `holdemTournamentColdCallHasOneOwnerWithTheKnockoutHead`, `holdemTournamentColdCallOneOwnerStandsAsideInBountyEvents` and `holdemTournamentColdCallPricesThePlayersBehind` say (one note, its own receipts): it acts in both kinds of event.
- Off: nothing is read and nothing changes.
- It only ever turns a call into the fold. It reads no identity, no unshown card and no clock, and draws nothing.

Receipts: `holdem_tournament_cold_call_keyed_priced_seen`, `_unpriced_seen`, and two per-hand rule receipts at the change site: `holdem_tournament_cold_call_keyed_fold` (the first-caller table's call) and `holdem_tournament_cold_call_keyed_head_call_fold` (the hand-off). The note (`coldCallBehindOfLastDecision`) carries `table`: the kind of event whose table was read.

Shared lines edited (with this switch off every option's behaviour is unchanged; the flag-off replay and the law hold it): in `HorseHoldemTournamentColdCallBehind.ts`, `coldCallAnswer` and `priceColdCall` take the answer table as a last argument whose default is the v1 table, so every caller of today reads what it read; in `HorseLogic.ts`, `holdemColdCallBehindPrice` passes a table on, and `coldCallGivesWay` and `coldCallOwnsTheHeadChartCall` read this option before the one-owner gate.

## Drift and refit rule

The table is this option's own. Its drift is read in each kind of event alone, by the measure of its bars (BK): the times a player still to act came in over the sum of the table's own call and move-over rate at his key, the table of the event's kind, forced acts left out, error by player. Pull: `horse-measured-table-pull.mjs` kind `nlh-tournament-first-in-all-in-public` (public fields only; `server/scripts/holdem-tournament-cold-call-behind-fit/public-first-in-all-in-export.sql`). Reproduce: from `server/`, `npx tsx scripts/holdem-tournament-cold-call-behind-fit/fit-by-event-kind.ts --from "2026-12-24 06:30:00" --to "2026-12-27 06:00:00" --out src/engine/HorseHoldemTournamentColdCallBehindByEventKind.data.ts --pages <dir> ... --check` (byte for byte). WATCH: outside 0.88 to 1.12 beyond two standard errors in either kind. REFIT: under 0.75 beyond error in either kind, or calls alone over 1.25 beyond error. Read it weekly and seven days after this option, or any option that changes how Horses answer an all in, is switched. A refit is never an edit of this file: it ships as a new default-OFF option with bars hashed first (`docs/ops/horse-measured-table-refits.md`).

## Prior anchor

- None typed: every rate is measured (each player once, 30 players or more a cell, no player over 30% of a cell). The bands and the all-in classes are v1's measured numbers.
- PEOPLE: the table is fitted on Horses and people together and people are 0.8% of it (384 of 50,442 answers). On the fit's own days people and Horses are not told apart over all answers (people come in 0.864 +/- 0.103 times as often as the table says, Horses 1.008 +/- 0.006), but by chips to add they differ: under 3 big blinds people come in 0.62 +/- 0.07 times as often (62 answers by 27 people), at 6 or more 1.43 +/- 0.19 times (160 answers by 39). That refutes the pooling against people; it is on record (`docs/horse-fitted-shades.json`, `populationPoolings.refuted`) and `aFittedShadeDeclaresWhatItPools.law.test.ts` holds this option off or watch-only until its people test passes.

## Evidence

Not graded. One grade, run once, on its hashed bars (lane `item13b28/v2/BARS.md`): the one-owner option's bars carried over on this option's answers, and gates of its own: the table holds in each kind of event on the window's own hands (BK1, BK2: at least 1,000 answers each), events that are not bounty events each alone (BN), bounty events each alone (BB), and the regression set on the seen days (B0c). Window: from the first Chicago midnight after the last of the final pin, 2026-12-29 11:59 PM Central, and (if the one-owner option is switched on after its own grade) the verified switch; first END three days later.

- What is shown so far, on seen days only and not a grade: the table reproduces byte for byte from the pulled pages; its cells equal the declared refit's final table (252 cells, 0 differences); on the held-out day of the refit Horses read 0.980 +/- 0.013 in bounty events and 1.017 +/- 0.017 in other events.

## Replay

- Replay: NOT RUN (not graded yet; no audited set of first calls with players behind exists in the repo, so no audited-decision scorer row is part of its bars)

## Tests

`server/src/engine/aHoldemTournamentColdCallAnswersAreKeyedByTheKindOfEvent.law.test.ts` and `server/src/engine/aHoldemTournamentColdCallAnswersKeyedWithTheOldTableIsTheOneOwnerPrice.law.test.ts`: see `docs/laws.d/server-src-engine-aHoldemTournamentColdCallAnswersAreKeyedByTheKindOfEvent.md` and `docs/laws.d/server-src-engine-aHoldemTournamentColdCallAnswersKeyedWithTheOldTableIsTheOneOwnerPrice.md`. The predecessor's law holds the price itself, which all three options read.

## Off Status

- Off status: needs a test. Its one grade on its hashed bars, then the population test for ON its bars declare (people's answers by chips to add, minimums not loosened), then an independent review and the lead's switch. A pass of the grade alone is "Evidence MET only": watch-only.
- Gap (open): against people the table is refuted by chips to add on its own fit days (see Prior anchor). People are few at these tables; where a person is still to act with under 3 big blinds to add the price counts on him coming in more often than people do. Closed only by the population test passing on the window, or by a later version that reads the player behind on public play.
- Gap (open): the meaning of a bounty event is the three flags of the event row. An event that pays heads with none of the three set would be read with the other events' table; none is known.
