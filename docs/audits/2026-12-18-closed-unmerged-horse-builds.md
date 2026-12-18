# Six Horse builds closed without a merge: what each one measured (2026-12-18)

PLO lead-23, worker records23. Times are Chicago time. Docs only: no option, switch, law or decision file is changed by this note.

Six lane pull requests, opened between 2026-11-24 and 2026-12-13, were never merged and are being closed. Each carried a grade, a measured defect or a correction that exists nowhere on `main`. This note keeps those results. Text under a "copied from" line is the pull request's own file at the named commit, unedited except that its headings sit two levels deeper here; everything else is this note's.

| Pull request | What it was                                                                          | Head           | Why it is closed                                                                                         | Where the record is                                                                   |
| ------------ | ------------------------------------------------------------------------------------ | -------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| #12221       | `omahaRiverBettorRangeIsTextureMeasured` (PLO4 / PLO5 river bettor by board texture) | `466af23fb1f8` | Its own pre-registered bar failed; closed by its lane on 2026-11-27                                      | section 1                                                                             |
| #11921       | Five priced Hold'em postflop chooser options                                         | `f45afb5c5a18` | Every bar NOT MET; the chooser was worse than the play it replaced                                       | section 2                                                                             |
| #12661       | `holdemFacingWagerIsPricedBothWays`                                                  | `76a74ba9947d` | Graded once, Evidence NOT MET; later builds took the same ground                                         | section 3                                                                             |
| #11929       | `omahaMultiwayFieldDrawsAreIndependent` (a fix for coupled multiway field draws)     | `f856dcd95381` | Never graded; the defect it fixes is still on `main`, not reached today                                  | section 4 and `docs/horse-root-causes.d/omaha-multiway-field-draws-share-one-walk.md` |
| #13370       | A third count, "equal", for a Replay row (law change)                                | `c9228d281e24` | Abandoned by lead ruling: its guard (c) rested on the independent-review requirement that #13373 removed | section 5                                                                             |
| #12508       | The noise-corrected verdict gap of the PLO hand audit (SCORER2 job C)                | `ff15eee98a4e` | Dropped by lead ruling: never graded to a recorded result                                                | section 6                                                                             |

None of the options named below is registered on `main`: no switch row, no whitelist row, nothing to switch.

## 1. #12221, omahaRiverBettorRangeIsTextureMeasured

Graded and closed by its own lane (PLO-OWNER lead-8, lane payoff, 2026-11-27). The verdict: the pre-registered value-only bettor bar failed in both games, PLO4 -1.94 +/- 0.99 bb/100 and PLO5 -3.42 +/- 1.77 bb/100 (seeds 11 to 14 pooled; the bar allowed one standard error below zero), the audited-decision replay was 1 fixed against 1 newly wrong over its two sets, and the narrower flush / paired-board version failed its pre-registered build gate (58 calls, -9.6 +/- 22.7 bb per call, z -0.42, against a gate of 2 standard errors) and was not built.

Copied from `docs/horse-option-authority.d/omahaRiverBettorRangeIsTextureMeasured.md` at `466af23fb1f8`. The grade table between the GRADES markers was never filled in after the first seed: its cells still read "running" or "not run at the time of writing". The pooled numbers are in the status paragraph and under "Closed".

Status paragraph:

> Built 2026-11-27 by PLO-OWNER lead-8 (session 013U37ba), lane payoff, on Dan's order of 2026-11-26 10:57 PM Chicago (finish the unfinished work, then build and fix the leads of the outside WooWoo dossier after review). Default OFF (read `=== true`), switchable `off / shadow / on_shadow / on`, scopable per game. Evidence NOT MET. CLOSED 2026-11-27, never merged: the pre-registered value-only bettor bar failed in both games (seeds 11 to 14 pooled, PLO4 -1.94 +/- 0.99 bb/100, PLO5 -3.42 +/- 1.77, each about 1.9 SE below zero against a bar of 1 SE), the audited-decision replay is 1 fixed against 1 newly wrong, and the river pay-off it was built for (second-nut flush) is priced right today (lane L5). A narrower flush/paired-board version failed its pre-registered build gate; see "## Closed". It stays OFF. This file states what was measured.

#### What Was Measured

All in `plo-lead7-01TLQer8/l8-payoff/` (BUILD.md, harness and outputs).

Flag-off check (`scripts/ops/horse-flag-off-check.sh origin/main HEAD --set full`): 0 differences in 28,000 decisions.

Real recorded decisions (296 heads-up river decisions facing a person's bet of 0.6 pot and more or raise; public action and the deciding Horse's own cards; live switch rows; 3 seeds). 109 are recorded calls with a known result, +9,149 bb against folding in all:

| Arm                                 | Calls kept of 109 | Their bb against folding | Calls among 141 recorded folds |
| ----------------------------------- | ----------------- | ------------------------ | ------------------------------ |
| Today                               | 64                | +6,662                   | 0                              |
| omahaFacingBetPriorIsPeopleMeasured | 93                | +8,858                   | 38                             |
| This option                         | 89                | +8,238                   | 55                             |
| Both                                | 92                | +8,926                   | 55                             |

