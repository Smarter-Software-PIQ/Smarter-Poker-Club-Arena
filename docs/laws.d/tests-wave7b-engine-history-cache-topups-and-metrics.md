# tests/wave7b-engine-history-cache-topups-and-metrics.law.test.ts

Wave 7B engine optimizations isolate `HorseOwnPublicHistory` inside `BackgroundDatabaseBulkhead` with bounded base-key raw-read caching, parallelize live cash top-ups, rebuys, `leave_pending`, and sit-out evictions safely, pre-warm `supabaseKeepAlive`, expose bounded latency/RUM metrics and warning alerts, judge soak latency regressions, and pre-filter `HorseFleetManager` rollback storms.
