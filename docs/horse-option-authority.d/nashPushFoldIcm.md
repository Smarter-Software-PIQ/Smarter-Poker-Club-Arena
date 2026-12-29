# nashPushFoldIcm: why it is not on

**State: OFF.** **Evidence NOT MET.** Replay of Dec 27 2026 (bubble27/bubble28, 13,674 real tournament hands Dec 4-21, bars hashed before the data): 9 of 10 bars met (3,167 changed all-ins, +10.14 +/- 1.76 hundredths of a percent of the prize pool per changed hand; real results +13.51 +/- 1.90); NOT MET: not too tight for first-in shoves before the money (keeps 912 of 1,580 = 58%, bar 60%; plain events 281 of 840). Verdict by its own rule: with a repair, not switch on. Owner order, Dec 27 2026 4:03 PM Central, verbatim: "YOUR WAY IS FINE FOR THE CLOSE TO THE MONEY... MINE WAS MORE OF AN EXAMPLE... BUT IT NEEDS TO WORK AND TURN ON TODAY! HORSES NEED TO PRESERVE AND PROTECT THERE STACK". The hold that kept this option off-only is lifted in the same pull request, for watch-only; watch-only is next. This file does not make the switch tool admit an on write: the tool and the database admit on only for an option whose evidence is met, and this one's is not.

## What It Does

default OFF (owner preflop range hold; the option switch registers it off-only). 2026-11-15 (hand 59441335: a 2.1bb in-the-money final-table cutoff (cut here; the full note is in server/src/engine/HorseDataLedger.ts)

## The Hold And Its Lift

The owner preflop range hold kept this option off-only from Nov 7 2026. On Dec 27 2026, 12:01 AM Chicago, the owner ruled that every approval is and has always been the lane lead's ("THESE ARE ALL AND HAVE ALWAYS BEEN 100% ON YOU"). PLO-OWNER lead-27 lifts the hold for this option by name (`OPTION_SWITCH_PREFLOP_HOLD_LIFTED`). The lift turns nothing on: only the option's evidence does.

Known limits, read from the code on Dec 26 2026: it stands aside in satellites, PKO and mystery bounty events; it measures a stack against the largest stack in the field, not the player in the hand; it charges nothing for waiting; it does not price players still behind.

2026-12-27: the words "owner preflop range hold" in "What It Does" above, in the ledger note it is cut from, and in the pay-jump law (`AShortStackJamPricesThePayJump.law.test.ts`) are historical. The hold is lifted; the option is still default OFF, and it is off for its unmet bar, not for a hold.

## Replay

- Replay: NOT RUN (this file records why the option is not on; no replay of it on real audited decisions is recorded)

## Off Status

- Off status: needs a test. Its first replay on real hands (Dec 27 2026, the status paragraph above) met 9 of 10 bars and is not a pass. Next: watch-only, to collect numbers against people (41 changed hands so far had a person dealt in), and a narrower form tested on fresh hands. Since 2026-12-27 every decision it changes records `pay_jump_push_fold_changed` per hand.
