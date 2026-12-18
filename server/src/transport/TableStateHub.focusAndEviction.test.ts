import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/PlayerSessionAccess.js', () => ({
  playerSessionVerdict: vi.fn(async () => 'alive'),
}));
vi.mock('../services/supabase.js', () => ({
  supabase: {
    rpc: vi.fn(),
    auth: { getUser: vi.fn(async () => ({ data: { user: null }, error: null })) },
    from: vi.fn(() => ({ insert: vi.fn(async () => ({ error: null })) })),
  },
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn(), reportWarning: vi.fn() }));

import {
  BACKGROUND_TABLE_COALESCE_MS,
  TableStateHub,
  type HubMessage,
  type HubSubscriber,
} from './TableStateHub.js';
import { WS_PER_MESSAGE_DEFLATE } from './wsHelpers.js';
import { EngineWebSocketServer } from './EngineWebSocketServer.js';
import { RealtimeCollusionGuard } from '../security/realtimeIntegrityGuard.js';

interface TestSub extends HubSubscriber {
  messages: HubMessage[];
  readyState: number;
  bufferedAmount: number;
}

function makeSub(id: string, userId?: string, focused?: boolean): TestSub {
  const messages: HubMessage[] = [];
  return {
    id,
    userId,
    focused,
    readyState: 1,
    bufferedAmount: 0,
    messages,
    send(data: string) {
      messages.push(JSON.parse(data) as HubMessage);
    },
  };
}

type Handler = (...args: unknown[]) => void;
function fakeWs() {
  const handlers = new Map<string, Handler>();
  const sent: string[] = [];
  return {
    readyState: 1,
    bufferedAmount: 0,
    sent,
    send(data: string) {
      sent.push(data);
    },
    close: vi.fn(function (this: { readyState: number }) {
      this.readyState = 3;
      handlers.get('close')?.(4404);
    }),
    terminate: vi.fn(),
    on(event: string, cb: Handler) {
      handlers.set(event, cb);
    },
    emitMessage(obj: unknown) {
      handlers.get('message')?.(Buffer.from(JSON.stringify(obj)));
    },
  };
}

