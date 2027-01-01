# server/src/services/supabase/eventLoopStallNeverAgesBulkheadTransit.law.test.ts

`EventDatabaseBulkhead.recordEventLoopStall(stallMs)` credits active in-flight permits' transit-aging timestamp (`transitAdmittedAt`, bounded per pause and per permit without mutating `admittedAt`) and is wired from `eventLoopStallClock`, so a local V8 GC or CPU event-loop stall never falsely ages healthy in-transit database calls into held or parks an `inFlight=0` sibling tournament, while a genuine database stall with a healthy event loop still closes the bulkhead identically.
