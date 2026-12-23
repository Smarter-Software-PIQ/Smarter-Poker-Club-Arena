# 2026-12-23 - a bounty event's guarantee expects its rebuys and add-ons

Owner order, on the 40,000 guaranteed Mystery Bounty: "just keep it under 55k in the future".

## Why #14102 was not enough

It counted only what was already paid. Most rebuys land in the second half of registration (2026-12-22: 101 of 433
by minute 40) and all 348 add-ons landed as entry closed, after the entrants had already been sent. Estimated from
its own replay plus the measured add-on rate, the event would still have ended near 65,000.

Two more readers used the plain shortfall and pushed the same way:

- `markGuaranteeShort`: while an event is short a horse rebuys on every eligible bust instead of 70% of them;
- the closing rescue: in the last twenty minutes it asks for every missing entry at once.

## What changed

`projectedMissingEntrants` (`server/src/services/bountyFieldCountsEveryPaidEntry.ts`) turns the net shortfall of a
paid, guaranteed bounty MTT into the entrants still needed once expected rebuys and add-ons are in. The arrival plan,
the short mark, the overlay cover and the closing rescue in `HorseOverlayGuard.lateRegisterHorsesOnce` all read it.

Measured over the 20 guaranteed rebuy bounty events of December 14 to 22 (Chicago): 0.75 to 1.12 rebuys an entrant,
and add-ons from 0.84 to 1.00 of the players still in when entry closed. Expected here: 0.7 rebuys an entrant,
falling to none at the close, and add-ons from the lower of 0.55 of entrants and 0.8 of the players still in. An event
with no rebuy or add-on expects none. An unreadable roster keeps the plain shortfall.

## Simulated through the real guard (40,000 guaranteed, 90 an entry)

| Case                                                         | Net at the end   |
| ------------------------------------------------------------ | ---------------- |
| Opening field 54 to 225, the four rate pairs measured on it  | 42,300 to 51,300 |
| Half the usual rebuys, or a quarter of them with few add-ons | 40,770 to 42,390 |

What it cannot hold down: people entering, and satellite winners. An opening field well above 225 can still pass
55,000 with no late horse at all.

Pinned by `server/src/services/aBountyGuaranteeCountsEveryPaidEntry.law.test.ts`.
