import { afterEach, describe, expect, it, vi } from 'vitest';
import { beginCashierFormTiming, recordCashierFormReady } from '../../src/lib/cashierFormTiming';

describe('Cashier form timing', () => {
  afterEach(() => vi.unstubAllGlobals());

  function fixture(retainedEntries = 0) {
    const timeline = {
      now: vi.fn().mockReturnValueOnce(120).mockReturnValue(145),
      getEntriesByName: vi.fn().mockReturnValue(Array(retainedEntries).fill({})),
      clearMeasures: vi.fn(),
      measure: vi.fn(),
    };
    vi.stubGlobal('performance', timeline);
    return timeline;
  }

  it('measures the committed matching action and keeps only its category as detail', () => {
    const timeline = fixture();
    const sample = beginCashierFormTiming('send');
    expect(sample).not.toBeNull();
    recordCashierFormReady(sample!, 'ticket');
    expect(timeline.measure).not.toHaveBeenCalled();
    recordCashierFormReady(sample!, 'send');
    expect(timeline.measure).toHaveBeenCalledExactlyOnceWith('cashier_form_ready', {
      start: 120,
      end: 145,
      detail: { action: 'send' },
    });
    expect(timeline.clearMeasures).not.toHaveBeenCalled();
  });

  it('bounds only its own entries and ignores browser timing errors', () => {
    const timeline = fixture(64);
    const sample = beginCashierFormTiming('claim');
    timeline.measure.mockImplementation(() => {
      throw new Error('Unsupported measure options');
    });
    expect(() => recordCashierFormReady(sample!, 'claim')).not.toThrow();
    expect(timeline.clearMeasures).toHaveBeenCalledExactlyOnceWith('cashier_form_ready');
  });

  it('treats an unavailable browser timer as an absent measurement', () => {
    vi.stubGlobal('performance', undefined);
    expect(beginCashierFormTiming('diamonds')).toBeNull();
    expect(() =>
      recordCashierFormReady({ action: 'diamonds', startedAt: 0 }, 'diamonds')
    ).not.toThrow();
  });
});
