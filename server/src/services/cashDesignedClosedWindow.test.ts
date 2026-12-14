import { beforeEach, describe, expect, it } from 'vitest';
import {
  CASH_CLOSED_WINDOW_READ_FRESH_MS,
  CASH_CLOSED_WINDOW_REOPEN_GRACE_MS,
  classifyDesignedCashRange,
  designedCashClosedNow,
  designedCashClosedWindowGauge,
  noteDesignedCashRange,
  resetDesignedCashClosedWindow,
} from './cashDesignedClosedWindow.js';

beforeEach(() => resetDesignedCashClosedWindow());

describe('classifyDesignedCashRange (owner order 2026-12-10)', () => {
  it('closed only for a good row with table_cap 0 and target_min 0', () => {
    expect(
      classifyDesignedCashRange([{ local_hour: 4, target_min: 0, table_cap: 0 }], null)
    ).toEqual({ status: 'closed' });
    expect(classifyDesignedCashRange({ target_min: 0, table_cap: 0 }, null).status).toBe('closed');
  });

  it('open rows carry their numbers', () => {
    expect(classifyDesignedCashRange([{ target_min: 1, table_cap: 2 }], null)).toEqual({
      status: 'open',
      targetMin: 1,
      tableCap: 2,
    });
  });

  it('an error, a throw-shaped answer, a missing row or a malformed row is unknown, never closed', () => {
    const closedRow = [{ target_min: 0, table_cap: 0 }];
    expect(classifyDesignedCashRange(closedRow, { message: 'x' }).status).toBe('unknown');
    expect(classifyDesignedCashRange(null, null).status).toBe('unknown');
    expect(classifyDesignedCashRange([], null).status).toBe('unknown');
    expect(classifyDesignedCashRange([{ table_cap: 0 }], null).status).toBe('unknown');
    expect(classifyDesignedCashRange([{ target_min: 0, table_cap: null }], null).status).toBe(
      'unknown'
    );
    expect(classifyDesignedCashRange([{ target_min: 0, table_cap: 'x' }], null).status).toBe(
      'unknown'
    );
    expect(classifyDesignedCashRange([{ target_min: 1, table_cap: 0 }], null).status).toBe(
      'unknown'
    );
    expect(classifyDesignedCashRange([{ target_min: 0, table_cap: -1 }], null).status).toBe(
      'unknown'
    );
    expect(classifyDesignedCashRange([{ target_min: 0, table_cap: 0.5 }], null).status).toBe(
      'unknown'
    );
  });
});

describe('poker_cash_designed_closed_window', () => {
  it('is 1 only from a fresh closed read, 0 when stale, unknown or open', () => {
    const t0 = 1_000_000;
    expect(designedCashClosedWindowGauge(t0)).toBe(0);
    noteDesignedCashRange({ status: 'closed' }, t0);
    expect(designedCashClosedNow(t0)).toBe(true);
    expect(designedCashClosedWindowGauge(t0 + CASH_CLOSED_WINDOW_READ_FRESH_MS)).toBe(1);
    expect(designedCashClosedWindowGauge(t0 + CASH_CLOSED_WINDOW_READ_FRESH_MS + 1)).toBe(0);
    noteDesignedCashRange({ status: 'unknown' }, t0 + 10);
    expect(designedCashClosedWindowGauge(t0 + 10)).toBe(0);
    noteDesignedCashRange({ status: 'open', targetMin: 1, tableCap: 2 }, t0 + 20);
    expect(designedCashClosedWindowGauge(t0 + 20)).toBe(0);
  });

  it('the reopen grace matches the 30m Prometheus look-back', () => {
    expect(CASH_CLOSED_WINDOW_REOPEN_GRACE_MS).toBe(30 * 60_000);
  });
});
