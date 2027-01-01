---
group: Process Defects Found On The Way
options: [nashPushFoldIcm, holdemTournamentFirstInShoveNearTheMoneyWeighsThePrize]
kind: process
guards: [server/src/engine/everyPrizePressureStageNamesItsOwner.law.test.ts]
---

### The near-the-money fix sat off for six weeks because no stage had a named owner and its option could not even be watched

Found 2026-12-27 by PLO lane worker nashfin28, on the owner's order of that day (Horses must preserve and protect their stack near the money; he had asked for it and it was not on in any form).

- Symptom: near the bubble, in the money and at the final table the Horses' push/fold decisions (the call of a lone first-in all in, the first-in shove) were the chip decisions. The fix existed since 2026-11-15 (`nashPushFoldIcm`).
- Why it sat off, in order: (1) it was registered off-only under a hold written by an agent in November ("owner preflop range hold ... held until the owner lifts it by name"); the owner's later words that such approvals were never his to give did not reach the list, and nobody owned the hold. (2) Because it could never be switched, nothing asked it for a per-hand receipt, a cost law or a watch-only state, so it could not even be watched. (3) Its first test on real hands came on 2026-12-26: 9 of 10 bars met, one failed (first-in shoves before the money too tight). The failed bar had no owner: nobody was asked why it failed or to repair it, and the half that passed (calls) waited on it. (4) The switch admits ON only on a passed test, and no route existed for the part with the strongest evidence.
- What hid it: an option that is off looks, in every list, like an option that exists. No file said "at this stage, for this decision, nothing plays".
- Fix (three pull requests of that day): the option becomes watchable and names the hands it changes; the call half is its own option on its own test; the shove half is its own option, repaired where it failed (`docs/horse-root-causes.d/the-payout-aware-first-in-shove-read-a-factor-twice-as-large-before-the-money.md`). All stay OFF until their tests pass.
- Guard: `docs/horse-tournament-prize-pressure-owners.json` and its law. Every stage with prize pressure names, for calls and for shoves and per kind of event, the options that price it, or says why it is uncovered; whether any of them plays by release default is derived from the registry, so the file cannot call a candidate an owner. The lane's nightly line (`nashon28/watch.sh night`) reads the live side: all-in calls and first-in shoves by stage, and who busts near the money.
- Gaps: the census says what is ON by release default, not what a switch row turned on (the rows live in the database; the nightly line reads the effect). It covers the two push/fold nodes of No Limit Hold'em tournaments, not re-shoves, postflop play or Omaha. A failed bar of a lane test still has no owner by any rule in the repository: the lane's fix list carries it.