By class (calls of n, today / people prior / this option): non-nut flush on a paired board 1 / 9 / 2 of 15; nut flush on a paired board 2 / 6 / 5 of 7; straight on a flush board without the blocker 1 / 8 / 9 of 17; straight with the nut-flush card 0 / 1 / 3 of 3; second-nut flush 10 / 10 / 10 of 10; two pair without a flush board 2 / 9 / 21 of 53; non-nut full house 37 / 52 / 47 of 54. No losing call with a known result is removed against the people prior: the second-nut flush is priced at about one half to win on people's shown composition with the Horse's cards removed, and the recorded result (0 of 8 when the flush was out by the turn) is not explained by it.

Scripted probes (`plo-lead7-01TLQer8/plo-defence/src/grade2.mts`, 2 seats, 100 bb, 16,000 deals, seed 11; Horses ON minus OFF, bb/100):

<!-- GRADES -->

| Scripted seat                               | PLO4                           | PLO5                           | PLO4, people prior also on     | PLO5, people prior also on     |
| ------------------------------------------- | ------------------------------ | ------------------------------ | ------------------------------ | ------------------------------ |
| Never bluffs (value only, top 12%, 0.8 pot) | -2.34 +/- 2.08                 | running at the time of writing | not run at the time of writing | not run at the time of writing |
| Over-bluffs with blockers and draws         | not run at the time of writing | not run at the time of writing | not run at the time of writing | not run at the time of writing |
| Balanced for the size                       | not run at the time of writing | not run at the time of writing | n/a                            | n/a                            |
| Calls everything, never bets                | not run at the time of writing | not run at the time of writing | n/a                            | n/a                            |
| Folds without the top 10%                   | not run at the time of writing | not run at the time of writing | n/a                            | n/a                            |

Pre-registered verdict on the value-only bettor (seeds 11 to 14 pooled by inverse variance; bar: not below zero by more than one pooled standard error in both games): PLO4 1 of 4 seeds finished at the time of writing; PLO5 0 of 4 seeds finished at the time of writing.

League mirror (ON seats against OFF seats, duplicate deals, 12,000 hands per card, seed 20261127, bb/100 ON minus OFF):

| Card                                      | PLO4                           | PLO5                           |
| ----------------------------------------- | ------------------------------ | ------------------------------ |
| Heads-up, live options                    | not run at the time of writing | not run at the time of writing |
| Heads-up, people prior also on both sides | not run at the time of writing | not run at the time of writing |
| 6-max, live options                       | not run at the time of writing | not run at the time of writing |

<!-- /GRADES -->

First build (his record moved only the weakest class; superseded): value-only bettor PLO4 -4.69 +/- 1.94, PLO5 -5.39 +/- 3.89; seat that folds without the top 10% PLO5 -5.68 +/- 3.87; balanced PLO5 -1.84 +/- 3.59; over-bluffer PLO5 +2.43 +/- 4.21; caller PLO5 +0.03 +/- 0.08. The record now moves every class under the key category, the reading the people prior gives its non-core share; the table above is that build.

Speed (replay seam, engine decide, min of 3, telemetry on): 731 applicable river decisions: on p50 1.37 ms, p95 2.57 ms, max 3.57 ms, worst single 4.34 ms, none over 50 ms; 576 of them 150 bb deep or more: p95 2.60 ms, max 3.51 ms. Relative-cost law `anOmahaRiverTextureClassesIsFast` (on 3.65 ms against off 2.22 ms per decision under vitest, ratio 1.64, limit 4).

#### Replay

- Replay: fixed 0; newlyWrong 1; changed 2; unchanged 867; unjudged 1; set PLO-hand-audit-daily-2026-11-25T230000Z; scorer 5302af2ab3e; source placed verdict-only; arm TX vs off; replayed 869 of 869
- Replay: fixed 1; newlyWrong 0; changed 5; unchanged 2692; unjudged 4; set PLO-hand-audit-2026-11-20-to-24; scorer 5302af2ab3e; source placed verdict-only; arm TX vs off; replayed 2697 of 2697

#### Limits

- Cells are small (5 to 61 shown bets); raise cells on flush boards hold 5 bets each and are mostly the pooled raise cell.
- A shown bet is a called bet: the composition is that of bets that were called.
- The line (how many streets the bettor bet) is not an input; the second-nut flush result suggests it matters when the flush was out on the turn.

#### Closed

Closed 2026-11-27 by lead-8 lane W6 (`plo-lead7-01TLQer8/l8-payoff2/BUILD.md`, bars written before any measurement).

