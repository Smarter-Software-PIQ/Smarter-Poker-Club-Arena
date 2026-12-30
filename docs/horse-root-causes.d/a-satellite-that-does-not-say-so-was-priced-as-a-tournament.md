---
group: Hold'em
options:
  [
    holdemTournamentReraisedOpenerAllInIsPricedOnItsOwnTables,
    holdemTournamentThreeBettorCallsAllInFourBetOnItsMeasuredRange,
    holdemTournamentFoldToAJamIsPricedOnTheJammersOwnShownJams,
    holdemTournamentAFrequentJammerIsPricedOnHisOwnJamRate,
    holdemTournamentFirstBetIsPricedOnPeople,
    holdemTournamentColdCallPricesThePlayersBehind,
    holdemAllInOrFoldIsPricedOnMeasuredRanges,
  ]
guards:
  [
    aSatelliteExclusionReadsTheEventsOwnStatement.law.test.ts,
    aHoldemTournamentReraisedOpenerAllInIsPricedOnItsOwnTables.law.test.ts,
  ]
---

### A satellite that does not say it is one was priced as an ordinary tournament (lane job ownline31, 2026-12-26)

- Symptom: `holdemTournamentReraisedOpenerAllInIsPricedOnItsOwnTables` was built to leave satellites alone. In the first development replay it priced all 6 sampled satellite nodes that were not strong hands. On the window it was tried on, 1,591 of 1,698 satellite nodes (94%) did not state that the event is a satellite.
- Why and how: three different silences were read as "not a satellite".
  1. The record. A satellite's award plan is written when its entry closes. Until then the recorded stage is `status: unavailable`, with no `satellite` field at the top level. The replay installs that object as the event, so `satellite === true` is false. It carries no schema version either, so `trustedTournamentContext` trusts it: in a replay, every rule written as `t.satellite === true -> leave alone` prices these hands.
  2. The live default. When the engine holds no context for an event (warming, a failed read), `ServerTableEngineTurns` fills the decision with `satellite: false` and `playersLeft: 0`. A rule that reads the raw event takes a default for a fact.
  3. The untrusted context. Live, a satellite before entry closes does say `satellite: true`, but its context is incomplete, so `trustedTournamentContext(gs)` is undefined and `trustedTournamentContext(gs)?.satellite === true` is false. The rule prices exactly the hands it meant to leave alone, in live play, not only in a replay.
- Who reads them (state on 2026-12-26: none of these options is on or watched, so no live decision was changed):
  - Third silence, live and replay: `holdemTournamentThreeBettorCallsAllInFourBetOnItsMeasuredRange`, `holdemTournamentFoldToAJamIsPricedOnTheJammersOwnShownJams`, `holdemTournamentFirstBetIsPricedOnPeople`. A fourth site (`holdemTournamentPostflopParity`) is closed by its next condition.
  - Second silence, live only with no context: `holdemTournamentColdCallPricesThePlayersBehind` (it already refuses an event that does not state the fact) and `holdemAllInOrFoldIsPricedOnMeasuredRanges` (which also has the first).
  - First silence only, so only a replay or a grade is touched: the rules behind `trustedTournamentContext(gs)` with `t.satellite === true`: `holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls`, `holdemTournamentPrizePressureIsPricedPerDecision`, `holdemTournamentAllInIsPricedOnPrizeAgainstThePlayersInvolved`, `holdemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost`, `holdemTournamentShortFirstInFoldIsPricedAgainstTheSmallOpen`, `holdemTournamentShortOpenShoveIsPricedAgainstTheSmallOpen`, `holdemTournamentHeadsUpOpenShoveIsPricedOnItsMeasuredCallRate`, `omahaTournamentHeadsUpFirstInFoldIsPriced`, and the two short-stack re-shove options. Most of them also need prize figures the unavailable stage does not carry; that was read in the source, not measured option by option. The shared pay-jump factor (`opponentPrizeEquityZoneLive`) reads the event the same way and serves `holdemTournamentAllInCallIsPriced` (on) and `holdemTournamentBlindDefenceIsRobustlyPriced` (watched): live it sees an untrusted context and stays out, so again only a replay is touched.
- Fix: the new option prices only where the event SAYS it is not a satellite and its field is readable (`satellite === false`, players left above 0). The other options are not edited here: some are in a booked grade and their graded files stay byte-identical. Each closes its own site before it may act.
- Guard: a law lists the four sites that ask an untrusted context, by function, and only shrinks; the option's law builds the unread stage with its real producer and runs it through the real replay, where the predecessor prices the same node.
- Gap (open): the replay still installs an unavailable stage as a trusted event. The repair belongs to the shared replay (`stateAt`): carry the record's `context_incomplete` as an incomplete context, and the provisional stage's `satellite` where it is recorded. It changes the off arm of every tournament replay, so it needs its own change and check.
