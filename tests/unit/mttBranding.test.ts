import { describe, it, vi, expect, beforeEach } from 'vitest';
import {
  loadBranding,
  applyBranding,
  saveDesign,
  brandingTargets,
  type BrandingItem,
} from '../../src/services/mttBranding';
const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc } }));
const scope = { clubId: 'club', unionId: 'union' };
const series: BrandingItem = {
  kind: 'schedule',
  id: 's',
  name: 'Weekly',
  art: {},
  version: '45',
  scheduleId: null,
  startTime: null,
};
const event: BrandingItem = {
  ...series,
  kind: 'event',
  id: 'e',
  scheduleId: 's',
  startTime: '2026-12-16T00:00:00Z',
};
const items = [
  series,
  event,
  { ...event, id: 'before', startTime: '2026-12-15T16:00:00-06:00' },
  { ...event, id: 'after', startTime: '2026-12-17T00:00:00Z' },
  { ...event, id: 'other', scheduleId: 'other' },
];
const art = { theme: 'nightly' };
function result(data: unknown, error: unknown = null) {
  return { abortSignal: async () => ({ data, error }) };
}
describe('MTT branding scope', () => {
  beforeEach(() => {
    rpc.mockReset();
  });
  it('includes only this occurrence or its matching series and later bookings', () => {
    expect(brandingTargets(items, event, 'event')).toEqual([event]);
    expect(brandingTargets(items, event, 'future').map((x) => x.id)).toEqual(['s', 'e', 'after']);
    expect(brandingTargets(items, event, 'series').map((x) => x.id)).toEqual([
      's',
      'e',
      'before',
      'after',
    ]);
    expect(brandingTargets(items, { ...event, startTime: null }, 'future')).toEqual([]);
    expect(brandingTargets([event], event, 'series')).toEqual([]);
  });
  it('projects only selected versions and demands proof for every item', async () => {
    rpc.mockReturnValue(result({ updated: 1 }));
    await expect(applyBranding(scope, [event, series], art)).rejects.toThrow(/verify/);
    expect(rpc).toHaveBeenCalledWith('manage_mtt_branding', {
      p_club: 'club',
      p_union: 'union',
      p_request: {
        action: 'apply',
        art,
        targets: [
          { kind: 'event', id: 'e', version: '45' },
          { kind: 'schedule', id: 's', version: '45' },
        ],
      },
    });
    await expect(applyBranding(scope, [event, event], art)).rejects.toThrow(/different/);
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it('uses standalone scope and never retries a refused save', async () => {
    rpc
      .mockReturnValueOnce(result({ items, history: [] }))
      .mockReturnValueOnce(result(null, { code: '42501' }));
    expect((await loadBranding({ clubId: 'club' })).items).toEqual(items);
    expect(rpc.mock.calls[0][1].p_union).toBeNull();
    await expect(saveDesign(scope, 'Default', art, { ...series, kind: 'default' })).rejects.toThrow(
      /management/
    );
    expect(rpc).toHaveBeenCalledTimes(2);
  });
});
