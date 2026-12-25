/**
 * LAW — Engine WebSocket deflate threshold, background-table `/ws/multi`
 * focus coalescing (`SET_TABLE_FOCUS`), and closed-room memory eviction
 * (`TableStateHub.dropTable` + `EngineWebSocketServer.closeRoom`).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

describe('LAW: Engine transport deflate threshold, background focus coalescing & closed-room eviction', () => {
  it('1. raises WS_PER_MESSAGE_DEFLATE threshold to 1024B while keeping context takeover disabled', () => {
    const wsHelpers = read('server/src/transport/wsHelpers.ts');
    expect(wsHelpers).toContain('export const WS_PER_MESSAGE_DEFLATE = {');
    expect(wsHelpers).toContain('threshold: 1024,');
    expect(wsHelpers).toContain('serverNoContextTakeover: true,');
    expect(wsHelpers).toContain('clientNoContextTakeover: true,');
  });

  it('2. implements additive SET_TABLE_FOCUS background-table coalescing with 0ms Hero-turn/prompt bypass', () => {
    const hub = read('server/src/transport/TableStateHub.ts');
    expect(hub).toContain('export const BACKGROUND_TABLE_COALESCE_MS = 350;');
    expect(hub).toContain('function isHeroActionState(');
    expect(hub).toContain(
      'setSubscriberFocus(tableId: string, sub: HubSubscriber, focused: boolean): boolean'
    );

    const ews = read('server/src/transport/EngineWebSocketServer.ts');
    expect(ews).toContain("case 'SET_TABLE_FOCUS':");
    expect(ews).toContain('this.hub.setSubscriberFocus?.(tableId, sub, msg.focused)');

    const mux = read('src/services/EngineSocketMux.ts');
    expect(mux).toContain('syncFocusedTables(focusedTableIds: ReadonlySet<string> | null): void');
    expect(mux).toContain("type: 'SET_TABLE_FOCUS'");

    const multiPage = read('src/pages/MultiTablePage.tsx');
    expect(multiPage).toContain('engineSocketMux.syncFocusedTables(');
  });

  it('3. evicts dead subscribers, eventSeqs, aliasBooks, and collusion seats when tables or Lightning rooms close', () => {
    const hub = read('server/src/transport/TableStateHub.ts');
    // Orphaned eventSeqs deleted even when dropTable runs after room removal
    expect(hub).toMatch(/if\s*\(!room\)\s*\{\s*this\.eventSeqs\.delete\(tableId\);/);
    // Dead or hard-evicted subscribers pruned before checking room.subscribers.size === 0
    expect(hub).toContain('if (this.hardEvicted.has(sub) || sub.readyState !== 1 /* ws.OPEN */)');

    const ews = read('server/src/transport/EngineWebSocketServer.ts');
    expect(ews).toContain('this.collusionGuard?.releaseTable?.(tableId);');
    expect(ews).toContain('this.hub.dropTable?.(tableId);');

    const integrity = read('server/src/security/realtimeIntegrityGuard.ts');
    expect(integrity).toContain('releaseTable(tableId: string): void');
  });
});