- The option as built fails its own pre-registered bar: against a bettor who only bets big with value, seeds 11, 12, 13 and 14 pooled by inverse variance, PLO4 -1.94 +/- 0.99 bb/100 and PLO5 -3.42 +/- 1.77 (bar: not below zero by more than one SE in both games).
- The second-nut flush pay-off is not a leak once it is priced on what was known at the time: by the bettor's own shown record and by people's turn-line cell those calls won 43% to 57% against 33% needed (lane L5, `l8-riverline/BUILD.md`). On shown showdowns Oct 22 to Nov 27, heads-up river calls of a person's bet of 0.4 pot or more or a raise with the second-nut flush: 16 calls, +701 bb against folding.
- A narrower piece (texture only on flush and paired boards, the bettor's own record first) was pre-registered to be built only if its target cells lose by 2 SE or more as a whole. They do not: 58 calls, -559 bb, -9.6 +/- 22.7 bb per call (z -0.42). Not built.
- Left open, for a fresh pre-registered test on new hands only: a flush on a paired board (non-nut and nut flush) called against a person's big river bet lost 21 calls, 4 won, -969 bb (z about -2.9, found after the fact, so not evidence). `omahaFacingBetPriorIsPeopleMeasured` (ON since 2026-11-27 08:39Z) calls there more often in replay (non-nut 1 to 9 of 15, nut 2 to 6 of 7). No PLO cash hand with a person reached a showdown between that switch and this closure, so no live call has been seen yet.

## 2. #11921, the five priced Hold'em chooser options

`holdemTurnRiverRaiseNeedsValue`, `holdemLateStreetIsPriced`, `holdemFlopIsPriced`, `holdemLateStreetBluffRaiseIsPriced` and `holdemLateStreetIsPricedInTournaments` (the fifth had no authority file: it only let the chooser act in tournaments). Built 2026-11-24 by the plo-lead6 Hold'em late-street build. The verdict, in the pull request's own words: "the measured results say the chooser is worse than today's play". Real-card replay 27 fixed against 128 newly wrong (people only 0 against 24); the exploit probes trail the play of the day against two of five scripted players; the league mirror loses at every table (6-max -61.4 +/- 6.4, heads-up -88.7 +/- 6.7, full ring -51.3 +/- 7.7, 6-max big-blind ante -52.0 +/- 5.6 bb/100 per seat). None of it was measured against people at live tables.

The Hold'em hand audit's report still names these options as what addresses three leak classes (`scripts/ops/horse-hand-audit-holdem-report.mjs`, function `fixFor`: "holdemLateStreetIsPriced + holdemFlopIsPriced, local branch, default OFF", "raise-needs-value (holdemTurnRiverRaiseNeedsValue, default OFF)", "the priced chooser is cash-only; holdemLateStreetIsPricedInTournaments not built"). Those strings are report output, so they are left as they are here; a reader of that column should know the options were never merged.

Copied from the four authority files at `f45afb5c5a18`.

### holdemLateStreetIsPriced

Status paragraph:

> Built 2026-11-24 by the plo-lead6 Hold'em late-street build (BUILD-II rounds 1-5). Evidence NOT MET: stays OFF. The option is registered, default off (read `=== true`), and carries the evidence listed below; every bar is NOT MET (replay 27 fixed / 128 newly wrong; exploit probes trail today against two of five scripted players; the league mirror loses to today's play at every table). This file does not authorize switching the option on.

#### What Was Measured

Evidence below is from BUILD-II rounds 4-5 (holdem-late-street/BUILD-II.md has every table and script). None of it
was measured against people at live tables.

- Self-play re-test (19,200 league cash + Lightning states per arm, played and replayed with the options; table in
  BUILD-II "Round 5 results"): every heads-up fold-to-first-wager row is within 5 points of break-even or below it
  except turn barrel <=1/3 (33.3% vs 24.0%, n 189) and river lead <=1/3 (36.4% vs 21.0%, n 33); production (OFF)
  over-folds 21 of 26 rows by more than 5 points (river barrel 2/3-pot 86.7% vs 46.7%). Bet then raised: flop 38.9 /
  turn 58.3 / river 45.2% folds against the raiser's break-even 60.6 / 62.3 / 61.7%.
- River bluff share by the chooser's own value test: <=1/3 14.8% (balanced 19.9), 1/3-2/3 34.9% (25.0), 2/3-pot 45.2%
  (31.5), overbet 43.6% (37.5).
- Exploit probes (heads-up 100 bb, 8,000 paired deals each, Horse bb/100 OFF -> ON, ON - OFF): any-two half-pot
  bettor +338.5 -> +431.6 (+93.2 +- 18.5); river bettor after a turn check +34.2 -> +55.4 (+21.2 +- 11.4); flop
  check-raiser +81.2 -> +50.6 (-30.6 +- 12.2); never-bluffer +27.9 -> +18.8 (-9.2 +- 8.8); any-pair caller +48.4 ->
  +3.3 (-45.1 +- 9.7). ON loses to none; it trails today's play against the check-raiser and the any-pair caller.
- League mirror ON vs OFF (same seeds): ON loses to today's play at every table: ON - OFF per seat, bb/100, every seat a Horse (hybrid cash
  profile), each deal played twice with the seats' configs swapped, one memory sandbox per pass (src/mirror.mjs; the
  repo's runMatchup never returned in this environment), two seeds pooled by inverse variance: 6-max -61.4 +- 6.4
  (12,500 deals), heads-up -88.7 +- 6.7 (38,000), full ring -51.3 +- 7.7 (6,500), 6-max big-blind ante (Lightning
  structure; the league has no Lightning domain) -52.0 +- 5.6 (12,500).
- Real-card replay (REPLAY-6 inputs, auditor D NLH cash, committed scorer; arm i + ii + flop vs the live rows): fixed 27,
  newly wrong 128 (people only 0 / 24). By exact equity against the opponents' actual hands, 53 of the 128 are wrong
  changes (27 value checked or called while ahead, 25 calls below the price, 1 fold above it) and 22 are right; 43
  have a person live (unjudged), 9 are bluffs. Bar fixed >= 2 x newly wrong: NOT MET.
