# server/src/engine/aHorseDecisionNeverReadsTheWallClockToDecide.law.test.ts

Every wall-clock read (performance.now, Date.now, process.hrtime, new Date()) on a non-comment line of a Horse decision module (HORSE_REFERENCE_DECISION_SOURCE_FILES plus HorseLogic.ts) is listed, with its exact count, a use (measure, clock_of_record, deciding) and a reason, in `server/src/engine/horseDecisionWallClockUses.json`; an unlisted or stale read fails, and the deciding list (7 on 2026-12-17) may only shrink.
