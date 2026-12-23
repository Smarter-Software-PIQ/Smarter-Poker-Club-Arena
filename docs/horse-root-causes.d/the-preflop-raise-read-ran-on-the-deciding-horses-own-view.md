---
group: Process Defects
options: [preflopRaiseReadsTheFloorRecordWindowed]
guards:
  [
    server/src/engine/horseDecision/preflopRaiseReadsTheFloorRecordWindowed.law.test.ts,
    server/src/engine/everyOpponentReadSaysWhereItsRecordComesFrom.law.test.ts,
  ]
---

### preflopRaiseReadsTheFloorRecordWindowed (PLO lead-24 readsB2-24, 2026-12-20): the preflop raise read ran on the deciding Horse's own six-hand view while the floor held the player's record

- Symptom: the pfr rate that `HorseMind.bandFor` (the opener's range width) and `isLagBully` read of an opponent came from the deciding Horse's own per-worker observer entry: the hands that one Horse had shared with him in the exact dealt count since its entry was created on that shard (median 6 hands on Dec 17, none for 12.6% of decision-opponent pairs), while the floor as a whole held hundreds of his hands. Two Horses at one table read the same opponent's raising from two different, thin records, and the same Horse read him differently after a restart.
- Why and how it happened: (1) the observer entry (observerReads.ts) was built so a Horse reads only public evidence it could itself have seen, with no look-ahead; every read in HorseMind runs inside that entry's sandbox (`readStats`), so no read could reach the floor's record even though the mirror carries every hand to every worker. (2) When #13810 (`observerEntryReadsTheFloorRecordWindowed`) added a shared, windowed floor record, it moved only the reads its own measurement had proven (fold-vs-aggression, vpip, probe tally); its measurement scored pfr and postflop aggression with a shrinkage estimator and found no gain, a second measurement with a 10-event floor found gain for both, and nothing in the code base listed which opponent reads use which record, so the two reads stayed on the six-hand view with no recorded reason. (3) There was no check that a NEW read in HorseMind says where its record comes from: any read added after #13810 would silently read the six-hand view again.
- Fix (behind the option, default OFF): the same entry-read floor carries the pfr counter and is armed while either option is on; with this option on, the pfr rate of both consumers is the opponent's newest 400 floor hands within 24 h as of the decision when that window holds at least 8 hands (callers' gates and thresholds unchanged). Measured first with the engine's own learner and the real gates (readsB2-24/m1): see the measured reasons below. Postflop aggression measured and NOT moved.
- Hardening: `server/src/engine/everyOpponentReadSaysWhereItsRecordComesFrom.law.test.ts` enumerates every opponent read in HorseMind from source (every OpponentStats counter read inside a method that reads an opponent's entry row, and every call of a shared-record helper) and fails when a read appears that neither reads the shared record (a helper or method that consults the floor windows, or the persisted floor-wide profile) nor is listed in `server/src/engine/opponentReadSources.json` with a measured reason recorded in this file. The reads that existed unmeasured on 2026-12-20 are a frozen list in the law that may only shrink.
- Guard: the two laws above (the option's invariance across 1 / 4 / 8 workers, late boot and restart; counted once; as of the decision; and the enumeration).

#### Measured reasons (the law reads these lines verbatim)

- MEASURED pfr (bandFor, isLagBully): readsB2-24/m1 engine learner, real gates, held-out by id: newest 400 within 24 h inside today's gate +0.00302 +/- 0.00016 (n 507) and +0.00265 +/- 0.00016 (n 534) Brier per event; a window that opens the read itself +0.00253 +/- 0.00026 and +0.00194 +/- 0.00021 (worse): the row gate stays on today's row.
- MEASURED postflop aggression (legacyExploit, isLagBully): readsB2-24/m1 engine learner, real gates: best window -0.00032 +/- 0.00013 and -0.00005 +/- 0.00015; a window that opens the read itself -0.005 to -0.008: no gain, stays on today's view.
- MEASURED fold to c-bet: styleB24 meas (Dec 9-17, 10-event floor) -0.00672 and -0.00596; styleB24 m run 3 (shrinkage) +0.00000: no gain, stays on today's view.
- MEASURED fold to 3-bet: styleB24 meas -0.00592 and -0.00617; styleB24 m run 3 +0.00015 +/- 0.00005 only on a 7-day window the floor cannot hold: no buildable gain, stays on today's view.
- MEASURED river fold and fast call-down: styleB24 meas -0.00050 and -0.00070; styleB24 m run 3 river fold +0.00000, call-down +0.00005 +/- 0.00003: no gain, stays on today's view.
- MEASURED river bet last to act: styleB24 meas -0.00150 and -0.00116; styleB24 m run 3 +0.00002 +/- 0.00002: no gain, stays on today's view.
- MEASURED limp-reraise: styleB24 m run 3 +0.00000 (n 277): no gain, stays on today's view.
- MEASURED pair reads (targetingOf): styleB24 meas re-raises this opener -0.00019 and +0.00045 +/- 0.00043, raises this bettor -0.00120 and -0.00123: no gain, stays on today's view.
- MEASURED row gates (bandFor, isLagBully, legacyExploit hands): readsB2-24/m1: letting the window open a read predicted worse than keeping today's gate for pfr and postflop aggression (lines above): the gates stay on today's row.
