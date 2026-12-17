# server/src/services/supabase/aRealEveningReplaysThroughTheBulkhead.law.test.ts

Every engine request the edge logged in 10 ms buckets during the evening the hand-gap alert fired (20:44, 20:46 and 20:50 Chicago on 2026-12-16) is replayed through the real event database bulkhead with the measured 100 ms round trip: no between-hands call may wait past the 250 ms hand budget, while the plain in-flight count used before #13500 parks over a hundred of them on the same traffic.
