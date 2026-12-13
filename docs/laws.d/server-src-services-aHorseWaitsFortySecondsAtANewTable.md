# server/src/services/aHorseWaitsFortySecondsAtANewTable.law.test.ts

When a human sits down at a new or dormant cash table (humans >= 1, horses = 0), no horse may join for a minimum of 40 seconds (`NEW_TABLE_HUMAN_MIN_JOIN_DELAY_MS` + deterministic 0–15s jitter) across every cash-table entry path (`rescueLoneHumanOnArrival`, `performLoneHumanRescue`, `seedTables`, and `claimOfferedSeats`).
