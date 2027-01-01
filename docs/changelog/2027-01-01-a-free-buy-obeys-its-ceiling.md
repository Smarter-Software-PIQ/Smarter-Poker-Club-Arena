# A guaranteed Free Buy obeys its ceiling (2027-01-01)

Settings version 30 went live at 4:10 AM Chicago: Horses pass on optional buys once a pool reaches 137%
(bounty), 125% (rebuy) or 150% (Free Buy) of its guarantee.

**What production did next.** Net coverage from `fn_ca_guarantee_funding`:

| Event                     | Guarantee | Net   | Share |
| ------------------------- | --------- | ----- | ----- |
| Sunrise Bounty, 8:00 AM   | 500       | 688   | 138%  |
| Morning Free Buy, 8:30 AM | 250       | 1,003 | 401%  |

The Free Buy passed 250 at 9:08 AM and took 497 more rebuys and 253 add-ons.

**Cause.** `lateRegisterHorsesOnce` first asks how many more entries cover the guarantee. A free entry has no
price, so `horseOverlayRescueEntries` threw "Invalid Horse overlay funding" on every cycle of every guaranteed
Free Buy. The `catch` clears the cover reading, and no reading means a Horse decides as it always had. The
ceiling's own tests handed the reading to the decisions directly, so nothing ran the guard on a Free Buy.

**Fix.** The guard asks that question only of a paid entry. For a free one nothing is missing, as before, and
the cover reading is published like any other event's. A short Free Buy is still not marked short and calls no
extra entrants: free entries would not cover it.

**What changes for players.** Nothing they can buy, pay or win is refused or counted differently. The Morning
(250) and Afternoon (500) Free Buys should close near 375 and 750 instead of 1,000 to 1,200, with fewer Horse
rebuys between a player and the paid places. The other three Free Buys have no guarantee and no ceiling.

**Pinned.** `server/src/services/everyGuaranteedEventPublishesItsCover.law.test.ts` runs the guard over one
event of each kind and asks the decision a Horse makes.

Engine code: live at the next cutover. No setting to publish; version 30 already carries the 150.