- Cost: priming the Horse's own preflop range asks HorseLogic.decide 676 times per preflop frame on a line's first
  hand in a process (cached after); measured on 150 heads-up postflop NLH cash states (niced, machine under load): options off p50 0.9 / p95 1.9 ms;
  on with the line cached p50 6.9 / p95 11.9 ms (max 15.5); on, first hand on a preflop line in the process, p50 74 /
  p95 230 ms (max 288).

#### Replay

- Replay: fixed 27; newlyWrong 128; changed 427; unchanged 2307; unjudged 266; set HVH48 auditor D NLH cash (REPLAY-6); scorer 5302af2ab3e; source placed verdict-only; arm on vs off; replayed 2734 of 3891
- Replay: fixed 0; newlyWrong 24; changed 53; unchanged 198; unjudged 29; set HVH48 auditor D NLH cash (REPLAY-6) (people only); scorer 5302af2ab3e; source placed verdict-only; arm on vs off; replayed 251 of 251

Rows printed by the committed scorer (scorer field: the scorer's own commit), copied unedited. Replayed on build 828520dbee07 with arm on = holdemTurnRiverRaiseNeedsValue + holdemLateStreetIsPriced + holdemFlopIsPriced (on3 adds holdemLateStreetBluffRaiseIsPriced) over the live switch rows; the options act together, so the same rows stand for each of them. Newly-wrong nodes judged one by one: holdem-late-street/realcard/NEWLY-WRONG.md.

### holdemFlopIsPriced

Status paragraph:

> Built 2026-11-24 by the plo-lead6 Hold'em late-street build (BUILD-II rounds 4-5). Evidence NOT MET: stays OFF. The option is registered, default off (read `=== true`), and carries the evidence listed below; every bar is NOT MET (replay 27 fixed / 128 newly wrong; exploit probes trail today against two of five scripted players; the league mirror loses to today's play at every table). This file does not authorize switching the option on.

#### What Was Measured

Evidence below is from BUILD-II rounds 4-5 (holdem-late-street/BUILD-II.md has every table and script). None of it
was measured against people at live tables.

- Self-play re-test (19,200 league cash + Lightning states per arm, played and replayed with the options; table in
  BUILD-II "Round 5 results"): every heads-up fold-to-first-wager row is within 5 points of break-even or below it
  except turn barrel <=1/3 (33.3% vs 24.0%, n 189) and river lead <=1/3 (36.4% vs 21.0%, n 33); production (OFF)
  over-folds 21 of 26 rows by more than 5 points (river barrel 2/3-pot 86.7% vs 46.7%). Bet then raised: flop 38.9 /
  turn 58.3 / river 45.2% folds against the raiser's break-even 60.6 / 62.3 / 61.7%.
- River bluff share by the chooser's own value test: <=1/3 14.8% (balanced 19.9), 1/3-2/3 34.9% (25.0), 2/3-pot 45.2%
  (31.5), overbet 43.6% (37.5).
- Exploit probes (heads-up 100 bb, 8,000 paired deals each, Horse bb/100 OFF -> ON, ON - OFF): any-two half-pot
  bettor +338.5 -> +431.6 (+93.2 +- 18.5); river bettor after a turn check +34.2 -> +55.4 (+21.2 +- 11.4); flop
  check-raiser +81.2 -> +50.6 (-30.6 +- 12.2); never-bluffer +27.9 -> +18.8 (-9.2 +- 8.8); any-pair caller +48.4 ->
  +3.3 (-45.1 +- 9.7). ON loses to none; it trails today's play against the check-raiser and the any-pair caller.
- League mirror ON vs OFF (same seeds): ON loses to today's play at every table: ON - OFF per seat, bb/100, every seat a Horse (hybrid cash
  profile), each deal played twice with the seats' configs swapped, one memory sandbox per pass (src/mirror.mjs; the
  repo's runMatchup never returned in this environment), two seeds pooled by inverse variance: 6-max -61.4 +- 6.4
  (12,500 deals), heads-up -88.7 +- 6.7 (38,000), full ring -51.3 +- 7.7 (6,500), 6-max big-blind ante (Lightning
  structure; the league has no Lightning domain) -52.0 +- 5.6 (12,500).
- Real-card replay (REPLAY-6 inputs, auditor D NLH cash, committed scorer; arm i + ii + flop vs the live rows): fixed 27,
  newly wrong 128 (people only 0 / 24). By exact equity against the opponents' actual hands, 53 of the 128 are wrong
  changes (27 value checked or called while ahead, 25 calls below the price, 1 fold above it) and 22 are right; 43
  have a person live (unjudged), 9 are bluffs. Bar fixed >= 2 x newly wrong: NOT MET.
- Cost: priming the Horse's own preflop range asks HorseLogic.decide 676 times per preflop frame on a line's first
  hand in a process (cached after); measured on 150 heads-up postflop NLH cash states (niced, machine under load): options off p50 0.9 / p95 1.9 ms;
  on with the line cached p50 6.9 / p95 11.9 ms (max 15.5); on, first hand on a preflop line in the process, p50 74 /
  p95 230 ms (max 288).

#### Replay

