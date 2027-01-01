import { describe, expect, it } from 'vitest';
import { COMPILED_RUNTIME_SETTINGS } from '../engine/runtimeSettings/snapshot.js';
import {
  FREE_ENTRY_FIELD_MAX_SETTING,
  FREE_ENTRY_FIELD_MIN_SETTING,
  GUARANTEE_COUNTS_REBUY_ENTRIES_SETTING,
  HORSE_FIELD_COMPILED,
  guaranteeCountsEveryPaidEntry,
  horseFieldSettingsFrom,
} from './horseFieldFitsTheGuarantee.js';
import {
  FREE_ENTRY_FIELD_MAX,
  FREE_ENTRY_FIELD_MIN,
  mttPrestartPlan,
} from './mttHorseArrivalPlan.js';

const published = (values: Record<string, number>) =>
  horseFieldSettingsFrom({ values: { ...COMPILED_RUNTIME_SETTINGS.values, ...values } });

/** The Nightly 35K as its row reads: paid, guaranteed, rebuys sold, not a bounty. */
const nightly = {
  format_contract: 'mtt-v2',
  tournament_type: 'MTT',
  variant: 'freezeout',
  max_players: null,
  guaranteed_prize: 35000,
  buy_in_amount: 31.5,
  buy_in_fee: 3.5,
  is_rebuy: true,
  is_bounty: false,
  is_pko: false,
  is_mystery_bounty: false,
};
const mystery = { ...nightly, variant: 'mystery_bounty', is_bounty: true, is_mystery_bounty: true };

describe('the Horse field fits the guarantee', () => {
  it('with nothing published it is the engine as it was: bounty events only, 400 to 600 free', () => {
    for (const snapshot of [undefined, null, {}, COMPILED_RUNTIME_SETTINGS]) {
      expect(horseFieldSettingsFrom(snapshot)).toEqual(HORSE_FIELD_COMPILED);
    }
    expect(HORSE_FIELD_COMPILED.freeEntryField).toEqual({
      min: FREE_ENTRY_FIELD_MIN,
      max: FREE_ENTRY_FIELD_MAX,
    });
    expect(guaranteeCountsEveryPaidEntry(HORSE_FIELD_COMPILED, mystery)).toBe(true);
    expect(guaranteeCountsEveryPaidEntry(HORSE_FIELD_COMPILED, nightly)).toBe(false);
  });

  it('switched on, every paid guaranteed MTT that sells rebuys counts every paid entry', () => {
    const on = published({ [GUARANTEE_COUNTS_REBUY_ENTRIES_SETTING]: 1 });
    expect(on.guaranteeCountsRebuyEntries).toBe(true);
    expect(guaranteeCountsEveryPaidEntry(on, nightly)).toBe(true);
    expect(guaranteeCountsEveryPaidEntry(on, mystery)).toBe(true);
  });

  it('never widens to a freezeout, a free event, an event with no guarantee or a row read without its rebuy column', () => {
    const on = published({ [GUARANTEE_COUNTS_REBUY_ENTRIES_SETTING]: 1 });
    expect(guaranteeCountsEveryPaidEntry(on, { ...nightly, is_rebuy: false })).toBe(false);
    expect(guaranteeCountsEveryPaidEntry(on, { ...nightly, is_rebuy: undefined })).toBe(false);
    expect(guaranteeCountsEveryPaidEntry(on, { ...nightly, guaranteed_prize: 0 })).toBe(false);
    expect(guaranteeCountsEveryPaidEntry(on, { ...nightly, buy_in_amount: 0 })).toBe(false);
    expect(guaranteeCountsEveryPaidEntry(on, { ...nightly, free_buy: true })).toBe(false);
    expect(guaranteeCountsEveryPaidEntry(on, { ...nightly, format_contract: 'sng-v1' })).toBe(
      false
    );
  });

  it('reads a published free field and refuses one it cannot trust', () => {
    expect(
      published({ [FREE_ENTRY_FIELD_MIN_SETTING]: 150, [FREE_ENTRY_FIELD_MAX_SETTING]: 250 })
        .freeEntryField
    ).toEqual({ min: 150, max: 250 });
    for (const bad of [
      { [FREE_ENTRY_FIELD_MIN_SETTING]: 300, [FREE_ENTRY_FIELD_MAX_SETTING]: 200 },
      { [FREE_ENTRY_FIELD_MIN_SETTING]: 5, [FREE_ENTRY_FIELD_MAX_SETTING]: 250 },
      { [FREE_ENTRY_FIELD_MIN_SETTING]: 150, [FREE_ENTRY_FIELD_MAX_SETTING]: 900 },
      { [FREE_ENTRY_FIELD_MIN_SETTING]: 150.5, [FREE_ENTRY_FIELD_MAX_SETTING]: 250 },
    ]) {
      expect(published(bad).freeEntryField).toEqual(HORSE_FIELD_COMPILED.freeEntryField);
    }
  });

  it('the opening field of a free event is drawn inside the published range, the same draw every time', () => {
    const ids = Array.from(
      { length: 200 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
    );
    for (const id of ids) {
      const before = mttPrestartPlan(0, null, id, true);
      expect(before).toBeGreaterThanOrEqual(FREE_ENTRY_FIELD_MIN);
      expect(before).toBeLessThanOrEqual(FREE_ENTRY_FIELD_MAX);
      expect(mttPrestartPlan(0, null, id, true, HORSE_FIELD_COMPILED.freeEntryField)).toBe(before);
      const small = mttPrestartPlan(0, null, id, true, { min: 150, max: 250 });
      expect(small).toBeGreaterThanOrEqual(150);
      expect(small).toBeLessThanOrEqual(250);
      expect(mttPrestartPlan(0, null, id, true, { min: 150, max: 250 })).toBe(small);
      // An unreadable range is the November 8 range, never a guess.
      expect(mttPrestartPlan(0, null, id, true, { min: 250, max: 150 })).toBe(before);
      // A paid event never reads it.
      expect(mttPrestartPlan(0, null, id, false, { min: 150, max: 250 })).toBe(
        mttPrestartPlan(0, null, id, false)
      );
    }
  });
});
