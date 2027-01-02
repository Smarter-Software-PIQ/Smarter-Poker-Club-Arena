# A guarantee alert is about a real guarantee (2027-01-02)

**Seen.** 15 money alerts were open. Nobody was short in any of them.

- 13 were one event of the release checks, "Cert RH Guaranteed". It is made to close short, so every run filed "the house posted 2.3 toward its 5 guarantee" about itself. That source is never closed by the resolver, on purpose, so each run left one open for ever.
- 1 said the satellite of Alaska Aces "needs 8 entrants to cover its guarantee and the fleet can supply about 0". The club is outside every union and has no Horses, so a count of them says nothing.

**Why.** On January 1 the report was extended from Midway to every club (`2026-12-31-house-money-is-reported-for-every-club.md`), and a release check's club is a club like any other to it. The supply check had been extended to every host with a guarantee, and read "no Horses by design" as "no Horses left".

**Fix, in `HorseOverlayGuard`.**

- House money is not reported for a club whose owner is a release check account. The database's own rule decides (`fn_ca_is_fixture_account`), never the club's name. If it cannot be asked, the report is made.
- The supply check is silent for a club outside every union that has no Horses. In a union, or in the house, none left is still reported.

**Unchanged.** A real club's event that closes short is reported as before.

**Stays fixed.** `houseMoneyIsReportedForEveryClub.test.ts` and `aGuaranteeCountsRebuysBeforeItWarns.test.ts` run the real functions both ways. Three of their cases fail on the code before this.

Engine change: live after the certified cutover that carries it. The 13 open alerts are closed by their own migration after that, or a restart would raise the newest of them again.