- Replay: fixed 27; newlyWrong 128; changed 427; unchanged 2307; unjudged 266; set HVH48 auditor D NLH cash (REPLAY-6); scorer 5302af2ab3e; source placed verdict-only; arm on vs off; replayed 2734 of 3891
- Replay: fixed 0; newlyWrong 24; changed 53; unchanged 198; unjudged 29; set HVH48 auditor D NLH cash (REPLAY-6) (people only); scorer 5302af2ab3e; source placed verdict-only; arm on vs off; replayed 251 of 251

Rows printed by the committed scorer (scorer field: the scorer's own commit), copied unedited. Replayed on build 828520dbee07 with arm on = holdemTurnRiverRaiseNeedsValue + holdemLateStreetIsPriced + holdemFlopIsPriced (on3 adds holdemLateStreetBluffRaiseIsPriced) over the live switch rows; the options act together, so the same rows stand for each of them. Newly-wrong nodes judged one by one: holdem-late-street/realcard/NEWLY-WRONG.md.

### holdemLateStreetBluffRaiseIsPriced

Status paragraph:

> Built 2026-11-24 by the plo-lead6 Hold'em late-street build (BUILD-II rounds 1-5). Evidence NOT MET: stays OFF. The option is registered, default off (read `=== true`), acts only with holdemLateStreetIsPriced on, and has the evidence listed below; every bar is NOT MET (replay 27 fixed / 128 newly wrong; exploit probes trail today against two of five scripted players; the league mirror loses to today's play at every table). This file does not authorize switching the option on.

#### What Was Measured

Evidence below is from BUILD-II rounds 4-5 (holdem-late-street/BUILD-II.md has every table and script). None of it
was measured against people at live tables.

- Self-play re-test (19,200 league cash + Lightning states per arm, played and replayed with the options; table in
  BUILD-II "Round 5 results"): every heads-up fold-to-first-wager row is within 5 points of break-even or below it
  except turn barrel <=1/3 (33.3% vs 24.0%, n 189) and river lead <=1/3 (36.4% vs 21.0%, n 33); production (OFF)
  over-folds 21 of 26 rows by more than 5 points (river barrel 2/3-pot 86.7% vs 46.7%). Bet then raised: flop 38.9 /
  turn 58.3 / river 45.2% folds against the raiser's break-even 60.6 / 62.3 / 61.7%.
- River bluff share by the chooser's own value test: <=1/3 14.8% (balanced 19.9), 1/3-2/3 34.9% (25.0), 2/3-pot 45.2%
  (31.5), overbet 43.6% (37.5).
- Exploit probes (heads-up 100 bb, 8,000 paired deals each, Horse bb/100 OFF -> ON, ON - OFF): any-two half-pot
  bettor +338.5 -> +431.6 (+93.2 +- 18.5); river bettor after a turn check +34.2 -> +55.4 (+21.2 +- 11.4); flop
  check-raiser +81.2 -> +50.6 (-30.6 +- 12.2); never-bluffer +27.9 -> +18.8 (-9.2 +- 8.8); any-pair caller +48.4 ->
  +3.3 (-45.1 +- 9.7). ON loses to none; it trails today's play against the check-raiser and the any-pair caller.
- League mirror ON vs OFF (same seeds): ON loses to today's play at every table: ON - OFF per seat, bb/100, every seat a Horse (hybrid cash
  profile), each deal played twice with the seats' configs swapped, one memory sandbox per pass (src/mirror.mjs; the
  repo's runMatchup never returned in this environment), two seeds pooled by inverse variance: 6-max -61.4 +- 6.4
  (12,500 deals), heads-up -88.7 +- 6.7 (38,000), full ring -51.3 +- 7.7 (6,500), 6-max big-blind ante (Lightning
  structure; the league has no Lightning domain) -52.0 +- 5.6 (12,500).
- Real-card replay (REPLAY-6 inputs, auditor D NLH cash, committed scorer; arm i + ii + flop vs the live rows): fixed 27,
  newly wrong 128 (people only 0 / 24). By exact equity against the opponents' actual hands, 53 of the 128 are wrong
  changes (27 value checked or called while ahead, 25 calls below the price, 1 fold above it) and 22 are right; 43
  have a person live (unjudged), 9 are bluffs. Bar fixed >= 2 x newly wrong: NOT MET.
- Cost: priming the Horse's own preflop range asks HorseLogic.decide 676 times per preflop frame on a line's first
  hand in a process (cached after); measured on 150 heads-up postflop NLH cash states (niced, machine under load): options off p50 0.9 / p95 1.9 ms;
  on with the line cached p50 6.9 / p95 11.9 ms (max 15.5); on, first hand on a preflop line in the process, p50 74 /
  p95 230 ms (max 288).
- Its own effect is small: in the real-card replay the arm with it changes 3 more decisions than the arm without it (430 vs 427; newly wrong 130 vs 128, fixed 27 vs 27); in self-play (round 4) its rows are within a point of the arm without it.

#### Replay

- Replay: fixed 27; newlyWrong 130; changed 430; unchanged 2304; unjudged 267; set HVH48 auditor D NLH cash (REPLAY-6); scorer 5302af2ab3e; source placed verdict-only; arm on3 vs off; replayed 2734 of 3891
- Replay: fixed 0; newlyWrong 24; changed 53; unchanged 198; unjudged 29; set HVH48 auditor D NLH cash (REPLAY-6) (people only); scorer 5302af2ab3e; source placed verdict-only; arm on3 vs off; replayed 251 of 251

