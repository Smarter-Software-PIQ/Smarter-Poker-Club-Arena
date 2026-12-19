import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyPatch, type Operation } from 'fast-json-patch';
import {
  DELTA_REPLAY_MAX_AGE_MS,
  MAX_REPLAY_BUFFER,
  TableStateHub,
  type GameStateSnapshot,
  type HubMessage,
  type HubSubscriber,
} from './TableStateHub.js';

interface TestSub extends HubSubscriber {
  messages: HubMessage[];
  rawFrames: string[];
  readyState: number;
  bufferedAmount: number;
}

function makeSub(
  id: string,
  userId?: string,
  opts?: { focused?: boolean; lastSeenSeq?: number }
): TestSub {
  const messages: HubMessage[] = [];
  const rawFrames: string[] = [];
  return {
    id,
    userId,
    focused: opts?.focused,
    lastSeenSeq: opts?.lastSeenSeq,
    readyState: 1,
    bufferedAmount: 0,
    messages,
    rawFrames,
    send(data: string) {
      rawFrames.push(data);
      messages.push(JSON.parse(data) as HubMessage);
    },
  };
}

describe('Phase 2 Wave B — TableStateHub public frame pre-serialization & 32-event delta-resume ring buffer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('pre-serializes identical shared public frames once per broadcast pass across spectators and players', () => {
    const hub = new TableStateHub();
    const p1 = makeSub('p1', 'player-1');
    const p2 = makeSub('p2', 'player-2');
    const s1 = makeSub('s1');
    const s2 = makeSub('s2');
    const s3 = makeSub('s3', 'spectator-user-3');

    for (const sub of [p1, p2, s1, s2, s3]) {
      hub.subscribe('t-shared', sub);
    }

    const players = [
      { user_id: 'player-1', seat: 1, stack: 200 },
      { user_id: 'player-2', seat: 2, stack: 200 },
    ];

    const stringifySpy = vi.spyOn(JSON, 'stringify');

    // 1. Initial public SNAPSHOT: serialized ONCE across 2 players + 3 spectators.
    hub.publish('t-shared', {
      stage: 'preflop',
      hand_number: 10,
      pot: 3,
      current_player: 'player-1',
      server_time_ms: Date.now(),
      players,
    });
    expect(stringifySpy).toHaveBeenCalledTimes(1);
    expect(Object.is(s1.rawFrames[0], s2.rawFrames[0])).toBe(true);
    expect(Object.is(s1.rawFrames[0], s3.rawFrames[0])).toBe(true);
    expect(Object.is(s1.rawFrames[0], p1.rawFrames[0])).toBe(true);
    expect(Object.is(s1.rawFrames[0], p2.rawFrames[0])).toBe(true);

    // 2. Critical-stage public DELTA (showdown flushes players + railbirds in same pass):
    //    exactly 1 wire-envelope JSON.stringify across all 5 sockets (fast-json-patch may
    //    internally clone patch values, so count HubMessage envelope stringifies).
    stringifySpy.mockClear();
    vi.advanceTimersByTime(100);
    hub.publish('t-shared', {
      stage: 'showdown',
      hand_number: 10,
      pot: 40,
      current_player: null,
      server_time_ms: Date.now(),
      players,
    });
    const deltaEnvelopeStringifies = stringifySpy.mock.calls.filter(
      ([val]) => typeof val === 'object' && val !== null && 'tableId' in (val as object)
    );
    expect(deltaEnvelopeStringifies).toHaveLength(1);
    expect(s1.messages[1]?.type).toBe('DELTA');
    expect(Object.is(s1.rawFrames[1], s2.rawFrames[1])).toBe(true);
    expect(Object.is(s1.rawFrames[1], s3.rawFrames[1])).toBe(true);
    expect(Object.is(s1.rawFrames[1], p1.rawFrames[1])).toBe(true);

    // 3. Public EVENT (including retained reveal event): 1 stringify for live broadcast,
    //    and 0 extra stringifies when 2 late-joining spectators receive retained replay.
    stringifySpy.mockClear();
    hub.emitEvent('t-shared', {
      type: 'all_in_runout_pending',
      hand_number: 10,
      pot: 40,
      replay_until: Date.now() + 5_000,
    });
    expect(stringifySpy).toHaveBeenCalledTimes(1);
    expect(Object.is(s1.rawFrames[2], s2.rawFrames[2])).toBe(true);
    expect(Object.is(s1.rawFrames[2], p2.rawFrames[2])).toBe(true);

    stringifySpy.mockClear();
    vi.advanceTimersByTime(250);
    const lateSpecA = makeSub('late-a');
    const lateSpecB = makeSub('late-b');
    const lateSpecC = makeSub('late-c');
    hub.subscribe('t-shared', lateSpecA);
    // First late spectator materializes the post-DELTA snapshot template + retained EVENT template once (2 stringifies);
    // every subsequent late spectator reuses BOTH templates with 0 JSON.stringify calls!
    expect(stringifySpy).toHaveBeenCalledTimes(2);
    stringifySpy.mockClear();
    hub.subscribe('t-shared', lateSpecB);
    hub.subscribe('t-shared', lateSpecC);
    expect(stringifySpy).toHaveBeenCalledTimes(0);
    expect(lateSpecA.messages.map((m) => m.type)).toEqual(['SNAPSHOT', 'EVENT']);
    expect(lateSpecB.messages.map((m) => m.type)).toEqual(['SNAPSHOT', 'EVENT']);
    expect(lateSpecC.messages.map((m) => m.type)).toEqual(['SNAPSHOT', 'EVENT']);
    expect(Object.is(lateSpecA.rawFrames[0], lateSpecB.rawFrames[0])).toBe(true);
    expect(Object.is(lateSpecB.rawFrames[0], lateSpecC.rawFrames[0])).toBe(true);
    expect(Object.is(lateSpecA.rawFrames[1], lateSpecB.rawFrames[1])).toBe(true);
    expect(Object.is(lateSpecB.rawFrames[1], lateSpecC.rawFrames[1])).toBe(true);
  });

  it('isolates private hole cards, bespoke per-player payloads, and anonymous seat aliases across 2 players + 3 spectators', () => {
    const hub = new TableStateHub();
    const ALPHA_ID = 'aaaaaaaa-1111-4111-8111-111111111111';
    const BRAVO_ID = 'bbbbbbbb-2222-4222-8222-222222222222';
    const OBSERVER_ID = 'cccccccc-3333-4333-8333-333333333333';
    const p1 = makeSub('p1', ALPHA_ID);
    const p2 = makeSub('p2', BRAVO_ID);
    const s1 = makeSub('s1');
    const s2 = makeSub('s2');
    const s3 = makeSub('s3', OBSERVER_ID);

    hub.declareAnonymous('t-privacy', true);
    for (const sub of [p1, p2, s1, s2, s3]) {
      hub.subscribe('t-privacy', sub);
    }

    const baseState: GameStateSnapshot = {
      is_anonymous: true,
      stage: 'preflop',
      hand_number: 42,
      pot: 15,
      current_player: ALPHA_ID,
      server_time_ms: Date.now(),
      players: [
        { user_id: ALPHA_ID, seat: 1, stack: 185 },
        { user_id: BRAVO_ID, seat: 2, stack: 190 },
      ],
    };

    // 1. Broadcast with bespoke per-player legal actions / private fields + shared public state for spectators.
    hub.publish('t-privacy', baseState, undefined, {
      perUserState: {
        [ALPHA_ID]: {
          ...baseState,
          hero_legal_actions: ['fold', 'call_5', 'raise_25'],
          hero_private_cards: ['As', 'Ks'],
        },
        [BRAVO_ID]: {
          ...baseState,
          hero_legal_actions: ['wait_turn'],
          hero_private_cards: ['Qd', 'Qc'],
        },
      },
    });

    // Private hole-card USER_EVENT delivery to each player individually.
    expect(
      hub.sendToUser('t-privacy', ALPHA_ID, {
        kind: 'hole_cards',
        hand_number: 42,
        cards: ['As', 'Ks'],
      })
    ).toBe(1);
    expect(
      hub.sendToUser('t-privacy', BRAVO_ID, {
        kind: 'hole_cards',
        hand_number: 42,
        cards: ['Qd', 'Qc'],
      })
    ).toBe(1);

    // Bespoke per-player EVENT alongside shared public EVENT for spectators (with seat names scrubbed).
    hub.emitEvent(
      't-privacy',
      { type: 'turn_prompt', active_seat: 1, player_name: 'AlphaSecretName' },
      undefined,
      {
        perUserPayload: {
          [ALPHA_ID]: {
            type: 'turn_prompt',
            active_seat: 1,
            player_name: 'AlphaSecretName',
            decision_token: 'secret-alpha-token',
          },
        },
      }
    );

    // Verify all 3 spectators share the exact same pre-serialized public strings and see ZERO private data or real identities.
    expect(Object.is(s1.rawFrames[0], s2.rawFrames[0])).toBe(true);
    expect(Object.is(s1.rawFrames[0], s3.rawFrames[0])).toBe(true);
    expect(Object.is(s1.rawFrames[1], s2.rawFrames[1])).toBe(true);
    expect(Object.is(s1.rawFrames[1], s3.rawFrames[1])).toBe(true);

    for (const spec of [s1, s2, s3]) {
      const joined = spec.rawFrames.join('\n');
      expect(joined).not.toContain('As');
      expect(joined).not.toContain('Ks');
      expect(joined).not.toContain('Qd');
      expect(joined).not.toContain('Qc');
      expect(joined).not.toContain('hero_legal_actions');
      expect(joined).not.toContain('secret-alpha-token');
      expect(joined).not.toContain(ALPHA_ID);
      expect(joined).not.toContain(BRAVO_ID);
      expect(joined).not.toContain('AlphaSecretName');
      expect(joined).not.toContain('BravoSecretName');
      expect(spec.messages.some((m) => m.type === 'USER_EVENT')).toBe(false);
    }

    // Verify Player 1 sees ONLY Player 1's hole cards, legal actions, token, and own user_id — never Player 2's!
    const p1Wire = p1.rawFrames.join('\n');
    expect(p1Wire).toContain('As');
    expect(p1Wire).toContain('Ks');
    expect(p1Wire).toContain('raise_25');
    expect(p1Wire).toContain('secret-alpha-token');
    expect(p1Wire).toContain(ALPHA_ID);
    expect(p1Wire).not.toContain('Qd');
    expect(p1Wire).not.toContain('Qc');
    expect(p1Wire).not.toContain('wait_turn');
    expect(p1Wire).not.toContain(BRAVO_ID);
    expect(p1Wire).not.toContain('BravoSecretName');

    // Verify Player 2 sees ONLY Player 2's hole cards, legal actions, and own user_id — never Player 1's!
    const p2Wire = p2.rawFrames.join('\n');
    expect(p2Wire).toContain('Qd');
    expect(p2Wire).toContain('Qc');
    expect(p2Wire).toContain('wait_turn');
    expect(p2Wire).toContain(BRAVO_ID);
    expect(p2Wire).not.toContain('As');
    expect(p2Wire).not.toContain('Ks');
    expect(p2Wire).not.toContain('raise_25');
    expect(p2Wire).not.toContain('secret-alpha-token');
    expect(p2Wire).not.toContain(ALPHA_ID);
    expect(p2Wire).not.toContain('AlphaSecretName');

    // Verify room.lastSnapshot was never mutated with bespoke fields, and subsequent public publish resyncs bespoke recipients safely.
    const probe = makeSub('probe-public');
    hub.subscribe('t-privacy', probe);
    const probeSnap = probe.messages[0] as Extract<HubMessage, { type: 'SNAPSHOT' }>;
    expect(probeSnap.state.hero_private_cards).toBeUndefined();
    expect(probeSnap.state.hero_legal_actions).toBeUndefined();
    hub.unsubscribe('t-privacy', probe);

    vi.advanceTimersByTime(50);
    hub.publish('t-privacy', {
      ...baseState,
      stage: 'flop',
      pot: 30,
      community_cards: ['2c', '7d', 'Jh'],
    });
    // p1 & p2 were in bespokeStateSubs on seq 1, so seq 2 safely delivers a clean public SNAPSHOT rather than a mismatched DELTA!
    expect(p1.messages[p1.messages.length - 1]?.type).toBe('SNAPSHOT');
    expect(p2.messages[p2.messages.length - 1]?.type).toBe('SNAPSHOT');
  });

  it('replays contiguous DELTAs and interleaved public EVENTs from the 32-entry ring buffer on <15s reconnects', () => {
    const hub = new TableStateHub();
    const anchor = makeSub('anchor', 'player-anchor');
    const mobile = makeSub('mobile-1', 'player-mobile');
    hub.subscribe('t-replay', anchor);
    hub.subscribe('t-replay', mobile);

    const players = [
      { user_id: 'player-anchor', seat: 1, stack: 500 },
      { user_id: 'player-mobile', seat: 2, stack: 500 },
    ];

    hub.publish('t-replay', {
      stage: 'flop',
      hand_number: 7,
      pot: 20,
      current_player: 'player-anchor',
      community_cards: ['Ah', '7c', '2d'],
      server_time_ms: Date.now(),
      players,
    });
    expect(mobile.messages).toHaveLength(1);
    expect(mobile.messages[0]?.type).toBe('SNAPSHOT');
    const clientState = structuredClone(
      (mobile.messages[0] as Extract<HubMessage, { type: 'SNAPSHOT' }>).state
    );

    // Mobile socket drops for 3.2 seconds while 2 DELTAs and 1 public EVENT occur.
    hub.unsubscribe('t-replay', mobile);

    vi.advanceTimersByTime(1_000);
    hub.publish('t-replay', {
      stage: 'flop',
      hand_number: 7,
      pot: 45,
      current_player: 'player-mobile',
      community_cards: ['Ah', '7c', '2d'],
      server_time_ms: Date.now(),
      players: [
        { user_id: 'player-anchor', seat: 1, stack: 475 },
        { user_id: 'player-mobile', seat: 2, stack: 500 },
      ],
    });
    hub.emitEvent('t-replay', {
      type: 'player_action',
      hand_number: 7,
      seat: 1,
      action: 'bet',
      amount: 25,
    });

    vi.advanceTimersByTime(1_200);
    hub.publish('t-replay', {
      stage: 'turn',
      hand_number: 7,
      pot: 70,
      current_player: 'player-anchor',
      community_cards: ['Ah', '7c', '2d', 'Ks'],
      server_time_ms: Date.now(),
      players: [
        { user_id: 'player-anchor', seat: 1, stack: 475 },
        { user_id: 'player-mobile', seat: 2, stack: 475 },
      ],
    });

    // Reconnect at +3.2s (< 15s) supplying lastSeenSeq = 1.
    vi.advanceTimersByTime(1_000);
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    const mobileReconnected = makeSub('mobile-2', 'player-mobile');
    hub.subscribe('t-replay', mobileReconnected, { lastSeenSeq: 1 });

    // Replays cached wireJson strings with ZERO JSON.stringify calls and ZERO full SNAPSHOT!
    expect(stringifySpy).toHaveBeenCalledTimes(0);
    expect(mobileReconnected.messages.map((m) => m.type)).toEqual(['DELTA', 'EVENT', 'DELTA']);

    for (const msg of mobileReconnected.messages) {
      if (msg.type === 'DELTA') {
        applyPatch(clientState, msg.patch as Operation[], false);
      }
    }
    const anchorState = structuredClone(
      (anchor.messages[0] as Extract<HubMessage, { type: 'SNAPSHOT' }>).state
    );
    for (const msg of anchor.messages.slice(1)) {
      if (msg.type === 'DELTA') {
        applyPatch(anchorState, msg.patch as Operation[], false);
      }
    }
    expect(clientState).toEqual(anchorState);

    // Quiet reconnect when lastSeenSeq === room.lastSeq within <15s sends 0-op confirmation DELTA.
    hub.unsubscribe('t-replay', mobileReconnected);
    vi.advanceTimersByTime(500);
    const quietReconnect = makeSub('mobile-3', 'player-mobile');
    hub.subscribe('t-replay', quietReconnect, { lastSeenSeq: 3 });
    expect(quietReconnect.messages).toHaveLength(1);
    expect(quietReconnect.messages[0]).toEqual({
      type: 'DELTA',
      tableId: 't-replay',
      seq: 3,
      prev: 3,
      patch: [],
    });
  });

  it('fails safe to full SNAPSHOT hydration on >15s age, >32 ring-buffer overflow, invalid seq, or private hole-card deal boundaries', () => {
    expect(MAX_REPLAY_BUFFER).toBe(32);
    expect(DELTA_REPLAY_MAX_AGE_MS).toBe(15_000);

    const hub = new TableStateHub();
    const anchor = makeSub('anchor', 'u-anchor');
    hub.subscribe('t-safety', anchor);

    const basePlayers = [
      { user_id: 'u-anchor', seat: 1, stack: 300 },
      { user_id: 'u-hero', seat: 2, stack: 300 },
    ];

    hub.publish('t-safety', {
      stage: 'preflop',
      hand_number: 1,
      pot: 10,
      current_player: 'u-anchor',
      server_time_ms: Date.now(),
      players: basePlayers,
    });
    hub.publish('t-safety', {
      stage: 'flop',
      hand_number: 1,
      pot: 20,
      current_player: 'u-hero',
      server_time_ms: Date.now(),
      players: basePlayers,
    });

    // 1. Missing / <= 0 / future lastSeenSeq -> full SNAPSHOT
    for (const invalidSeq of [undefined, 0, -3, 999]) {
      const sub = makeSub(`invalid-${String(invalidSeq)}`, 'u-hero');
      hub.subscribe('t-safety', sub, { lastSeenSeq: invalidSeq });
      expect(sub.messages).toHaveLength(1);
      expect(sub.messages[0]?.type).toBe('SNAPSHOT');
      hub.unsubscribe('t-safety', sub);
    }

    // 2. Age > 15_000ms -> full SNAPSHOT
    vi.advanceTimersByTime(DELTA_REPLAY_MAX_AGE_MS + 1);
    const staleSub = makeSub('stale', 'u-hero');
    hub.subscribe('t-safety', staleSub, { lastSeenSeq: 1 });
    expect(staleSub.messages).toHaveLength(1);
    expect(staleSub.messages[0]?.type).toBe('SNAPSHOT');
    hub.unsubscribe('t-safety', staleSub);

    // 3. Private per-user hole-card sendToUser boundary -> fails safe to full SNAPSHOT for that user
    vi.advanceTimersByTime(100);
    hub.publish('t-safety', {
      stage: 'turn',
      hand_number: 1,
      pot: 30,
      current_player: 'u-anchor',
      server_time_ms: Date.now(),
      players: basePlayers,
    }); // seq 3
    hub.sendToUser('t-safety', 'u-hero', { kind: 'hole_cards', cards: ['Ah', 'Ad'] });
    vi.advanceTimersByTime(100);
    hub.publish('t-safety', {
      stage: 'river',
      hand_number: 1,
      pot: 40,
      current_player: 'u-hero',
      server_time_ms: Date.now(),
      players: basePlayers,
    }); // seq 4

    const heroAfterPrivateSend = makeSub('hero-priv', 'u-hero');
    hub.subscribe('t-safety', heroAfterPrivateSend, { lastSeenSeq: 3 });
    expect(heroAfterPrivateSend.messages).toHaveLength(1);
    expect(heroAfterPrivateSend.messages[0]?.type).toBe('SNAPSHOT');
    hub.unsubscribe('t-safety', heroAfterPrivateSend);

    // Meanwhile an uninvolved spectator with lastSeenSeq = 3 CAN still delta-replay seq 3 -> 4!
    const specSameWindow = makeSub('spec-ok');
    hub.subscribe('t-safety', specSameWindow, { lastSeenSeq: 3 });
    expect(specSameWindow.messages).toHaveLength(1);
    expect(specSameWindow.messages[0]?.type).toBe('DELTA');
    hub.unsubscribe('t-safety', specSameWindow);

    // 4. New hand_started / hand_number change (private deal boundary for entire table) -> full SNAPSHOT for everyone
    vi.advanceTimersByTime(100);
    hub.emitEvent('t-safety', { type: 'hand_started', hand_number: 2 });
    hub.publish('t-safety', {
      stage: 'preflop',
      hand_number: 2,
      pot: 3,
      current_player: 'u-anchor',
      server_time_ms: Date.now(),
      players: basePlayers,
    }); // seq 5

    const afterNewDeal = makeSub('after-deal', 'u-anchor');
    hub.subscribe('t-safety', afterNewDeal, { lastSeenSeq: 4 });
    expect(afterNewDeal.messages).toHaveLength(1);
    expect(afterNewDeal.messages[0]?.type).toBe('SNAPSHOT');
    hub.unsubscribe('t-safety', afterNewDeal);

    // 5. Ring-buffer overflow (> 32 buffered DELTAs within <15s) -> full SNAPSHOT when lastSeenSeq fell off buffer
    const beforeBurstSeq = hub.lastSeq('t-safety'); // 5
    for (let i = 1; i <= MAX_REPLAY_BUFFER + 4; i++) {
      vi.advanceTimersByTime(50);
      hub.publish('t-safety', {
        stage: 'preflop',
        hand_number: 2,
        pot: 3 + i,
        current_player: i % 2 === 0 ? 'u-anchor' : 'u-hero',
        server_time_ms: Date.now(),
        players: basePlayers,
      });
    }
    expect(hub.replayBufferSize('t-safety')).toBe(MAX_REPLAY_BUFFER);

    const overflowedSub = makeSub('overflowed', 'u-hero');
    hub.subscribe('t-safety', overflowedSub, { lastSeenSeq: beforeBurstSeq });
    expect(overflowedSub.messages).toHaveLength(1);
    expect(overflowedSub.messages[0]?.type).toBe('SNAPSHOT');

    // Whereas a recent seq still inside the 32-entry window replays ONLY its missing DELTAs!
    const currentSeq = hub.lastSeq('t-safety');
    const insideWindowSub = makeSub('inside-window', 'u-hero');
    hub.subscribe('t-safety', insideWindowSub, { lastSeenSeq: currentSeq - 3 });
    expect(insideWindowSub.messages.map((m) => m.type)).toEqual(['DELTA', 'DELTA', 'DELTA']);
  });

  it('clears the replay ring buffer and leaves 0 bytes in memory on evictRoom() and dropTable()', () => {
    const hub = new TableStateHub();
    const sub = makeSub('s-evict', 'u-1');
    hub.declareAnonymous('t-evict', true);
    hub.subscribe('t-evict', sub);

    hub.publish('t-evict', {
      is_anonymous: true,
      stage: 'preflop',
      hand_number: 1,
      pot: 10,
      server_time_ms: Date.now(),
      players: [{ user_id: 'u-1', seat: 1, stack: 100 }],
    });
    hub.publish('t-evict', {
      is_anonymous: true,
      stage: 'flop',
      hand_number: 1,
      pot: 25,
      server_time_ms: Date.now(),
      players: [{ user_id: 'u-1', seat: 1, stack: 85 }],
    });
    hub.emitEvent('t-evict', { type: 'all_in_runout_pending', hand_number: 1 });

    expect(hub.replayBufferSize('t-evict')).toBe(2);
    expect(hub.memoryStats().replayBufferEntries).toBe(2);

    // dropTable clears the ring buffer even while subscribers stay attached
    hub.dropTable('t-evict');
    expect(hub.replayBufferSize('t-evict')).toBe(0);
    expect(hub.memoryStats().replayBufferEntries).toBe(0);

    // Repopulate and run full evictRoom() teardown -> 0 rooms, 0 replayBufferEntries, 0 eventSeqs, 0 retainedTables, 0 aliasBooks
    hub.declareAnonymous('t-evict', true);
    hub.publish('t-evict', {
      is_anonymous: true,
      stage: 'preflop',
      hand_number: 2,
      pot: 10,
      server_time_ms: Date.now(),
      players: [{ user_id: 'u-1', seat: 1, stack: 100 }],
    });
    hub.publish('t-evict', {
      is_anonymous: true,
      stage: 'flop',
      hand_number: 2,
      pot: 20,
      server_time_ms: Date.now(),
      players: [{ user_id: 'u-1', seat: 1, stack: 90 }],
    });
    hub.emitEvent('t-evict', { type: 'all_in_runout_pending', hand_number: 2 });
    expect(hub.replayBufferSize('t-evict')).toBe(2);

    expect(hub.evictRoom('t-evict')).toBe(true);
    expect(hub.evictRoom('t-evict')).toBe(false);
    expect(hub.replayBufferSize('t-evict')).toBe(0);
    expect(hub.memoryStats()).toMatchObject({
      rooms: 0,
      emptyZombieRooms: 0,
      eventSeqs: 0,
      retainedTables: 0,
      replayBufferEntries: 0,
      aliasBooks: 0,
    });
  });
});
