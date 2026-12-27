import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ADD_ON_HEADS_UP_DELAY_MS,
  addOnHeadsUpText,
  forgetAddOnHeadsUps,
  useAddOnHeadsUp,
} from '../../src/hooks/useAddOnHeadsUp';
import { formatPopupText } from '../../src/utils/popupStyle';
import { tournamentAddOnBreakIsNext } from '../../src/utils/tournamentAddOnBoundary';

const row = {
  status: 'RUNNING',
  current_level: 11,
  late_reg_levels: 12,
  add_on_available: true,
  addon_from_start: false,
  addon_period_triggered: false,
  prize_pool_finalized: false,
};
const offer = { tournamentId: 'mystery', cost: 100, chips: 30_000 };

describe('the add-on break is next only in the level before entry closes', () => {
  it('says so in the last level and in no other', () => {
    const levels = Array.from({ length: 16 }, (_, level) => level).filter((current_level) =>
      tournamentAddOnBreakIsNext({ ...row, current_level })
    );
    expect(levels).toEqual([11]);
    expect(tournamentAddOnBreakIsNext({ ...row, late_reg_levels: null, rebuy_levels: 12 })).toBe(
      true
    );
  });

  it.each([
    ['no add-on', { add_on_available: false }],
    ['the break already opened', { addon_period_triggered: true }],
    ['the pool is final', { prize_pool_finalized: true }],
    ['the add-on is sold from the start', { addon_from_start: true }],
    ['not running', { status: 'REGISTERING' }],
    ['entry closes on a clock, not a level', { late_reg_levels: 0, current_level: -1 }],
    ['the level is unknown', { current_level: null }],
  ])('not when %s', (_why, change) => {
    expect(tournamentAddOnBreakIsNext({ ...row, ...change })).toBe(false);
  });
});

describe('what the player reads', () => {
  const say = (balance: number | null, automatic = false) =>
    addOnHeadsUpText({ cost: 100, chips: 30_000, balance, units: 'Chips', automatic });
  it('names the price, the chips and where the player stands', () => {
    const start = 'Add-On Break After This Level: 100 Chips Adds 30,000 To Your Stack.';
    expect(say(null)).toBe(start);
    expect(say(250)).toBe(start + ' You Have 250.');
    expect(say(100)).toBe(start + ' You Have 100.');
    expect(say(60.5)).toBe(start + ' You Have 60.5 And Need 39.5 More.');
    expect(say(250, true)).toBe(start + ' Your Auto Add-On Is On.');
    // A switched-on auto add-on does not hide that the chips are missing.
    expect(say(0, true)).toBe(start + ' You Have 0 And Need 100 More.');
  });
  it('is already in the house style, so the popup layer changes nothing', () => {
    for (const text of [say(null), say(250), say(60.5), say(250, true)])
      expect(formatPopupText(text)).toBe(text);
  });
});

describe('it is said once, to a seated player, out of the hand', () => {
  const base = {
    tournamentId: 'mystery',
    seated: true,
    quiet: true,
    alreadyOwned: false,
    balance: 60 as number | null,
    units: 'Chips',
    automatic: false,
  };
  const page = (first: Partial<typeof base> = {}) => {
    const show = vi.fn();
    const refreshBalance = vi.fn();
    const view = renderHook(
      (p: Partial<typeof base>) => useAddOnHeadsUp({ ...base, ...p, show, refreshBalance }),
      { initialProps: first }
    );
    const tell = () => act(() => view.result.current(offer));
    const wait = () => act(() => vi.advanceTimersByTime(ADD_ON_HEADS_UP_DELAY_MS));
    return { ...view, show, refreshBalance, tell, wait };
  };
  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
    forgetAddOnHeadsUps();
  });
  afterEach(() => vi.useRealTimers());

  it('reads the balance afresh and uses the figure that came back', () => {
    const p = page();
    p.tell();
    expect(p.refreshBalance).toHaveBeenCalledOnce();
    expect(p.show).not.toHaveBeenCalled();
    p.rerender({ balance: 400 });
    p.wait();
    expect(p.show).toHaveBeenCalledOnce();
    expect(p.show.mock.calls[0][0]).toContain('You Have 400.');
  });

  it('waits for the hand to end', () => {
    const p = page({ quiet: false });
    p.tell();
    p.wait();
    expect(p.show).not.toHaveBeenCalled();
    p.rerender({ quiet: true });
    // Dealt back in before it is shown: wait again.
    p.rerender({ quiet: false });
    p.wait();
    expect(p.show).not.toHaveBeenCalled();
    p.rerender({ quiet: true });
    p.wait();
    expect(p.show).toHaveBeenCalledOnce();
  });

  it('never repeats: not on later reads, not after a reload', () => {
    const p = page();
    for (let read = 0; read < 5; read++) {
      p.tell();
      p.wait();
    }
    expect(p.show).toHaveBeenCalledOnce();
    p.unmount();
    forgetAddOnHeadsUps(); // the page's memory is gone, the tab's is not
    const again = page();
    again.tell();
    again.wait();
    expect(again.show).not.toHaveBeenCalled();
  });

  it.each([
    ['an observer', { seated: false }],
    ['somebody who already has it', { alreadyOwned: true }],
    ['a table that has moved to another event', { tournamentId: 'another' }],
  ])('says nothing to %s', (_who, change) => {
    const p = page(change);
    p.tell();
    p.wait();
    expect(p.show).not.toHaveBeenCalled();
  });

  it('still speaks where the browser refuses storage', () => {
    const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const p = page();
    p.tell();
    p.wait();
    p.tell();
    p.wait();
    expect(p.show).toHaveBeenCalledOnce();
    blocked.mockRestore();
    read.mockRestore();
  });
});
