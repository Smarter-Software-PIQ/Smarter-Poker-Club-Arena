import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { paceWalletPushes, WALLET_PUSH_EVERY_MS } from '../../src/lib/walletPushPace';

/**
 * One club owner's wallet moves with nearly every hand. Each push was announced to every tab by
 * every tab, and each announcement re-read his balances: 18 requests a second (2026-12-26).
 */
let shown: DocumentVisibilityState = 'visible';
const show = (state: DocumentVisibilityState) => {
  shown = state;
  document.dispatchEvent(new Event('visibilitychange'));
};
beforeEach(() => {
  vi.useFakeTimers();
  shown = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => shown);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('tells the first push at once, a minute of constant pushes 13 times, and never loses the last', () => {
  const told = vi.fn();
  const pace = paceWalletPushes(told);
  pace.push();
  expect(told).toHaveBeenCalledTimes(1);
  for (let i = 0; i < 240; i += 1) {
    vi.advanceTimersByTime(250);
    pace.push();
  }
  expect(told).toHaveBeenCalledTimes(1 + 60_000 / WALLET_PUSH_EVERY_MS);
  const before = told.mock.calls.length;
  vi.advanceTimersByTime(WALLET_PUSH_EVERY_MS);
  expect(told).toHaveBeenCalledTimes(before + 1);
  vi.advanceTimersByTime(60_000);
  expect(told).toHaveBeenCalledTimes(before + 1);
  pace.stop();
});

it('a hidden tab is told once, when it is shown', () => {
  const told = vi.fn();
  const pace = paceWalletPushes(told);
  show('hidden');
  for (let i = 0; i < 100; i += 1) {
    pace.push();
    vi.advanceTimersByTime(1_000);
  }
  expect(told).not.toHaveBeenCalled();
  show('visible');
  expect(told).toHaveBeenCalledTimes(1);
  pace.stop();
  pace.push();
  show('visible');
});

it('a stopped tab is told nothing more', () => {
  const told = vi.fn();
  const pace = paceWalletPushes(told);
  pace.push();
  pace.push();
  pace.stop();
  vi.advanceTimersByTime(60_000);
  expect(told).toHaveBeenCalledTimes(1);
});

it('a pushed balance is announced inside its own tab only, and never logged', () => {
  const sync = readFileSync('src/hooks/useProfileAccountSync.ts', 'utf8');
  expect(sync.match(/profile-account-direct/g)).toHaveLength(1);
  expect(sync).toContain(
    "masterBus.emit('BALANCE_UPDATED', { source: 'profile-account-direct', userId }, true);"
  );
  const logger = readFileSync('src/services/BusEventLogger.ts', 'utf8');
  expect(/CRITICAL_EVENTS: BusEventType\[\] = \[([^\]]*)\]/.exec(logger)![1]).not.toContain(
    'BALANCE_UPDATED'
  );
});
