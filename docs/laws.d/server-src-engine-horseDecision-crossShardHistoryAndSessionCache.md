# server/src/engine/horseDecision/crossShardHistoryAndSessionCache.law.test.ts

LiveHorseDecisionWorkerPool coalesces and shares raw own-public-history loads across worker shards while isolating per-worker ACKs, re-seeds restarted shards cleanly, invalidates cached windows across shards on completed hands, compresses shared raw history buffers off-heap without mid-flight commit loss, and coalesces PlayerSessionAccess verdicts with fail-closed Realtime-backed invalidation.
