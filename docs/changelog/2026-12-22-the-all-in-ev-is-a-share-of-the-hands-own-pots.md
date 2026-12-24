# The All-In EV Is A Share Of The Hand's Own Pots (2026-12-22)

PLO/NLH Strategy lane, lead-24, worker evfix25. Found by the hand-integrity audit of Dec 15-22 (integrity25, finding 4). Results rows only: no chip, pot, award or rake was ever wrong.

## What was wrong

`ca_hand_facts.ev_returned` (and so `ev_net`, `ev_net_bb`: the luck-adjusted result) was wrong on every all-in row whose pot held dead money and whose seat was not the one covering it: a big-blind ante in tournaments and on the Omaha ante tables, a dead blind post in cash.

- Hands with a person, Oct 1 to Dec 22: the stored number differs from equity times the hand's own pots on **9,580 of 45,701 all-in rows (21.0%) in 7,445 hands**. Too low on 8,946, too high on 634. Before October only 59 such rows still have a pot record; 2 differ, the first on Aug 30.
- Per all-in row, in big blinds (new minus stored): tournament Horses +0.082 +/- 0.001 (n 32,149), tournament people +0.050 +/- 0.002 (n 6,165), cash Horses +0.078 +/- 0.004 (n 4,506), cash people +0.067 +/- 0.004 (n 2,881). Largest single row 2.77 big blinds.
- One whole day of every hand (Dec 21, Horse-only hands included): 9,806 of 39,380 all-in rows, 201 of them cash.
- Example 5fcb8899 seat 6: stored 3,583.5, right 3,658.2 (a 200 ante times his 0.3736 equity).

## Why

The all-in equity is priced by the equity worker on the engine's pots (`calculatePots`: live chips in layers, dead money in a pot of its own under them) and is the seat's share of the pots he can win. The facts writer multiplied that share by a total it rebuilt itself: `maxWinnable`, the sum over every seat of min(that seat's total chips, mine). A total includes dead money. So a seat shorter than the big blind's total lost the ante from his pot, and a short big blind was credited his own ante as if it were a stake he could match.

How it broke: the equity became an exact share of each seat's own pots on Oct 28 (#8463), and that change's comment stated that its denominator matched `maxWinnable`. It did not wherever a pot held dead money, which `calculatePots` already kept apart. Nothing compared the two numbers: the only test of the stored return used a hand with no dead money, and the equity itself was right, so every equity check passed. Before #8463 the stored equity was a sampled share of the whole field, not of a seat's pots, so in a side-pot hand from that time neither the stored return nor this recomputation is exact.

## The fix

- `server/src/services/supabase/handFacts.ts`: the expected return is the equity times `eligiblePotTotal`, the hand's own settled pots the seat is eligible for. `maxWinnable` is deleted. The settled pots reach the facts writer from the hand row's own `pots` (`handHistory.ts`) and from the Lightning host (`LightningHandFacts.ts`, `LightningHandHost.ts`).
- An all-in whose pots are missing or do not add up to the chips put in stores its equity and no expected return, and reports `writeHandFacts.allInPotsUnavailable`. Measured on Dec 21: 0 of 39,380 rows had no pots and 0 had pots that did not add up.
- New rows are right from the first engine release that carries this.

## Stored rows

This change writes no stored row. Rows already written keep the old number until a separate decision is made; a reader of `ev_net_bb` across the release date must know that all-in rows before it read low by the amounts above.

What could be corrected, for that decision: at most 9,375 of the 9,580 rows. The other 205 are side-pot rows from before Oct 30, whose stored equity is not a share of the seat's pots, so the right number cannot be worked out from what is stored. Horse-only hands keep their record eight days, so their older rows cannot be recomputed at all.

## What cannot regress

- `theAllInEvIsAShareOfTheHandsOwnPots.law.test.ts`: fifteen recorded Horse-only hands (thirteen with dead money: big-blind ante, a seat all-in for less than the ante, three and four all-in with side pots, a dead small blind, a bounty event, raked cash Omaha, a hand run three times). The engine's pots are the recorded pots; the stored number is the recorded equity times the chips the seat can win as recomputed in the test from the posts and wagers; on the ten post-flop all-ins it equals an independent enumeration of every runout (the test's own hand ranking and side pots); the expected returns add up to the pot less fees; the number stored before the fix differs on the thirteen and is the same on the two without dead money.
- The facts writer may not carry a total of its own again (the law reads the source).
