# A Horse passes on an optional buy once the guarantee is covered (2027-01-01)

Owner, December 22: a guarantee counts every paid entry, rebuys and add-ons included; the fleet is
there to cover a guarantee, not to inflate it. Guaranteed Midway events still finished far above their
guarantees. This is why, measured, and the fix.

## Which column means what

`tournaments.prize_pool` is the regular pool only. On a bounty event the knockout money is in
`tournaments.bounty_pool`, so `prize_pool` reads low there (the 40 Chip Bounty Freezeout shows 1,092 on
1,500 and is in fact 1,512). The guarantee is compared with `fn_ca_guarantee_funding(id)->>'net_coverage'`:
everything paid in from `chip_ledger`, less refunds and rake. Every figure below is that number.

## Measured

Completed guaranteed Midway MTTs, 2026-12-18 to 2026-12-31 (Chicago), averages per event, chips paid in by
source (`chip_ledger`, `to_type = 'prize_liability'`; Horse or real from `profiles.is_horse` of the paying
wallet; seats are satellite transfers and tickets). All of these started before settings version 28
(`tournamentSupply.guaranteeCountsRebuyEntries = 1`, 8:13 PM on December 31).

| Event (guarantee)                  | Events | Net pool | x guarantee | Horse entries | Horse rebuys | Horse add-ons | Seats  | Real players |
| ---------------------------------- | ------ | -------- | ----------- | ------------- | ------------ | ------------- | ------ | ------------ |
| 100 Chip Mystery Bounty (40,000)   | 10     | 60,478   | 1.51        | 9,210 (92)    | 23,050 (231) | 16,160 (162)  | 16,920 | 60           |
| 100 Chip Mystery Bounty (20,000)   | 3      | 60,660   | 3.03        | 13,433 (134)  | 20,700 (207) | 18,300 (183)  | 12,900 | 33           |
| 20 Chip Bounty (1,000)             | 1      | 3,462    | 3.46        | 920 (46)      | 2,460 (123)  | 420 (21)      | 0      | 0            |
| Monday Knockout (1,000)            | 1      | 3,123    | 3.12        | 1,320 (44)    | 1,170 (39)   | 690 (23)      | 0      | 210          |
| Happy Hour Bounty (500)            | 7      | 1,028    | 2.06        | 424 (42)      | 450 (45)     | 209 (21)      | 0      | 36           |
| Sunrise Bounty (500)               | 6      | 809      | 1.62        | 283 (52)      | 401 (67)     | 160 (27)      | 0      | 29           |
| 40 Chip Bounty Freezeout (1,500)   | 14     | 1,607    | 1.07        | 1,774 (44)    | none sold    | none sold     | 0      | 11           |
| Nightly 35K (35,000)               | 13     | 63,942   | 1.83        | 22,483 (642)  | 24,271 (693) | 16,644 (476)  | 5,576  | 218          |
| Sunday 200 Deep Stack (25,000)     | 2      | 145,870  | 5.83        | 1,800 (9)     | 29,900 (150) | 54,700 (274)  | 69,600 | 0            |
| Sunday 10K Rebuy + Add-On (10,000) | 1      | 22,380   | 2.24        | 8,025 (321)   | 10,875 (435) | 5,300 (212)   | 0      | 75           |
| Afternoon Deep Stack (1,000)       | 10     | 2,982    | 2.98        | 1,149 (77)    | 1,470 (98)   | 588 (39)      | 0      | 41           |
| Dinner Break PLO (1,000)           | 5      | 4,141    | 4.14        | 1,244 (62)    | 2,736 (137)  | 552 (28)      | 0      | 8            |
| Wednesday PLO Stack (1,000)        | 2      | 4,021    | 4.02        | 1,240 (62)    | 2,620 (131)  | 520 (26)      | 0      | 30           |
| Afternoon Free Buy (500)           | 14     | 1,213    | 2.43        | free          | 924 (924)    | 285 (285)     | 0      | 4            |
| Morning Free Buy (250)             | 14     | 1,219    | 4.88        | free          | 959 (959)    | 256 (256)     | 0      | 4            |

Counts are in brackets. The 250 and 500 guaranteed weekday events (Lunch Rush, Last Chance, the 250
bounties) have the same shape at 2 to 4 times their guarantee.

Events that ran with version 28 live (read while still running, 11 PM December 31):

| Event                            | Net so far | x    | Horse entries | Horse rebuys | Horse add-ons | Seats |
| -------------------------------- | ---------- | ---- | ------------- | ------------ | ------------- | ----- |
| Nightly 35K (on for 45 minutes)  | 42,413     | 1.21 | 360           | 430          | 346           | 169   |
| 100 Chip Mystery Bounty (40,000) | 44,970     | 1.12 | 25            | 158          | 114           | 190   |
| 10 Chip Mystery Bounty (1,000)   | 2,378      | 2.38 | 63            | 161          | 28            | 0     |

**Who carries the overshoot.** Real players paid under 1% of every pool. In every kind of event the
overshoot is the fleet's own rebuys and add-ons; in the two Sunday majors and the 40K it is also
satellite seats, which belong to their winners and are not touched.