describe('Wave 5 — WS deflate threshold, background-table focus coalescing & closed-room eviction', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('pins WS_PER_MESSAGE_DEFLATE threshold at 1024B with context takeover disabled', () => {
    expect(WS_PER_MESSAGE_DEFLATE).toEqual({
      threshold: 1024,
      serverNoContextTakeover: true,
      clientNoContextTakeover: true,
    });
  });

  it('coalesces villain-vs-villain DELTAs on backgrounded seated mux tabs while delivering foreground tabs at 0ms', () => {
    const hub = new TableStateHub();
    const fgHero = makeSub('fg', 'hero-1', true);
    const bgHero = makeSub('bg', 'hero-2', false);

    hub.subscribe('t-focus', fgHero);
    hub.subscribe('t-focus', bgHero);

    const players = [
      { user_id: 'hero-1', stack: 100 },
      { user_id: 'hero-2', stack: 100 },
      { user_id: 'villain-1', stack: 100 },
      { user_id: 'villain-2', stack: 100 },
    ];

    hub.publish('t-focus', {
      stage: 'preflop',
      pot: 3,
      current_player: 'villain-1',
      server_time_ms: Date.now(),
      players,
    });
    expect(fgHero.messages).toHaveLength(1);
    expect(bgHero.messages).toHaveLength(1);

    // Villain-1 and Villain-2 trade bets within 350ms: fgHero gets 0ms DELTAs; bgHero coalesces.
    vi.advanceTimersByTime(60);
    hub.publish('t-focus', {
      stage: 'preflop',
      pot: 9,
      current_player: 'villain-2',
      server_time_ms: Date.now(),
      players,
    });
    vi.advanceTimersByTime(60);
    hub.publish('t-focus', {
      stage: 'flop',
      pot: 15,
      current_player: 'villain-1',
      server_time_ms: Date.now(),
      players,
    });

    expect(fgHero.messages.map((m) => m.type)).toEqual(['SNAPSHOT', 'DELTA', 'DELTA']);
    expect(bgHero.messages).toHaveLength(1);
    expect(hub.memoryStats().pendingBackgroundFlushes).toBe(1);

    // After remaining window, bgHero receives a single cached SNAPSHOT at seq=3 (no DELTA gap).
    vi.advanceTimersByTime(BACKGROUND_TABLE_COALESCE_MS - 120);
    expect(hub.memoryStats().pendingBackgroundFlushes).toBe(0);
    expect(bgHero.messages).toHaveLength(2);
    expect(bgHero.messages[1].type).toBe('SNAPSHOT');
    if (bgHero.messages[1].type === 'SNAPSHOT') {
      expect(bgHero.messages[1].seq).toBe(3);
      expect(bgHero.messages[1].state.pot).toBe(15);
    }
  });

  it('flushes backgrounded seated subscribers immediately at 0ms when action lands on Hero, Pineapple discard starts, or SET_TABLE_FOCUS(true) arrives', () => {
    const hub = new TableStateHub();
    const bgHero = makeSub('bg', 'hero-2', false);
    hub.subscribe('t-hero', bgHero);
    hub.emitEvent('t-hero', { type: 'hand_started', hand_number: 77 });

    const players = [
      { user_id: 'hero-2', stack: 100 },
      { user_id: 'villain-1', stack: 100 },
      { user_id: 'villain-2', stack: 100 },
    ];

    hub.publish('t-hero', {
      stage: 'preflop',
      pot: 3,
      current_player: 'villain-1',
      server_time_ms: Date.now(),
      players,
    });
    // [EVENT(hand_started), SNAPSHOT(seq=1)]
    expect(bgHero.messages).toHaveLength(2);

    // Coalesce villain action
    vi.advanceTimersByTime(50);
    hub.publish('t-hero', {
      stage: 'preflop',
      pot: 9,
      current_player: 'villain-2',
      server_time_ms: Date.now(),
      players,
    });
    expect(bgHero.messages).toHaveLength(2);

    // Action lands on hero-2 -> immediate 0ms SNAPSHOT flush (no waiting for 350ms timer!)
    vi.advanceTimersByTime(40);
    hub.publish('t-hero', {
      stage: 'preflop',
      pot: 15,
      current_player: 'hero-2',
      server_time_ms: Date.now(),
      players,
    });
    expect(bgHero.messages).toHaveLength(3);
    expect(bgHero.messages[2].type).toBe('SNAPSHOT');
    if (bgHero.messages[2].type === 'SNAPSHOT') {
      expect(bgHero.messages[2].seq).toBe(3);
      expect(bgHero.messages[2].state.current_player).toBe('hero-2');
    }

    // Hero-2 acts (prevCurrentPlayer === 'hero-2') -> also immediate 0ms!
    vi.advanceTimersByTime(30);
    hub.publish('t-hero', {
      stage: 'flop',
      pot: 30,
      current_player: 'villain-1',
      server_time_ms: Date.now(),
      players,
    });
    expect(bgHero.messages).toHaveLength(4);
    expect(bgHero.messages[3].type).toBe('DELTA');

    // Villain action coalesced again, then player switches tab (`setSubscriberFocus(true)`) -> 0ms fresh SNAPSHOT!
    vi.advanceTimersByTime(30);
    hub.publish('t-hero', {
      stage: 'flop',
      pot: 45,
      current_player: 'villain-2',
      server_time_ms: Date.now(),
      players,
    });
    expect(bgHero.messages).toHaveLength(4);

    vi.advanceTimersByTime(25);
    const flushedOnFocus = hub.setSubscriberFocus('t-hero', bgHero, true);
    expect(flushedOnFocus).toBe(true);
    expect(bgHero.focused).toBe(true);
    expect(bgHero.messages).toHaveLength(5);
    expect(bgHero.messages[4].type).toBe('SNAPSHOT');
    if (bgHero.messages[4].type === 'SNAPSHOT') {
      expect(bgHero.messages[4].seq).toBe(5);
      expect(bgHero.messages[4].state.server_time_ms).toBe(Date.now());
    }

    // ObservedHands receipt remains intact across background coalescing
    hub.publish('t-hero', {
      stage: 'showdown',
      pot: 45,
      current_player: null,
      players,
    });
    hub.emitEvent('t-hero', { type: 'hand_complete', hand_number: 77 });
    expect(hub.completedObserverReceipts('t-hero', 77)).toEqual([
      { table_id: 't-hero', hand_number: 77, viewer_id: 'hero-2' },
    ]);
  });

  it('prunes dead/closed subscribers and orphaned eventSeqs on dropTable, and reclaims ended Lightning rooms on closeRoom()', async () => {
    vi.useRealTimers();
    const hub = new TableStateHub();
    const collusionGuard = new RealtimeCollusionGuard({ sink: () => {} });

    // 1. dropTable with closed subscriber (`readyState === 3`) must not leave an emptyZombieRoom or eventSeqs
    const deadSub = makeSub('dead', 'u-dead');
    hub.subscribe('t-zombie', deadSub);
    hub.publish('t-zombie', { pot: 20 });
    hub.emitEvent('t-zombie', { type: 'turn_change', seat: 1 });
    deadSub.readyState = 3; // socket already closed before teardown
    hub.dropTable('t-zombie');
    expect(hub.memoryStats().rooms).toBe(0);
    expect(hub.memoryStats().emptyZombieRooms).toBe(0);
    expect(hub.memoryStats().eventSeqs).toBe(0);

    // 2. EngineWebSocketServer.closeRoom() on an ended Lightning room must reclaim hub room, aliasBook, and collusion state
    const ROOM = '11111111-1111-4111-8111-111111111111';
    const server = new EngineWebSocketServer({
      hub,
      collusionGuard,
      tableExists: () => true,
      verifyToken: async () => ({ userId: 'user-1' }),
      authorizeConnection: async () => ({
        allowed: true,
        reason: 'seated',
        clubId: 'club-1',
        banned: false,
        ipRestricted: false,
      }),
    });
    (server as unknown as { logConnectionAudit: unknown }).logConnectionAudit = vi.fn();

    const mux = fakeWs();
    (server as unknown as { onUpgradedMux: (...a: unknown[]) => void }).onUpgradedMux(
      mux,
      'user-1',
      '203.0.113.9'
    );
    mux.emitMessage({ type: 'SUBSCRIBE', tableId: ROOM });
    await new Promise((r) => setTimeout(r, 10));

    hub.declareAnonymous(ROOM, true);
    hub.publish(ROOM, {
      is_anonymous: true,
      stage: 'preflop',
      pot: 10,
      current_player: 'villain-1',
      players: [
        { user_id: 'user-1', stack: 100 },
        { user_id: 'villain-1', stack: 100 },
      ],
    });
    hub.emitEvent(ROOM, { type: 'turn_change', seat: 1 });

    // Exercise SET_TABLE_FOCUS over real EngineWebSocketServer mux message handler
    mux.emitMessage({ type: 'SET_TABLE_FOCUS', tableId: ROOM, focused: false });
    hub.publish(ROOM, {
      is_anonymous: true,
      stage: 'flop',
      pot: 25,
      current_player: 'villain-1',
      players: [
        { user_id: 'user-1', stack: 85 },
        { user_id: 'villain-1', stack: 85 },
      ],
    });
    const beforeFocusCount = mux.sent.length;
    mux.emitMessage({ type: 'SET_TABLE_FOCUS', tableId: ROOM, focused: true });
    expect(mux.sent.length).toBe(beforeFocusCount + 1);
    expect(JSON.parse(mux.sent[mux.sent.length - 1]).type).toBe('SNAPSHOT');

    expect(hub.memoryStats().rooms).toBe(1);
    expect(hub.memoryStats().eventSeqs).toBe(1);
    expect(hub.memoryStats().aliasBooks).toBe(1);

    // End Lightning session via closeRoom -> 0 leaked rooms, 0 eventSeqs, 0 aliasBooks
    expect(server.closeRoom(ROOM, 'Your Lightning Session Has Ended')).toBe(1);
    expect(hub.memoryStats().rooms).toBe(0);
    expect(hub.memoryStats().emptyZombieRooms).toBe(0);
    expect(hub.memoryStats().eventSeqs).toBe(0);
    expect(hub.memoryStats().aliasBooks).toBe(0);
  });
});
