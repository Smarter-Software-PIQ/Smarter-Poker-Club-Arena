# opponentWagerFrequencyPricesTheCall: Authority For The Live Switch

**Evidence NOT MET for PLO4; Evidence NOT MET for PLO5; Evidence NOT MET for NLH (2026-12-04, build v1; graded once against bars written before the build, `plo-lead7-01TLQer8/l14-aggread/BARS.md` sha256 869185251169a48c6979230d49fb10190900e4fb6f7122fe380360f200f2fd58; the grade is in "Grade" below).** Default OFF (read `=== true`), switchable `off / shadow / on_shadow / on`; ships dark. Built 2026-12-04 by PLO-OWNER lead-14 lane AGGREAD (session 013U37bY) on the owner's order of 2026-12-03 5:03 PM Chicago (players come in, win right away with pure aggression and leave; Horses must respond the exact same way from the first bet).

**State: OFF** (release default: no switch row; never switched).

Owner orders it rests on: no blanket rules; decisions from math, ranges, equity, EV and the opponent's own measured record with its uncertainty; no fixed hand-count gates; responses take effect as fast as the data honestly allows, never on a timer; opponent numbers from people only.

## What It Does

- RECORD: the bettor's lifetime public counts from the decision's OPPONENT-HUD packet (one main-thread store for every decision worker, applied on the accepted hand): first wagers per opportunity on an unopened turn/river after a check to him (stab) or first to act (lead), by players live, and raises per bet faced. Counted from his first opportunity; a bet the Horses folded to counts.
- BRIDGE: his rate shrunk to people's measured rate f0 (people only, Nov 4-19 2026) by people's measured prior strength (first wagers 14.6, raises 41.6 pseudo-opportunities); non-value q = 1 - (1 - q0) f0 / rate, two-sided. ASSUMPTION: his wagers beyond people's rate are non-value (value arrives at people's rate); a high-rate player who is also nut-heavy breaks it, and is graded as its own cell (the value-honest newcomer at 80-100%).
- PRICE: the frequency is the prior mean of his shown record inside the existing price (PLO `omahaFacingBetEvVerdict` through `omahaPeoplePriorShare`; NLH `holdemFacingBetPrice` on the river and the turn region equities after a checked flop), evaluated at his rate one posterior sd either side. Call when the EV at both edges is above zero, fold when both are below, else the decision stands. Never a bet or a raise.
- NLH postflop decisions: `holdemManiacSampleGate`'s floors become the shrunk PFR / 3-bet width, `holdemCallDownNeedsStyleEvidence`'s withhold the weight n / (n + K). Preflop decisions are untouched (owner preflop range hold).
- With `holdemFacingWagerIsPricedBothWays` (lane NLH2SIDE) also on: each runs on its own path; this option runs after it and decides only where its own band is decisive. The band is exported (`opponentWagerFrequencyPriorMeans`) for that price to read.

## Grade

Pending (written by the lane after its one grade).