- Large events (Nightly 35K, 40K Mystery Bounty): the arrivals rule now lands them at 1.1 to 1.2. What is
  left is the add-on: the Nightly stood near 30,300 when it opened and 346 add-ons added 12,110.
- Small events (250 to 1,000 guaranteed): the opening field of 32 to 48 Horses nearly covers the guarantee
  and the rebuys do the rest two or three times over. Version 28 does not reach this: the 20 Chip Bounty
  was already under the December 22 rule, and the 10 Chip Mystery Bounty started after version 28.
- Free Buys: 400 to 600 Horses at one chip a rebuy (90% of busts) and one chip an add-on (90%).

## Root cause

The December 22 ruling was written into the code that SENDS Horses (`HorseOverlayGuard.ts`,
`bountyFieldCountsEveryPaidEntry.ts`). The three places a Horse already in the event buys again never
read the pool:

1. `horseTournamentRebuyChoice.ts` `horseTournamentRebuyShareFor`: a flat 70% a bust (90% in Free Buys),
   and `TournamentManagerEliminations.ts` lifts every no to a yes while the field is thin (December 27:
   fewer players left than three times the paid places). Paid places are 15% of entries and a rebuy is
   an entry, so each rebuy raises the bar. A field of 46 is thin from its first busts to its close: the
   20 Chip Bounty was covered ten rebuys in and bought 113 more. Small events went from about one rebuy
   an entrant to 2.5.
2. `FreeBuy.ts` `horsesTakingAddOn`: 80% of the Horses left, whatever the pool.
3. `HorseOverlayGuard.ts`: a covered event keeps the late arrivals of an unguaranteed one.

`EXPECTED_REBUYS_PER_ENTRANT` (0.7) in `bountyProjectedMissing` is also below what small events now buy,
but it only decides when arrivals stop; it is not what buys the extra entries.

## What changed

`server/src/services/horsesPassOnceTheGuaranteeIsCovered.ts`. The overlay guard already reads
`fn_ca_guarantee_funding` for every running guaranteed event every two minutes; it now publishes that
reading with the event's ceiling (a published percent of the guarantee). A Horse's input device reads it
where it already decides, inside the same offer window and think time:

| Pool                       | Rebuy                                       | Add-on                               | Late entry     |
| -------------------------- | ------------------------------------------- | ------------------------------------ | -------------- |
| under the guarantee        | as before                                   | never fewer than cover it, plus 25%  | as before      |
| covered, under the ceiling | only in a thin field (the December 27 rule) | the first of the random 80% that fit | only what fits |
| at the ceiling             | passed                                      | passed                               | none           |

No reading, a reading older than five minutes, an unreadable funding answer or no published ceiling is
the behaviour of before. The event sells the same rebuys and add-on to everyone; no purchase, payout or
refund path reads any of it, and it only ever turns a Horse's yes into a no (CLAUDE.md 10.5).

Settings (compiled 0 = off, so the engine that carries this behaves exactly as the one before; 100 to 400):

- `tournamentSupply.coveredPoolCeilingPctBounty`
- `tournamentSupply.coveredPoolCeilingPctRebuyMtt`
- `tournamentSupply.coveredPoolCeilingPctFreeBuy`

Recommended: 137 for bounty events (the owner's own 55,000 on 40,000), 125 for rebuy events (the room
the December 27 thin-field rebuys and the add-on spend; the Nightly landed at 121 without help) and 150
for Free Buys (one add-on each for 90% of a 400 Horse field is already 72% of a 500 guarantee).

## Two owner rulings this meets, and where the line was drawn

- December 27: re-entry never closes on a field near the money. Kept between the guarantee and the
  ceiling. At the ceiling a Horse passes even in a thin field. Fewer rebuys also means fewer paid places
  (15% of entries, never more than half the players left), so the field is thin less often.
- October 19: late registration does not end at the guarantee. Kept up to the ceiling.

## Not changed, and why

- Events whose opening field alone passes the guarantee (Monday Knockout: 44 entries of 30 on 1,000;
  the 250 guaranteed events). The guarantee is smaller than the smallest field the schedule runs. With
  the rule on they stop near entries plus nothing; bringing them into a band is a guarantee or schedule
  decision.
- Satellite seats (69,600 of the Sunday 200's pool). A seat won is the winner's.
- The opening field ceiling (`openingDirectGoal`) for non-bounty events: at 35,000 it would allow 358
  direct buy-ins beside 180 winners and the field opens with about 270, so it would not bind.

## Proof

- `server/src/services/horsesPassOnceTheGuaranteeIsCovered.test.ts`: the decisions, and a replay of the
  two measured shapes. The 1,000 guaranteed 20 chip bounty (46 entrants, 123 busts, every one treated
  as thin) lands between 1,000 and 1,375 instead of 3,400; the 35,000 rebuy event lands between 35,000
  and 43,750 from the December 31 field and from the 793 entrant field of the two weeks before.
- `server/src/tournament/aHorsePassesOnceTheGuaranteeIsCovered.law.test.ts`: runs the rebuy decision
  through the tournament manager in each state, and pins the guard's publication, the single add-on and
  rebuy call sites and the three registered settings.
- `compiledDefaultsMatchTheCode.law.test.ts`: the three compiled defaults are the code's own constant.
