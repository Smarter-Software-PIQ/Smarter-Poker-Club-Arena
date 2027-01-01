# horseSeatRolesComeFromThePostedBlinds: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by `supabase/migrations/20261222063937_horse_option_register_seat_roles_come_from_the_posted_blinds.sql` (2026-12-22). Never on, never in shadow. **Evidence NOT MET**: graded once (2026-12-26 03:04 AM Chicago; window 2026-12-23 00:00 to 2026-12-26 00:00 Chicago; graded tree 9ffab1998164; lane `seatorder24/job/runs/end-2026-12-26_00-00`, run by the lane lead through the lane's grade guard, status CLEAN). NOT MET on prize money (bar B4, duplicated hands dealt in dead-small-blind layouts, one Horse on against the same Horse off, same cards and seeds): in a field 10% from the money on - off is -15.22 +/- 3.60 millionths of the prizes, and tables of 3 and of 4 dealt are each proven losing there; the same bar in chips and every other bar passed (section "The grade" below). The verdict stands as recorded, the option stays OFF, and the hands of that window never grade it again. Bars: lane record `plo-lead16-01BNteGa/seatorder24/BARS.md`, sha256 `e043f171ce538c3e3ff2b201fb2c16533b53142bff9d5809ff7396d6058530b6`, written before the code; `BARS-AMEND-1.md`, sha256 `717b797532fc51fda85b8aea5204c0981585b93e2e0e69ef86b71a49a5cb21f8`, after it; both before any hand of the grade window existed. This file does not switch anything on and claims no evidence.

Built 2026-12-22 by PLO lead-24 worker seatorder24 (branch `agent/plo-lead24/seatorder24`, on top of #13949).

## The grade (2026-12-26): NOT MET on prize money

One build, one grade, as the bars said. Replayed 79,825 decisions (162 refused by the driver, 0 arm errors); 28,839 affected in 3,572 hands (1,464 with a person dealt in); 1,491 answers changed (71 with a person).

| Bar                                                                               | Result                                                                                                                                                                                                    |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B0 off = absent                                                                   | PASS: 0 differences of 79,825                                                                                                                                                                             |
| B1 on, not affected                                                               | PASS: 0 differences of 50,986 decisions (698 hands with an empty button)                                                                                                                                  |
| B2 roles against the recorded posts                                               | PASS: 0 wrong of 28,839 decisions in 3,572 hands                                                                                                                                                          |
| B3 the big blind facing one raise continues                                       | PASS: off 18.4%, on 43.9% (n 1,029), normal 46.6% +/- 1.0% (n 2,404); paired move +25.5% +/- 1.3%                                                                                                         |
| B3 the first seat to act raises                                                   | PASS: off 25.9%, on 17.4% (n 2,615), normal 14.6% +/- 0.5% (n 5,035); paired move -8.5% +/- 0.5%                                                                                                          |
| B3c other seats                                                                   | PASS: opening +0.0% +/- 0.0% (n 5,349); facing a raise -3.1% +/- 0.3% (n 4,308)                                                                                                                           |
| B4 chips (duplicated hands, 3 to 8 dealt, drawn evenly)                           | PASS: on - off +2.49 +/- 0.78 bb per 100 seats dealt; a changed pair +0.239 +/- 0.075 bb (93,628 pairs, 9,760 changed); no table size proven losing                                                       |
| B4 prize money, exact prize value in a field 10% from the money                   | **FAIL: on - off -15.22 +/- 3.60 millionths of the prizes**; a changed pair -0.027 +/- 0.006 % of the prizes (92,980 pairs, 5,154 changed); the same hands in chips +0.37 +/- 0.50 bb per 100 seats dealt |
| B4 near the money, no table size proven losing                                    | **FAIL: 3 dealt -30.90 +/- 10.17 and 4 dealt -24.01 +/- 7.50** (5 dealt -6.46 +/- 7.45, 6 dealt -12.09 +/- 8.27, 7 dealt +1.82 +/- 8.57, 8 dealt -15.97 +/- 11.89)                                        |
| B5 composes with `holdemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost` | PASS: priced in both 285; answers with both on that differ from this option's own 5 (all in to fold only); violations 0                                                                                   |

B3's older reference (reported only, `BARS-AMEND-1.md`) would also pass. B2(a), B3(d), B5, B6 and B7 are the law test in CI. Near the money the big blind's changed answers read -7.44 +/- 1.93 and the other seats' -7.78 +/- 3.03 (the grade's own units, 1,613 and 3,541 changed pairs): the roles are right (B2) and the answers they lead to win chips and lose prize money there, as the development simulation had said before the grade. B4 is a bar against harm, and it found harm: the option is not switched on before the options that price a short stack on prize money are on (the lane's note of 2026-12-22), and then only on a new grade of a successor.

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

- Off status: dead. Graded once 2026-12-26 (seatorder24, build 9ffab1998164): Evidence NOT MET on B4 prize money (-15.22 +/- 3.60 millionths near the money; 3-dealt and 4-dealt proven losing); option stays OFF, needs successor after short-stack prize options are on.
