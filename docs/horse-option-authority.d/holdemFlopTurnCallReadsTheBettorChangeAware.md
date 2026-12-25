# holdemFlopTurnCallReadsTheBettorChangeAware: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). **Evidence
NOT MET: not graded yet.** Its bars were written and hashed before any grade data (lane `plo-lead16-01BNteGa/holdemreads20/BARS.md`,
sha256 `770581799b1c9b5979c59b94d83915977ee25cf819169e72f74adadda904fe2b`); the grade window is NLH cash hands from
2026-12-14 00:00 Chicago, and the earliest window that holds the minimum sample ends 2027-01-11 00:00 Chicago
(`holdemreads20/job/grade.sh`). This file does not switch anything on.

Built 2026-12-13 by PLO / Horse strategy lane lead-20 worker holdemreads20 (branch `agent/plo-lead20/holdemreads20`), on
the owner's order that the Horses read each player in real time from his own data, not blanket rules or defaults.

## What It Does

NLH cash (table and Lightning), one board, heads-up at the wager, FLOP or TURN, the Horse facing the street's FIRST bet
(nothing in on the street, nobody raised or folded), the decision so far a fold or a call (`HorseLogic.holdemChangeAwareFacingBet`,
after every other Hold'em facing-bet option). `HorseHoldemChangeAwareRead.ts`:

- **The read.** Two layers of the same public evidence about the bettor: a recent layer and an older one. His wager
  frequency: recent = the Horse's decayed counter at the hand's table size (bets when checked to, 30-hand half-life);
  older = his lifetime HUD record of wagering the next street minus its 7-day recency part (backed out of the decision
  packet's `lc` and `eff`). His shown strength (`vs.<street>.<line>.<size>`): recent = the HUD recency layer, older = the
  rest of his lifetime. Each layer is read relative to people's rate (log-odds).
- **The change detector.** P(the two layers are the same player) = pi0 N(d; 0, V) / (pi0 N(d; 0, V) + (1 - pi0) N(d; 0, V + tau2)),
  d the gap, V the layers' summed sampling variance; pi0 0.99 and tau2 8 fitted on development hands. The read = P x the
  layers pooled by precision + (1 - P) x the recent layer: the long record's weight grows with its evidence and shrinks as
  soon as his recent play differs from it by more than noise. No fixed half-life.
- **A thin table size borrows.** Under 15 decayed opportunities at the hand's size, his windows at the other sizes are
  added, moved by the measured shift between the sizes (people, each counted once) and weighted down by its spread; only
  then the population.
- **The price.** People's measured cell for the bet (flop: `HorseHoldemChangeAwareReadTables.json`, people each once, a
  cell one person holds over 30% of refused; turn: `HorseHoldemFacingBetPeoplePriorTables.json`), its value share moved by
  his shown-strength read (slope 0.2); the Horse's equity against each region of that range (flop 36 fixed-stride
  runouts, turn every river card, at most 32 holdings per region); minus the measured later-street cost (flop 0.176 and
  turn 0.107 of pot + call, real Horse calls Nov 1 - Dec 6) scaled by his next-street wager frequency over people's.
- **Two-way, only where his read supports it.** A fold becomes a call only when the call is worth more against him than
  against the average player and stays positive with his value share moved 0.6745 standard errors toward value; a call
  becomes a fold in the mirror case. An unread bettor reads as the average player: nothing changes. Never raises; no
  random draw; nothing keyed on an account, a name or a person/Horse flag.
- Arming: the option is in the NLH flop and turn HUD consumer lists (`services/OpponentHudStore.ts`), so with its switch
  not off a heads-up flop/turn NLH cash decision carries the opponent's HUD packet.

## Prior anchor

- Baseline: an unread bettor is priced on people's measured cell (each person once) and nothing changes; the change
  requires his own evidence to make the call better or worse than against the average player.
- Population weight: people's cell is shrunk to its parents by 20 pseudo-bets; his value share's uncertainty includes the
  measured between-bettor prior strength (flop 17.7, turn 12.0 pseudo-bets).
- Own record: his HUD lifetime and recency layers and the Horse's window, joined by the change detector above.
- No unshown cards: shown hands at a showdown only; a mucked hand counts in the lower middle, a given-up bet at the bottom.

## What Was Measured While Building (development data, before Dec 14)

`server/scripts/holdem-change-aware-read-fit/` (parse.py, fit.py, fit5.py) on 13,532 NLH cash people hands Nov 1 - Dec 13:
368 classified people flop/turn heads-up first bets, 49 players. Neither the bettor's wager frequency nor his shown
strength predicted his next bet's value class beyond people's cell (2-fold-by-player per-player log loss: either read
minus cell-only +0.001 +/- 0.002; option minus today -0.00007 +/- 0.00026). A higher wager frequency did not mean less
value (slope fitted -0.4; the dilution sign is >= 0, frozen at 0): his frequency prices the later streets instead. The
detector's fitted pi0 is 0.99: pool unless the evidence is overwhelming (the Omaha record fit, record19, found the same:
no decay best). A development check on Nov 20 - Dec 13 put the option's read slightly behind the HUD's fixed blend
(+0.0012 +/- 0.0008 per-player log loss); bar B3 may fail.

## Evidence

Not graded. Bars B0-B7 (flag-off, real hands from the changed decision on with and without the most frequent person,
a simulated style-switching bettor and value-only and bluff-heavy bettors, prediction log loss, fold rate to 70-110% pot
bets, cost and boot, same answer on every seed, the audited week) in the lane's `BARS.md`. Flag-off on the PR head:
0 differences (lane LOG).

## Replay

- Replay: NOT RUN (not graded: the grade window starts 2026-12-14 00:00 Chicago and reaches its minimum sample about 2027-01-11; the lane's grade script runs the replays once then)

`holdemreads20/job/grade.sh <window end>`: the guard replay with the lifetime HUD rebuilt as of each decision
(`--hud-asof`), the simulation `server/scripts/holdem-change-aware-read-sim.ts`, the prediction port, the cost and boot
laws, flag-off and the audited week; writes `verdict.txt`.

## Tests

`server/src/engine/aHoldemFlopTurnCallReadsTheBettorChangeAware.law.test.ts`: the change detector pools, follows a real
switch, weighs evidence; a thin table size borrows; the HUD layers are recovered; equities are deterministic; an unread
bettor changes nothing; one rule for every opponent (another id, marked person or Horse, decides the same); only the
way his read points, and it acts both ways; off is off, tournaments untouched, the same answer on every seed, receipts
registered; cost at most 3x the option-off decision.

## Off Status

- Off status: booked 2027-01-11. holdemreads20/job/grade.sh; needs its minimum sample, which the window first holds on that date.
