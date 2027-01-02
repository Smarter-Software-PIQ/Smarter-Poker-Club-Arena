# server/src/engine/horseDecision/keptHorseHistoryIsNotCounted.law.test.ts

The Horse history the main thread keeps lies in memory V8 does not count towards starting a full garbage collection, and a Horse is handed the same bytes as before.
