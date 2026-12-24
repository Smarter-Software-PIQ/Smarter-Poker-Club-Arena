# The supply check counts rebuys and add-ons (2026-12-23)

`HorseOverlayGuard.guarantee_exceeds_horse_supply` warned every day that the Nightly 35K "needs 1112 entries to cover
its guarantee and the fleet can supply about 800". On the ten nights read from December 13 to 23 it collected 52,811 to
66,755 from 729 to 888 entrants. The check divided the guarantee by one entry and compared that with horses, but every
rebuy and add-on an entrant buys pays toward the guarantee too. The same count, summed over the evening, also flagged
Wednesday PLO Stack and the 40 Chip Bounty Freezeout as sharing a window with "2255 entries".

Where an event sells both rebuys and an add-on, the check now counts 1.8 paid entries an entrant. All 56 completed
guaranteed events of that kind with more than 20 entrants from December 12 to 23 paid 1.89 or more. Every other event
still counts one entry an entrant. The fleet share, the game limit and what horses actually do are unchanged; this check
only raises a warning.
