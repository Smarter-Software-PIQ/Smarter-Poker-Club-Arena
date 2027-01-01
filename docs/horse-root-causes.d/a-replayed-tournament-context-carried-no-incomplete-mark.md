---
group: Process Defects
kind: process
options: [holdemTournamentBigBlindCallIsPricedAtEffectiveDepth]
guards:
  [
    server/src/engine/everyReplayedTournamentContextCarriesTheLiveMarks.law.test.ts,
    server/src/engine/aTournamentContextThatRefusesItselfIsNeverRead.law.test.ts,
  ]
---

### A replayed tournament decision read a context live would have refused (bbcall3, 2026-12-28)

- Symptom: the grade of `holdemTournamentBigBlindCallIsPricedAtEffectiveDepth` on the hands of Dec 25-27 failed on scope with four decisions. Two of them were satellites, where the option never acts. Reading them showed 1,025 of its 4,431 changes at decisions whose stage was not captured (972 in satellites), and 244 more in hands with an empty button seat. Live stands aside at all of them. With the 1,025 replayed on the pinned build in the form live sends, the option changed none.
- Why and how: the live engine marks a context it cannot vouch for (`schemaVersion: 1`, `contextStatus` other than `complete`; `ServerTableEngineTurns.horseTournamentContext`) and every trusted reader stands aside. `HorseComplaintReplay.stateAt` copied the stored public stage as it was. A stage that was not captured says so in other words (`status: 'unavailable'`), so the replayed state carried no mark and guards of the form "schema 1 and not complete" let it through. An empty button seat is refused by the table itself (`dead_button_atlas_unsupported`) while the stage stays captured, so the record alone never showed it. The provisional stage added on 2026-12-22 carries the satellite flag, one level down, where no reader looked.
- Why nothing caught it: the option's law handed it marked contexts only, and the grade's scope check read the same stage record as the option's guard, so both were blind in the same place.
- Measured in live: 204 graded decisions read from the live records, 128 with a recorded context. Captured with an empty button seat: 36 of 36 incomplete. Captured with the button dealt in: 43 of 43 complete. Not captured: 45 of 49 incomplete; the other 4 were complete in live.
- Fix, replay only: `replayedIncompleteTournamentMarks` puts the live marks on the replayed context for both cases, with the declared provisional facts. The order of truth is the context live recorded with the decision (`tc`), then the rebuilt form, then the captured stage alone, and every replayed line names which one it read (`tournamentContextUsed`); `audited-node-option-replay.ts` prints the counts and takes a node's `record`.
- Guard: `server/src/engine/everyReplayedTournamentContextCarriesTheLiveMarks.law.test.ts`: one recorded decision of each class, and the real table engine's projection against the replayed state over nine feed states and four tables. 31 of its 42 cases fail on the code before.
- The open guards: `trustedTournamentContext` (HorseLogic) and the big-blind call's own guard asked only "schema 1 and not complete". They now ask `tournamentContextRefusesItself`: a stated status decides whatever the schema, and a stage that was not captured is refused. Live always states schema 1 and a status, so no live answer moves. On the receipts live already counts, `decide_tournament` less `phase6_tournament_context` is the number of decisions that arrived without the live marks: 0 for live; above 0 is a fault of the live builder. Guard: `server/src/engine/aTournamentContextThatRefusesItselfIsNeverRead.law.test.ts`.
- Gap (open): a captured stage alone still carries no status. It is counts and flags, without the payout curve, the stacks or the level clock, so it is not marked complete (marking it moved 314 of 6,449 replayed answers, shifted draws included). What the missing curve and stacks cost a replayed Hold'em tournament decision is not measured. A replay that needs the whole context gives the decision's record. For about one in twelve decisions whose stage was not captured live did have the context, and only the record shows it.
- Gap (open): `HorseHeadsUpStackInPlay.ts` (#14819, merged beside this repair; its option is OFF) still asks the old question. Its conditions are listed one by one in `theTwoRouteGatesAnswerAlike.census.json`, another worker's law, so the guard and that list have to change together. `aTournamentContextThatRefusesItselfIsNeverRead.law.test.ts` names the file.
