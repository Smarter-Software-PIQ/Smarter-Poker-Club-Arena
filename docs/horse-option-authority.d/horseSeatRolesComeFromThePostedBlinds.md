# horseSeatRolesComeFromThePostedBlinds: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by `supabase/migrations/20261222063937_horse_option_register_seat_roles_come_from_the_posted_blinds.sql` (2026-12-22). Never on, never in shadow, not graded. One build, one grade, on hands dealt from 2026-12-23 00:00 Chicago with an END no earlier than 2026-12-26 00:00 Chicago (lane `seatorder24/job/grade.sh`, run by the lane lead through the lane's grade guard). Bars: lane record `plo-lead16-01BNteGa/seatorder24/BARS.md`, sha256 `e043f171ce538c3e3ff2b201fb2c16533b53142bff9d5809ff7396d6058530b6`, written before the code; `BARS-AMEND-1.md`, sha256 `717b797532fc51fda85b8aea5204c0981585b93e2e0e69ef86b71a49a5cb21f8`, after it; both before any hand of the grade window existed. This file does not switch anything on and claims no evidence: Evidence NOT MET until the grade says otherwise.

Built 2026-12-22 by PLO lead-24 worker seatorder24 (branch `agent/plo-lead24/seatorder24`, on top of #13949).

## Why

- In a tournament the small blind can be dead: the player who posted the big blind last hand has left, so nobody posts it (TDA Rule 30, `server/src/engine/deadButton.ts`). 944 of about 40,000 tournament Hold'em hands of 12 hours on 2026-12-21/22 (2.4%), 45 of them with a person dealt in; no cash hand.
- `HorseLogic.dealtSeatOrder` walked from the button and called the first seat the small blind and the second the big blind. In those hands the real big blind was read as the small blind and the first seat to act as the big blind. Measured (lane `newplayer24/REPORT.md`): the big blind continued 18% +/- 5 (n 72) against an open where it normally continues 43% (n 3,367), and the first seat opened 27% +/- 4 (n 133) against 19% (n 5,855).

## What It Does

Where three or more are dealt, a big blind was posted and the small blind is dead (`gs.blindSeats`, recorded by `HandController.postBlinds`), every reader of a seat's role takes it from those posts through one source, `server/src/engine/HorseSeatRoles.ts`: the position class, the players-behind index of every chart, the caller kind, the tournament atlas label and ring size, the solver label, the order of the players still to act, the attribution receipt and the independent replay. The empty small-blind slot keeps its place at the head of the ring, so only the two misread seats and the ring size move; the last seat stays the last. The option is the outermost frame of the decision, so every path and every decide entered inside it reads the same roles.

In every other hand, a hand whose button seat is empty but whose small blind was posted included, nothing is read differently. No table, no identity, no draw, no stage rule.

Order with other options: it changes an input of all of them and has no answer of its own, so it can neither hide nor be hidden. `holdemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost` already reads the posts itself; its price is the same number with this option on or off (law).

Receipt: the per-hand rule receipt `horse_seat_roles_from_posts_decided` (before none: it names every decision made with a corrected role, so also those the role left as they were).

## Evidence

Not graded. The deciding bar is role correctness, not chips: against people about 30 decisions a week change, far too few for real chips to decide (months to years). A role is a fact the engine records, so the bar is 0 wrong roles over every layout and 100% agreement with the recorded posts in the window; behaviour (the big blind's defence and the first seat's opens move toward normal) and a duplicated simulation (chips and prize money not worse) are the safeguards.

Development figures (seen data and development seeds, never a grade), 2026-12-22:

- Replay of 12 hours of 2026-12-21 (449 affected hands, 3,574 decisions, 144 changed, 2 of them with a person): 0 wrong roles, 0 changes in 3,893 decisions of other hands; the big blind's defence of one raise 10.6% -> 28.2% (n 104; comparable hands 40.0% +/- 3.7), the first seat's raises 20.3% -> 14.7% (n 309; comparable 12.2% +/- 1.8).
- Simulated hands with a dead small blind, one Horse on against the same Horse off: far from the money +3.5 +/- 1.2 bb per 100 seats dealt (41,940 pairs). **10% from the money the prize value is LOWER: -13.0 +/- 3.1 millionths of the prizes per seat dealt (116,670 pairs), while the chips are higher (+1.1 +/- 0.4 bb per 100).** On these figures the prize bar (B4) of the grade fails, and no bar was loosened for it.
- Where that loss comes from (looked at afterwards, so a lead, not a proof): folds of a stack under 15 bb that become an all in or a call. The correct role hands those stacks the ranges every other hand uses, and those ranges ignore prize money near the money. That is the leak `holdemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost` and its sister options address; it is not a role error. Until they are on, this option should not be switched on.

## Replay

- Replay: NOT RUN (the one grade replays the window, arms off / on / offf, seeds 1, 7, 42)

## Tests

`server/src/engine/aSeatRoleComesFromTheBlindsReallyPosted.law.test.ts`: over every set of two to nine dealt seats on nine chairs and every pair of seats the last blinds can have held (36,144 layouts), each role equals what `HandController` posted, and the same check fails with the option off in every hand with a dead small blind; no decision and no random number moves where both blinds are posted; the same hand over the 169 hand classes is defended and opened within 2 points of the hand whose small blind posted and folded (off, more than 5 points away in all six lines); the live client's attribution check accepts the decisions; a census refuses a new walk from the button outside the shared source (`server/src/engine/seatRoleButtonWalks.census.json`).

## Off Status

- Off status: booked 2026-12-26. seatorder24/RUN-GRADE.sh; the lane expects NOT MET on prize money.
