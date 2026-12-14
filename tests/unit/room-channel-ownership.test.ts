import { afterEach, expect, it, vi } from 'vitest';
vi.mock('../../src/lib/supabase', () => ({ supabase: {} }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
import { roomService } from '../../src/services/RoomService';
import type { RealtimeChannel } from '@supabase/supabase-js';
function channel(userId: string) {
  const callbacks = new Map<string, (payload: any) => void>();
  const c = {
    on: vi.fn((kind, filter, callback) => {
      callbacks.set(kind + ':' + filter.event, callback);
      return c;
    }),
    presenceState: () => ({ [userId]: [{ userId, username: userId }] }),
    emit: (kind: string, event: string, payload = {}) =>
      callbacks.get(kind + ':' + event)?.(payload),
    send: vi.fn().mockResolvedValue('ok'),
  };
  return c;
}
const table = 'ownership-test';
afterEach(async () => {
  await roomService.leaveRoom(table);
});
it('rejects every obsolete channel event after a reconnect', () => {
  const old = channel('old'),
    current = channel('current'),
    receive = vi.fn();
  roomService.onMessage(table, receive);
  roomService.prepareChannel(table, old as unknown as RealtimeChannel);
  roomService.registerChannel(table, old as unknown as RealtimeChannel);
  roomService.prepareChannel(table, current as unknown as RealtimeChannel);
  roomService.registerChannel(table, current as unknown as RealtimeChannel);
  current.emit('presence', 'sync');
  receive.mockClear();
  old.emit('broadcast', 'game_event', { payload: { type: 'CHAT' } });
  old.emit('presence', 'sync');
  old.emit('presence', 'join', { key: 'old', newPresences: [] });
  old.emit('presence', 'leave', { key: 'old', leftPresences: [] });
  expect(receive).not.toHaveBeenCalled();
  expect(roomService.getPresence(table).map((p) => p.userId)).toEqual(['current']);
  current.emit('broadcast', 'game_event', { payload: { type: 'CHAT' } });
  expect(receive).toHaveBeenCalledOnce();
});
it('does not repopulate presence or deliver to new handlers after leaving', async () => {
  const old = channel('old');
  roomService.prepareChannel(table, old as unknown as RealtimeChannel);
  roomService.registerChannel(table, old as unknown as RealtimeChannel);
  await roomService.leaveRoom(table);
  const receive = vi.fn();
  roomService.onMessage(table, receive);
  old.emit('presence', 'sync');
  old.emit('broadcast', 'game_event', { payload: { type: 'CHAT' } });
  expect(roomService.getPresence(table)).toEqual([]);
  expect(receive).not.toHaveBeenCalled();
});
it('registering the same channel twice installs one listener set', () => {
  const c = channel('current');
  roomService.prepareChannel(table, c as unknown as RealtimeChannel);
  roomService.registerChannel(table, c as unknown as RealtimeChannel);
  roomService.registerChannel(table, c as unknown as RealtimeChannel);
  expect(c.on).toHaveBeenCalledTimes(4);
});

it('never treats viewer presence replay or refresh as audible seat events', async () => {
  const { readFileSync } = await import('node:fs');
  const page = readFileSync('src/pages/TablePage.tsx', 'utf8');
  const room = page.slice(
    page.indexOf('const unsubscribe = roomService.onMessage'),
    page.indexOf("case 'CHAT':", page.indexOf('const unsubscribe = roomService.onMessage'))
  );
  expect(room).toContain('roomService.onMessage');
  expect(room).not.toMatch(/playSeatTaken|playPlayerLeft/);
  const seats = page.slice(
    page.indexOf("case 'SEAT_TAKEN':"),
    page.indexOf('const reason = d?.reason;', page.indexOf("case 'SEAT_LEFT':"))
  );
  expect(seats).toContain('!evt.data.replayed');
  expect(seats).toContain('viewer.id === userId');
  expect(seats).toContain('evt.data.user_id !== userId');
  expect(seats).toContain('ambientSoundsAllowedRef.current');
  expect(seats).toContain('soundService.playSeatTaken()');
  expect(seats).toContain('soundService.playPlayerLeft()');
});

// Exercise the real scheduler with a clock and two independent foreground windows.
it('does not carry delayed deal sounds across active tables or replacement hands', async () => {
  const { readFileSync } = await import('node:fs');
  const ts = await import('typescript');
  const page = readFileSync('src/pages/TablePage.tsx', 'utf8');
  const marker = 'const scheduleDealPresentation = useCallback(';
  const start = page.indexOf(marker) + marker.length;
  const end = page.indexOf(',\n    [beginDealHold]', start);
  expect(end).toBeGreaterThan(start);
  const code = ts.transpileModule('const schedule = ' + page.slice(start, end), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const allowed = { current: true };
  const playShuffle = vi.fn(),
    playNewHand = vi.fn();
  const deps = {
    dealSoundsAllowedRef: allowed,
    soundService: { isEnabled: () => true, playShuffle, playNewHand },
    HAND_COMPLETION: { BUTTON_TO_DEAL_MS: 100 },
    getAnimationSpeed: () => 1,
    pendingLightningArrivalMsRef: { current: 0 },
    lightningRoomRef: { current: null },
    lastDealPresentationHandRef: { current: 0 },
    unpresentedHandTransitionRef: { current: null },
    dealPresentationHandRef: { current: 0 },
    dealStartTimerRef: { current: null },
    seatDealTimerRef: { current: null },
    newHandSoundTimerRef: { current: null },
    beginDealHold: vi.fn(),
    observeDealPresentationTiming: vi.fn(),
    setDealAnimationKey: vi.fn(),
    setIsSeatDealing: vi.fn(),
  };
  const schedule = new Function(...Object.keys(deps), code + '\nreturn schedule;')(
    ...Object.values(deps)
  );
  vi.useFakeTimers();
  try {
    schedule(1);
    allowed.current = false;
    vi.advanceTimersByTime(500);
    expect(playShuffle).not.toHaveBeenCalled();
    allowed.current = true;
    schedule(2);
    vi.advanceTimersByTime(100);
    expect(playShuffle).toHaveBeenCalledOnce();
    allowed.current = false;
    vi.advanceTimersByTime(300);
    expect(playNewHand).not.toHaveBeenCalled();
    allowed.current = true;
    schedule(3);
    vi.advanceTimersByTime(150);
    schedule(4);
    vi.advanceTimersByTime(500);
    expect(playNewHand).toHaveBeenCalledOnce();
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});
