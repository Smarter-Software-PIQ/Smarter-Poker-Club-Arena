# 2026-12-18 — Engine WebSocket Deflate Threshold, Background-Table Focus Coalescing & Closed-Room Eviction

## Summary

- **WebSocket `perMessageDeflate` Threshold (`server/src/transport/wsHelpers.ts`):**
  - Raised `WS_PER_MESSAGE_DEFLATE.threshold` from `512` to `1024` bytes (retaining `serverNoContextTakeover: true` and `clientNoContextTakeover: true`) so small control frames and single-action `DELTA`s skip synchronous zlib compression CPU overhead while multi-KB `SNAPSHOT`s remain compressed.
- **Additive `/ws/multi` Background-Table Focus Coalescing (`TableStateHub.ts`, `EngineWebSocketServer.ts`, `EngineSocketMux.ts`, `MultiTablePage.tsx`):**
  - Added backward-compatible `SET_TABLE_FOCUS` (`/ws/multi`) so backgrounded multi-table tabs (`focused: false`) coalesce intermediate villain-vs-villain `DELTA` bursts within `BACKGROUND_TABLE_COALESCE_MS` (`350ms`) into a single pre-serialized `SNAPSHOT` without `seq` gaps or `RESYNC` storms.
  - Preserves immediate `0ms` delivery for foreground tables, desktop tiled multi-table grids (`isTileView`), Hero turns (`current_player === userId`), Hero's own action completion (`prevCurrentPlayer === userId`), Pineapple discard prompts, critical hand boundaries (`showdown`/`complete`/`waiting`/`idle`), and foreground focus transitions (`SET_TABLE_FOCUS` with `focused: true`).
- **Closed-Table & Ended Lightning Room Memory Eviction (`TableStateHub.ts`, `EngineWebSocketServer.ts`, `realtimeIntegrityGuard.ts`):**
  - `EngineWebSocketServer.closeRoom(tableId)` now invokes `this.collusionGuard?.releaseTable?.(tableId)` and `this.hub.dropTable?.(tableId)` after retiring sockets so ended Lightning pool session rooms no longer leak `lastSnapshot`, `lastSnapshotJson`, `eventSeqs`, `aliasBooks`, or collusion seat entries in V8 memory.
  - `TableStateHub.dropTable(tableId)` prunes dead/closed (`readyState !== 1`) and hard-evicted subscribers before checking `room.subscribers.size === 0` and deletes orphaned `eventSeqs` even when `!room`.
