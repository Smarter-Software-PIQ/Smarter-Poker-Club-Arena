import { describe, expect, it, vi } from 'vitest';
import { confirmedCashClosure } from '../e2e/support/cashObservationClosure';

describe('cash observation closure', () => {
  const error = new Error(
    'the connected table did not progress through a hand and automatically start the next: no live poker event for 45031ms after hand_complete for hand 63774582'
  );
  const last = { type: 'hand_complete', handNumber: 63774582, at: 1798579552459 };
  const row = { status: 'closed', current_players: 0, updated_at: '2026-12-29T21:25:54.287234Z' };
  it('recognizes the nine departures and closure in run 52602867327', async () => {
    expect(await confirmedCashClosure(error, last, 9, async () => row)).toBe(true);
  });
  it.each([
    null,
    { ...row, status: 'running' },
    { ...row, current_players: 1 },
    { ...row, updated_at: 'invalid' },
    { ...row, updated_at: new Date(last.at - 1).toISOString() },
    { ...row, updated_at: new Date(last.at + 45032).toISOString() },
  ])('keeps the failure for conflicting or missing evidence %j', async (value) => {
    expect(await confirmedCashClosure(error, last, 9, async () => value)).toBe(false);
  });
  it('preserves the original failure when the service is unavailable', async () => {
    expect(
      await confirmedCashClosure(error, last, 9, async () => {
        throw Error('offline');
      })
    ).toBe(false);
  });
  it('excludes other hands, reconnect failures, missing departures and silence mid-hand', async () => {
    const read = vi.fn(async () => row);
    expect(await confirmedCashClosure(error, last, 0, read)).toBe(false);
    expect(await confirmedCashClosure(error, undefined, 9, read)).toBe(false);
    expect(await confirmedCashClosure(error, { ...last, type: 'turn_change' }, 9, read)).toBe(
      false
    );
    expect(await confirmedCashClosure(error, { ...last, handNumber: 1 }, 9, read)).toBe(false);
    expect(await confirmedCashClosure(new Error('connection banner'), last, 9, read)).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });
});
