# plo6ReadsItsOwnEquityScale: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261225230552_horse_option_register_plo6_reads_its_own_equity_scale`. **Evidence NOT MET (not graded): what is shown below is structural, not value.** Its bars were written and hashed before any option code (lane record `plo-lead16-01BNteGa/sweep41/F/own-deciles/BARS.md`, sha256 `0f81607cf630c66846d9b6d7025dc20450fa86c1452e9c97f6b24385c4987b7a`; `BARS-AMEND-1.md`, sha256 `b3a6df413cc7374cd5c0b1d74f27a01ccb6d6ed4700eff1b719da6da43e33670`, written after the V84 read, takes the V84 part out).

Built 2026-12-25 by PLO lead-26 worker sweepF. Owner rule: PLO6 is its own game and never reads another game's numbers. Root cause and guards: `docs/horse-root-causes.d/plo6-value-bars-used-other-games-scale.md`.

## What It Does

PLO6 only, cash and tournaments, after the flop, two or more opponents still in. The value bars written heads-up (0.80, 0.62, 0.52) are moved to the equity that the same share of hands clears against more opponents (`multiwayValueBar`). Today the share is read off a table of Hold'em and PLO4 flops; with the option on it is read off `PLO6_EQUITY_SCALE`, dealt from PLO6 hands alone. Heads-up, before the flop, and in every other game nothing changes. It reads nobody's identity.

| Heads-up bar | Against 2, 3, 4: today | Against 2, 3, 4: PLO6's own |
| ------------ | ---------------------- | --------------------------- |
| 0.52         | 0.324, 0.226, 0.174    | 0.336, 0.241, 0.186         |
| 0.62         | 0.425, 0.317, 0.251    | 0.439, 0.337, 0.273         |
| 0.80         | 0.646, 0.551, 0.480    | 0.659, 0.562, 0.490         |

Receipt `plo6_own_equity_scale_read`, per hand: a multiway decision set its bars on the scale (before none). It is a read, not a change; a change is only seen by replay.

## What Is Shown (structural)

- The table is 20,000 dealt PLO6 hands and flops, 1,000 run-outs each, fixed seed; `server/scripts/plo6-equity-scale.ts` prints it again.
- On 10,000 fresh deals of another seed the share of hands over the bar misses the heads-up share by 0.33 points at most in the nine cells (limit 1.5). The shared table misses by up to 4.0 (0.52 against three: 46.7% of PLO6 hands clear a bar meant for 42.7%).
- With it on, the PLO6 trace of `aPlo6DecisionReadsNoPlo45Number` no longer reads `EQ_DECILES`.
- Cost: decisions on against off 0.99 times.

## What Is Not Shown

- Whether it earns against people. Nearly every change is a bet that becomes a check, and no PLO6 pricer of a bet against a check has passed its test: the lane's pricer refuses every PLO6 cell.
- Replay of 2,303 PLO6 hands with a person (Dec 4 to 25, 19,205 decisions, three seeds): the scale is read in 6,138 decisions and 143 answer differently on some seed, but 5 change repeatably (3 flop and 2 turn bets become checks; 4 people), because most of these bets are rolled. Bets fall 1.7%. Horse-only control (16,833 decisions): 1 repeatable change; bets fall 1.7%.
- At that rate the 30 changed decisions the common bars ask for take until about May 2027. It removes more bets than it adds, so it fails bar S5 unless the removed bets are shown to lose.

## Replay

- Replay: NOT RUN (the audit sets hold facing-bet decisions; this option moves only multiway bars of bets nobody has faced; the replay above is a count of changes, not a score)

## Tests

`aPlo6ValueBarKeepsItsShareOfPlo6Hands.law.test.ts`, `aPlo6ValueBarKeepsItsShareOfPlo6HandsIsFast.law.test.ts`, `aPlo6DecisionReadsNoPlo45Number.law.test.ts`, `aMultiwayBettingBarNeverRisesWithOpponents.law.test.ts`.

## Off Status

- Off status: needs a test. A PLO6 pricer of a bet against a check that passes its own hashed test, then 30 repeatable changes from 8 people (about May 2027 at today's 5 in three weeks).
