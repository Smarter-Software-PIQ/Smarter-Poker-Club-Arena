---
group: Hold'em
options: [holdemTournamentBountyHeadIsPricedOnTheCommittedPool]
guards: [aHoldemTournamentBountyHeadIsPricedOnTheCommittedPool.law.test.ts]
---

### holdemTournamentBountyHeadIsPricedOnTheCommittedPool (lane lead-20 nlh-bountycall, 2026-12-13): while entry is open the live prize pool is not the pool that is paid

- Symptom: the first bounty-in-the-price option (`holdemTournamentAllInPriceCountsTheBounty`, #13363) priced a knockout a median 1.44 times too high by its own grader and failed its call-off bar.
- Why and how: `TournamentBrainContext.prizePoolCents` is the pool credited so far or the advertised guarantee. A free-buy event is credited nothing until every entry window has closed, so a free-buy PKO reports 0.00 for its whole rebuy period; a guaranteed event reports the guarantee while the entries taken already owe more. Converting cash into chips with that figure prices a chip too low.
- Fix: `HorseTournamentCommittedPool.ts`, the pool the entries, rebuys and add-ons actually taken already owe by the event's terms (floored at the guarantee, bounty money excluded, no forecast), computed into the context as a counted field and read only by a new default-OFF option that prices the head on it.
- Guard: `aHoldemTournamentBountyHeadIsPricedOnTheCommittedPool.law.test.ts` (the rule on real event terms against the pools paid, the head, scope, off is off, cost).
- Result (one pre-registered grade, 2026-12-13): the rule is exact against the pool paid on 245 of 245 completed non-Spin events. Evidence NOT MET: engine head / true head median 1.203 on 1,462 changed decisions (bar 0.90 to 1.10), and 21 of 117 changed lone-jam calls below the measured price (bar 0). Once entry is closed the head is right to within 3%.
- Gap (open): with no forecast the committed pool is 0.000 of the pool paid in a free-buy PKO while entry is open (its prize pool is add-ons only, taken when entry ends). The same credited figure is read live by the bounty share (`bountyFactor`), the utility arbiter's pool and rebuy value, and the regular-pool bounty overlay; those paths are listed in the option's authority document and are not changed here.
