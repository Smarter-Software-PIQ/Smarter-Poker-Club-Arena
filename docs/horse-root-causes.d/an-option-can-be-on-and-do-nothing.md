---
group: Process Defects Found On The Way
options:
  [
    omahaRiverBluffIsPricedOnRangeAdvantage,
    omahaRiverBluffIsPricedOnPeopleFolds,
    omahaRiverMediumBetStrongHandCalls,
    omahaFacingBetEv,
  ]
kind: process
guards:
  [
    server/src/engine/aHorseOptionsOnOneDecisionDeclareTheirOrder.law.test.ts,
    tests/a-switch-names-the-options-it-wakes.law.test.ts,
    tests/unit/horseOptionDormant.test.ts,
    tests/unit/theGuardReplayCountsWhatAPreEmptedOptionHides.test.ts,
  ]
---

### An option can be ON and do nothing (dead24, 2026-12-21)

- Symptom: `omahaRiverBluffIsPricedOnRangeAdvantage` was ON from Nov 27 1:13 PM CST and changed no decision after
  Dec 3 4:22 PM, when `omahaRiverBluffIsPricedOnPeopleFolds` went ON. Its firing counter
  (`omaha_river_bluff_priced_on_range`) read 34 to 198 a day Nov 27 - Dec 3 and has no row since; its per-hand receipts
  with a person: 12, the last Dec 3 1:55 PM. For 18 days the switch count said "78 on" and nobody knew one of them did
  nothing. Its Horse-range table (fitted Nov 19-26) went stale meanwhile (stale24: 23 of 137 cells moved), and had
  people-folds ever been switched off or rolled back, the range option would have woken at once on that table with
  nothing to warn: switch check 11c reads only the option being switched and exempts off and a rollback.
- Why and how: in `HorseLogic` a heads-up river check is threaded through the option rules one after another, each
  taking the decision the previous one left (`omahaRiverOpeningBetRule` -> the PLO6 bluff rules ->
  `omahaOpeningBluffRule`). People-folds is a leg of the first rule (its `bluff_math` kind), the range option a leg of
  the last; both turn the same check into the same bet, so once people-folds is on the range option never sees a check.
  Nothing in the repository said which option acts first on a decision, so: (1) the switch count counted switch rows,
  not effects, and no report asked option by option whether an ON option still acts; (2) the guard replay's OFF arm
  turned only people-folds off, the range option then made the same bet, and the replay saw "no change" (Dec 14-17:
  people-folds bet at 6 of 5,142 people-hand nodes; the OFF arm bet the same at 2 of them through the range option, so
  the guard printed "changed 4"); (3) the switch preflight could not name the options a switch wakes.
  The same shape without a chain: `omahaRiverMediumBetStrongHandCalls` stands aside in its own code whenever
  `omahaFacingBetEv` answers the spot ("the facing-bet expected value, when it answers this spot, is the single
  decider"); it last fired Nov 20.
- Fix: `docs/horse-option-preemption.json`. Its `chains` are generated from the engine source
  (`server/scripts/gen-horse-option-preemption.ts`: every `noteDecisionRuleReceipt(receipt, before, after)` call, a
  rule whose `before` is another's `after` comes after it; calls sharing an `after` are legs of one step); each step
  holding two or more options declares their order with the reason (`sameStepOrder`); measured pre-emptions are
  declared (`preemptions`; `how: defers` with the function and the text that stands aside). Built on it: the weekly
  report `scripts/ops/horse-option-dormant.mjs` (every ON option, when it last acted, 14-day count, with a person,
  verdict; exit 10 when one is PRE-EMPTED or NOT ACTED); switch check 11d (off or rollback names every ON option it
  wakes and refuses, until `--ack-wake`, when a woken option prices on a table 11c flags; on names the options it will
  fully pre-empt); the guard replay (`horse-option-guard-replay.sh`, `horse-live-options-replay.sh`) turns the options
  an option pre-empts off in the base arm and back on in a `fallback` arm, so "changed" is on vs fallback and the pair
  is reported, with a VERDICT line (JUDGED, or NOT JUDGEABLE with the reason).
- Guard: `aHorseOptionsOnOneDecisionDeclareTheirOrder` fails when the committed chains differ from the source, when a
  multi-option step has no declared order, and when a declared pre-emption runs against the source (a chain order the
  other way round, or a deferral whose text left its function). `a-switch-names-the-options-it-wakes` fails when the
  preflight stops naming or refusing. The dormant report's tests pin its verdicts and exits; the guard replay's tests
  pin the fallback arm and the verdict.
- Gap (open): the chain reader sees only rules that record a change with `noteDecisionRuleReceipt`; a rule that stands
  aside for another without a chain (a deferral) is known only once declared, so the weekly dormant report is the net
  for the next one. Options with no acted receipt of their own (RECEIPT MISSING in the report) can be judged by replay
  only. The guard replay still does not reproduce people-folds' own live receipts (Dec 14-17: live 5 hands, replay 6,
  both 2): NOT JUDGEABLE. Ruled out by a four-arm replay of the same job (neither / range only / people-folds only /
  both): the pair interaction (people-folds fires at the same 6 hands with the range option on or off) and the reverse
  order (the range option bets only where people-folds is off, at 2 of the same 6 nodes). Of the 7 disagreeing hands,
  1 is drawn at random at the river node (the replay's seeds split 2 bet / 1 check) and 6 are the same on every seed:
  the option's inputs in the replay (the opponents' records and fold reads a live worker holds) differ from
  production's. Not proven which input.
