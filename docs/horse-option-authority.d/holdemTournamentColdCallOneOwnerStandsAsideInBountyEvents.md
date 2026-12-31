# holdemTournamentColdCallOneOwnerStandsAsideInBountyEvents: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request (`supabase/migrations/20261227213951_horse_option_register_cold_call_one_owner_stands_aside_in_bo.sql`). **Evidence NOT MET**: it is a scope, not a price, and has no grade of its own; what it owes before any ON is below ("Off Status").

Built 2026-12-27 by PLO lead-28 worker item13b28 (branch `agent/plo-lead28/coldcall-one-owner-scope-not-bounty`), on lead-28's ruling of 2026-12-27 for fix-list item 13. It is a scope of `holdemTournamentColdCallHasOneOwnerWithTheKnockoutHead` (lane coldcall30, graded first on 2026-12-30): that option's code, table, law and grade are not changed.

## Why

- The cause: `docs/horse-root-causes.d/the-cold-call-table-has-no-key-for-the-kind-of-event.md`. The one-owner option prices the first call of a lone first-in all in over what the players behind can do, from a measured table of how often they come in. That table has no key for the kind of event. On the seen day 2026-12-25 (development data), with the table as it stands, Horses still to act came in 0.997 +/- 0.017 times as often as the table says in events that are not bounty events and 1.472 +/- 0.021 times in bounty events, since `holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole` went on (lane `repair28/refit/control.txt`). By the option's own population rule a table that far off must be refitted before ON, and a refit with the same keys lands between the two kinds and is too high for the events where it holds today.
- A switch is all or nothing. So the option could only wait for its next version (the table keyed by the kind of event) even where its evidence holds. This scope lets the option go ON in the events where the table holds, and only there.

## What It Does

- ONE read, at `HorseLogic.coldCallOneOwnerIsOn`, which is the one place the decision reads `holdemTournamentColdCallHasOneOwnerWithTheKnockoutHead` (`coldCallGivesWay` and `coldCallOwnsTheHeadChartCall` both ask it). With this scope on and the one-owner option on, the one-owner option is read as OFF when the event is a bounty event.
- A bounty event is exactly what the option's grade calls one: `tournaments.is_pko` or `is_bounty` or `is_mystery_bounty` (the grader's `pull_bounty.py`; the sub-read declaration `repair28/subread/SUBREAD-DECL.md`), which the live context builder copies into the decision's public stage as `isPko`, `isBounty`, `isMysteryBounty` (`TournamentBrainContext`). Nothing else makes an event a bounty event here: not a bounty factor, not a head figure. Where the kind of event is not known (`bounty_type_state_missing`) the one-owner price is out of scope already and nothing acts.
- In a bounty event, scope + option decide exactly as with the option off: the same action, the same draws, the same note and the same receipts (the predecessor `holdemTournamentColdCallPricesThePlayersBehind`, where it is on, reads as it does with the one-owner option off; the knockout head's chart call stands as it does today). The only difference is this scope's own occurrence counter.
- In every other event, scope + option decide exactly as the option on, receipt for receipt.
- Alone, or with the one-owner option off, it reads nothing and changes nothing.
- It adds no price, no call and no wager, reads no identity, no unshown card and no clock, and draws nothing.

Receipt: `holdem_tournament_cold_call_one_owner_bounty_event_aside_seen` (an occurrence counter: with both on, a first call was put to the one-owner option in a bounty event and it stood aside; counted before the price is read, so it also counts calls the price would not have priced). It has no per-hand rule receipt: it never changes an action by itself.

Shared lines edited in `HorseLogic.ts` (with this switch off every option's behaviour is unchanged): the two reads of `holdemTournamentColdCallHasOneOwnerWithTheKnockoutHead` (in `coldCallGivesWay` and `coldCallOwnsTheHeadChartCall`) go through the new gate. No file on a Graded-Code line of an option whose record says Evidence MET is touched. The one-owner option's graded commit (ea91abdfe6f3) is an ancestor of this change and is not rewritten; its grade replays on its own pinned tree.

Switch order when the day comes: this scope ON first, then the one-owner option ON. Both are acting switch changes of a Hold'em tournament option.

## Prior anchor

- None of its own: it holds no number. The one-owner option's table and price are read unchanged where the scope lets it act.

## Evidence

Not graded, and it has no window of its own. What stands for it:

- In events that are not bounty events it changes nothing against the one-owner option, so that option's evidence there is its evidence: the declared sub-read of the 2026-12-30 grade on events that are not bounty events (`repair28/subread/SUBREAD-DECL.md`, hashed and countersigned before any hand of the window was read) and the population test on those events.
- In bounty events it is the option-off arm, which every grade of the one-owner option replays as its base.
- The law (`server/src/engine/aHoldemTournamentColdCallOneOwnerStandsAsideInBountyEvents.law.test.ts`) holds both statements on every recorded real No Limit Hold'em tournament preflop decision of the repository and on built first calls, and the flag-off replay holds that the edited shared lines change nothing with both switches off.

## Replay

- Replay: NOT RUN (a scope with no audited decision set of its own; the flag-off replay is its proof that off is off)

## Tests

`server/src/engine/aHoldemTournamentColdCallOneOwnerStandsAsideInBountyEvents.law.test.ts`: see `docs/laws.d/server-src-engine-aHoldemTournamentColdCallOneOwnerStandsAsideInBountyEvents.md`.

## Off Status

- Off status: acts with its parent. It needs its parent's test and an independent review: it may go ON only together with the one-owner option, only if that option's 2026-12-30 grade ends Evidence MET with its declared sub-read MET and the population test PASS on events that are not bounty events (lead-28's ruling, 2026-12-27), and only after an independent review of this change (the request names what the reviewer must check: lane `item13b28/REVIEW-REQUEST.md`). Anything less: it stays OFF.
