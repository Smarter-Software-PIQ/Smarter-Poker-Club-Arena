---
group: Hold'em
options: [holdemStyleReadsStayInBountyEvents]
guards: [aHoldemStyleReadsStayInBountyEvents.law.test.ts]
---

### holdemStyleReadsStayInBountyEvents (PLO lead-17 worker nlh-phase2, 2026-12-10): style reads stood down for whole bounty events, and a parity price assumed 50% equity

Owner order 2026-12-09 11:12 PM Chicago: full audit of No Limit Hold'em tournaments.

- Symptom: found by the decision audit (nlh-decisions, 2026-12-09): the per-player style reads never reach a decision in bounty, PKO or mystery-bounty events, 8,435 of people's 15,223 tournament hands (55%, Nov 20 to Dec 9).
- Why and how: `styleBountyContext` returns true for the whole event, and about ten style call sites test it and stand down. Its stated reason (a fold-more adjustment must not forfeit a bounty call) applies only when the Horse covers an all-in opponent; two consumers (`styleRaiseRespect`, the river bluff-catch cap) were already re-priced with the knockout credit on 2026-11-13 and the rest were left blanket. The only unblock was added on 2026-12-06 inside `holdemTournamentPostflopParityIsPriced`, bundled with ungraded pricing, so it could not be graded or switched by itself.
- Second fault, same bundle: that option priced a turn call and the small-bet protection on `brainEquity ?? 0.5`, category `?? 1`, wetness `?? 0.35` when the decision's own figures were not captured.
- Fix: `holdemStyleReadsStayInBountyEvents` (new option, default OFF): `styleBountyStandsDown` keeps the reads available and stands them down only where an all-in opponent the Horse covers is in the hand (`styleBountyKnockoutLive`); a read-widened bluff is discounted when the opponent covers the Horse. The assumed figures are removed at the source: without the captured equity the parity branch declines to act.
- Guard: `aHoldemStyleReadsStayInBountyEvents.law.test.ts` (off unchanged; on the regular-event read is engaged; the knockout-live decision equals off, proven to fail with the branch removed; regular events and cash untouched; no fallback literal remains).
- Result of the fix (one pre-registered grade, 2026-12-10, lane record nlh-phase2): Evidence NOT MET on reach. The reads run (a style label at 11,081 of 37,478 bounty nodes against 561) but change 3 decisions, none against a person; the cost of the read being off is 0.04 bb per 100 bounty hands (n 2). A real defect with no measurable chip value at today's opponent records.
- Process finding: the recorded public node carries the bounty flags but none of the bounty figures (bounty share, pools, chests, head bounties), so every replay of a bounty event before this one ran it as a regular event: style reads live in the off arm and no bounty overlay. The nlh-phase2 driver rebuilds the figures per tournament; the durable fix is to record them on the node.
- Gap (open): head bounties per player are not on the node; live engagement with production's longer opponent memory is not measured.