Rows printed by the committed scorer (scorer field: the scorer's own commit), copied unedited. Replayed on build 828520dbee07 with arm on = holdemTurnRiverRaiseNeedsValue + holdemLateStreetIsPriced + holdemFlopIsPriced (on3 adds holdemLateStreetBluffRaiseIsPriced) over the live switch rows; the options act together, so the same rows stand for each of them. Newly-wrong nodes judged one by one: holdem-late-street/realcard/NEWLY-WRONG.md.

### holdemTurnRiverRaiseNeedsValue

Status paragraph:

> Built 2026-11-24 by the plo-lead6 Hold'em late-street audit from the owner's 2026-11-15 12:52 / 12:53 ruling and the live evidence of build b99bd306892c. Evidence NOT MET: stays OFF. The option is registered, default off (read `=== true`), and has replay counts only: no graded replay, no league result and no shadow measurement yet. This file does not authorize switching the option on.

#### What Was Measured

Counts only. They show what the option changes, not whether the change wins chips.

- Live (b99bd306892c, about 24 hours, shown hands only): Horse turn raises facing a bet with one pair or less, 15 bb or deeper: 277 shown, net -3,869 bb; with no pair: 50 shown, -1,188 bb. River raises below top two pair: 19 shown, -912 bb.
- 28,800 generated NLH states (scale-16 capture, production rows of 2026-11-24 05:20Z), two seeds: 167 of 57,600 decisions change (raise to call 125, of them all-in to call 93; raise to fold 42; turn 163, river 4); 207 raises judged value and kept. Tournaments 101, cash 44, Lightning 22.
- Three real hands (`HorseHoldemTurnRiverRaiseNeedsValue.law.test.ts`): 3ba439af turn raise with 4d5d becomes the fold; 4a4ff3bb turn raise with KhTh becomes the call of 30; 6a1150c2 river check-raise with 3c4c becomes the call of 29.
- Tension recorded for the owner: with the option on, a Horse river raise is a value hand by construction, so an opponent can fold everything but the nuts to it (holdem-late-street/INVENTORY.md section 4).

#### Replay

- Replay: NOT RUN (built 2026-11-24; the audited-set scorer was not run; count-only replays are recorded above)

## 3. #12661, holdemFacingWagerIsPricedBothWays

Built 2026-12-03 by PLO-OWNER lead-14 lane NLH2SIDE; graded once against bars written before the build: Evidence NOT MET for NLH (failed bars B4a, B5a, B5b, B6c, B8b; B6a and B11 not evaluable). Bars: lane record `plo-lead7-01TLQer8/l14-nlh2side/BARS.md`, sha256 `e18d5176...` as first written (only that prefix was ever recorded) and `009e04489311a7a28f1aab78fa049a38ac49862360fc497d46f269954d4fc20a` with its B2 addendum, which is the file as it stands in the lane folder today.

Superseded, by inference. Two later builds price the same decision, a Hold'em Horse facing a turn or river bet, and both are on `main` default OFF: `holdemFacingBetIsTwoSidedAndRecencyPriced` (#12852, merged 2026-12-06) and `holdemFacingBetIsPlannedOnOwnEvidence` (#12994, merged 2026-12-08, graded once, Evidence NOT MET). The second states the first one's defect (`docs/horse-root-causes.d/holdem-facing-bet-turn-call-priced-as-a-showdown-on-population.md`: the turn call priced as a showdown, and decisions changed from the population cell against bettors with no record). That this build is superseded is read from those stated defects and from the shared ground; it was NOT replayed against either successor, and nothing here says the successors fix what failed below.

Two mentions of this option on `main` described it as a running sibling of `opponentWagerFrequencyPricesTheCall`; they are corrected with this note (the option's authority file, and a comment in `server/src/engine/HorseOpponentWagerFrequency.ts`).

Copied from `docs/horse-option-authority.d/holdemFacingWagerIsPricedBothWays.md` at `76a74ba9947d`.

Status paragraph:

> **Evidence NOT MET for NLH (2026-12-03, build v1, graded once against bars written before the build; failed bars: fold band B4a, audited player B6c, harness B5a/B5b, held-out B8b; B6a not evaluable; no NLH audited set).** The option is two-sided and, where it acts, acts the right way: on 472 replayed people nodes it changed 19 (11 fold to call, 8 call to fold), none into a raise. The calls it removed had lost -6.77 +/- 7.96 bb (n 6), and on shown cards it fixed 4 and made 0 newly wrong. But with the per-bettor error as its band it acts on about 4% of nodes. The four OPEN over-fold cells stay OPEN; against the audited value-honest player it adds turn calls (41 to 46); and on the 3-seat harness a river value-only bettor and a river value-plus-air bettor gain against it (Horses -8.97 +/- 5.40 and -10.32 +/- 5.05 bb/100, call share up). Default OFF (read `=== true`), switchable `off / shadow / on_shadow / on`; ships dark, not to be switched on. Built 2026-12-03 by PLO-OWNER lead-14 lane NLH2SIDE (session 013U37bY) from the NLH-CASH audit (items 1 + 2 + 3) on the owner's order of 2026-12-03 2:01 PM Chicago ("find any and all areas of improvement (especially for beating players like Burls: tight aggressive ... who hardly bluff)").

#### Evidence (every bar, as measured, build v1, graded once)

Bars: lane record `plo-lead7-01TLQer8/l14-nlh2side/BARS.md` (sha256 e18d5176..., B2 addendum 009e0448...), written before the build. Arms: LIVE = live switch rows; ON = LIVE + this option with the bettor's record read 72 h + long layer 30 d (production age weight). Memory-ON replay, the deciding Horse's own cards only, seeds 1/7/42.

| bar                                                                   | result                                                                                                                                                                                                                                   | verdict                |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| B1 flag-off                                                           | see below                                                                                                                                                                                                                                | see below              |
| B2a cost (limit 3, 15 paired rounds)                                  | 2.18 (0.39 ms on / 0.18 ms off per decision)                                                                                                                                                                                             | PASS                   |
| B3 both directions, no raise                                          | people 19 changed (fold to call 11, call to fold 8), audited player 9 (5 / 4); 0 into a raise; receipts on every changed seed                                                                                                            | PASS                   |
| B4a the four OPEN cells close                                         | turn x-prev SR 0.4-0.7 fold .632 to .605, +3.29 +/- 1.24; turn x-prev SR 0.7-1.1 .778 to .778, +6.18 +/- 1.42; river b-prev SR 0.7-1.1 .652 to .652, +18.2 +/- 9.0; river x-prev SR 0.7-1.1 .750 to .750, +7.75 +/- 2.71: all still OPEN | FAIL                   |
| B4b no overshoot / B4c no new OPEN cell / B4d no over-calling created | none                                                                                                                                                                                                                                     | PASS                   |
| B5a value-only bettor (3 and 6 seats, 411+412)                        | river 3 seats: Horses -8.97 +/- 5.40 bb/100 (-1.66 SE), call share .393 to .486; river 6-max -3.73 +/- 4.30, call share .364 to .442; turn 3 seats +3.50 +/- 3.86, turn 6-max +5.58 +/- 3.63 (call share down)                           | FAIL                   |
| B5b pure-bluff-heavy bettor                                           | river value+air 3 seats: bot +0.106 +/- 0.052 bb per deal (Horses -10.32 +/- 5.05); 6-max +0.042 +/- 0.032; turn/river barrel bot 3 seats -0.034 +/- 0.054, 6-max -0.021 +/- 0.056; fold share down in all four                          | FAIL (river value+air) |
| B5c mirrors                                                           | HU +3.88 +/- 2.91; 6-max +2.79 +/- 1.77                                                                                                                                                                                                  | PASS                   |
| B6a audited player, removed calls                                     | n 4 with a recorded call, -5.72 +/- 10.77                                                                                                                                                                                                | NOT EVALUABLE (n < 10) |
| B6b audited player, added calls                                       | n 3 with a recorded call, +9.58 +/- 17.22                                                                                                                                                                                                | reported               |
| B6c fewer calls of his river and turn bets                            | river 24 to 23; turn 41 to 46                                                                                                                                                                                                            | FAIL                   |
| B7 people replay                                                      | removed calls -6.77 +/- 7.96 (n 6) <= 0; added n 1 (-25.5); hindsight fixed 4, newly wrong 0 (15 unjudged)                                                                                                                               | PASS                   |
| B8 held-out (the two most frequent people out)                        | removed calls -3.65 +/- 11.85 (n 4) <= 0 PASS; fold share down in 1 of 4 OPEN cells                                                                                                                                                      | FAIL                   |
| B9 receipts                                                           | per-hand receipt on every changed seed; laws pass                                                                                                                                                                                        | PASS                   |
| B10 guard law                                                         | `aPeopleRecordReaderFacingAWagerIsTwoSided.law.test.ts`, mutation-checked (3 mutations, 1 to 11 tests fail each)                                                                                                                         | PASS                   |
| B11                                                                   | no NLH audited set: NOT MET on that leg                                                                                                                                                                                                  | not evaluable          |

Why it does not close the over-fold cells: against a bettor with no record in the cell the band is the full between-bettor spread of people's cell, so the decision stands; most people's bets in the OPEN cells come from bettors with few shown wagers of that line and size. Why the river value-only card fails: before the bettor's record of value fills, people's river cell (about 40% not top fifth) prices middle hands as calls.

Not graded on real people with the option ON (no watch-only read yet).

#### What On Needs (watch-only people bars; no NLH audited set exists)

(w1) at least 30 changed decisions against people in shadow; (w2) shadow call -> fold where the live call was played: realised mean below 0 and newly wrong <= fixed on shown cards; (w3) shadow fold -> call where the bettor was later shown: hindsight right >= wrong; (w4) after ON, no CLOSED NLH cell opens and no cell crosses into over-calling on the receipts board.

#### Replay

- Replay: NOT RUN (no NLH audited decision set exists; the lane's memory-ON real-node replays of the audited player's and of people's recorded nodes are recorded under Evidence)

## 4. #11929, the coupled multiway field draws

The pull request fixed a sampling defect behind a default-OFF option, `omahaMultiwayFieldDrawsAreIndependent`; it was never graded (Replay NOT RUN, Evidence NOT MET) and is not merged. The defect is still on `main`. Its record, the five files that hold the shared walk, the law that shows it and the rule that follows are in `docs/horse-root-causes.d/omaha-multiway-field-draws-share-one-walk.md`, added with this note.

## 5. #13370, the three-count Replay row, and the withdrawal it carried

The law change is abandoned (lead ruling): its guard (c) made an independent review mandatory through the `independent-review: required` register, and #13373 removed that requirement from the repository, so the guard named a mechanism that no longer exists. No three-count row was ever written; the replay law on `main` is unchanged and reads two counts.

The pull request also carried a withdrawal that `main` never received. The reading "11 of 11 RobustlyPriced nodes clear" of #13210 (`docs/audits/2026-12-11-opener-response-cell-rejudging/`) was withdrawn by the lead on 2026-12-13: an independent rebuild found 8 cleared, 3 depending and 0 not cleared on today's opponents, and 2 cleared, 3 depending and 6 not cleared on the opponents who played the HVH48-E hands. Both pages of #13210 get a dated status line with this note; their text is unchanged.

Copied from `docs/audits/2026-12-13-three-count-replay-row.md` at `c9228d281e24` (the sections about the withdrawal; the sections that argue for the equal class and list the rows it would touch belong to the abandoned law change and are not carried).

### What was withdrawn

On 2026-12-11 the re-judging in `docs/audits/2026-12-11-opener-response-cell-rejudging/` (#13210) reported that the 11 newly-wrong HVH48-E decisions of `holdemTournamentBlindDefenceIsRobustlyPriced` clear "11 of 11" in the restricted view once the opener's answer to an all-in is read by price and position. The lead withdrew that claim on 2026-12-13. Its measurement is reproduced and is correct for the window it used; the claim drawn from it is wider than the measurement.

### What the independent check found

Lane record `plo-lead16-01BNteGa/bdverify20` (finished 5:09 PM on 2026-12-13; plan sha256 `087d5088b35a6b539eb89e1eacddbc4e588312fed1ae6c320cc71aca24a64342`, hashed before any verdict; one judging run; 236,289 parsed tournament hands, 18,689 all-in answers).

| population the opener's answer is measured on                         | view       | cleared | depends | not cleared |
| --------------------------------------------------------------------- | ---------- | ------- | ------- | ----------- |
| today's opponents (all of 2026-11-07 to 12-11, 99% of it after 11-29) | restricted | 8       | 3       | 0           |
| today's opponents                                                     | full       | 3       | 5       | 3           |
| the opponents who played the HVH48-E hands (before 2026-11-22)        | restricted | 2       | 3       | 6           |
| the opponents who played the HVH48-E hands                            | full       | 0       | 5       | 6           |

- The 2026-12-11 table was measured entirely after `holdemTournamentAllInCallIsPriced` went live (2026-11-22, 7:25 PM). Before it, Horse openers folded to an all-in priced under 0.36 on 58% to 67% of occasions (48 players); from 11-29 on, 2.7% to 4.7%. The HVH48-E hands were played on 11-17 to 11-19.
- The three "depends" decisions on today's opponents: two where a person opened and the cell holds one player, one where the all-in is priced +0.71 against a call at +0.62 and fails two standard errors down.
- The cells before 11-22 are thin (12 to 51 players); "not cleared" there is a statement about the central value of a small sample.
- The check was not lenient: a placebo all-in on 175 decisions the audit accepts as folds cleared 48%, under its 60% bar.
- Per-decision retirement of the 11 verdicts (the 2026-12-11 supersession proposal) is not pursued: its condition that the option's action shows a realised gain is unmet on 8 of the 11.

### What is supported

By the lead's ruling of 2026-12-13 on that record: on none of the 11 decisions is the option's action priced worse than the recorded action (better 4, equal 5, not priced 2, worse 0), and the six fold-to-call decisions are within -0.06 to +0.20 big blinds of folding under the HVH48-E audit's own model. They sit in "newly wrong" because the scorer had no class for a change between two actions the audit accepts. The earlier re-adjudication with the HVH-TRN2 method (lane record `evidence2`, 2026-12-11) read the same 11 as 7 equal, 4 better, 0 worse.

### The era caveat

An audit set judged against a population that has since changed is a weaker forward gate. HVH48-E was played before 2026-11-22; the opponents an option meets now answer an all-in differently. The independent check shows the same 11 decisions read 2 cleared on the earlier population and 8 on today's. The three-count row does not address this: it reclassifies moves the audit itself accepts, on the audit's own prices, and says nothing about whether those prices still describe today's opponents. A row that passes on an older set is weaker evidence about the future than the same row on a current one, and the replay law does not yet date a set against the switches that came after it.

## 6. #12508, the noise-corrected verdict gap (SCORER2 job C)

Tooling for the PLO hand audit: each priced gap reduced by its own standard error before the tolerance test, in new `*_nc` columns, with the shipped columns unchanged, and a first line on every report saying a class total is not chips lost (commits `b2ce6ccb932` and `ff15eee98a4e`, 2026-12-01; eight files under `scripts/ops/` and one test). Its bars were hashed before building and it was to be graded once on hands dealt from 2026-12-01 20:00Z. No result of that grade was ever recorded, in the repository or in the pull request. Lead ruling, 2026-12-18: dropped.

What that leaves on `main`: the section `docs/horse-root-causes.d/a-verdict-class-total-is-not-chips-lost.md` said "Fix in progress (SCORER2 job C)". It is corrected with this note. The rule of that section stands without the tool: a verdict class total is never quoted as chips lost; only a matched realised number is.
