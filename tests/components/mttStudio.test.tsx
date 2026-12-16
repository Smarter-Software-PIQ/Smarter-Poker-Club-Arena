import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import * as clubs from '../../src/utils/clubIdResolver';
import * as service from '../../src/services/mttBranding';
import { MttBrandingStudio } from '../../src/components/tournament/MttBrandingStudio';
import { studioEvent, studioIssues } from '../../src/components/tournament/mttStudioInspection';
import {
  MttExport,
  publicSchedule,
  promoLines,
  renderPromo,
  renderSchedule,
} from '../../src/components/tournament/MttExport';
import { MttArtworkEditButton } from '../../src/components/tournament/MttArtworkEditor';
vi.mock('../../src/services/mttBrandingPolicy', () => ({
  brandingPolicy: async () => ({
    version: '0',
    defaultVersion: '1',
    hasDefault: true,
    canEdit: true,
    locked: false,
    editors: null,
    owner: false,
    staff: [],
    history: [],
  }),
}));
const clubId = '11111111-1111-4111-8111-111111111111';
const row: service.BrandingItem = {
  kind: 'event',
  id: 'first',
  name: 'Nightly 35K',
  art: { theme: 'nightly' },
  version: '1',
  scheduleId: 'sched',
  startTime: '2026-12-16T19:00:00',
  status: 'REGISTERING',
  isPrivate: false,
  guaranteedPrize: 50000,
  buyInAmount: 31.5,
  buyInFee: 3.5,
};
const event = studioEvent(row, clubId);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
async function open() {
  vi.spyOn(clubs, 'resolveClubUUID').mockResolvedValue(clubId);
  const load = vi.spyOn(service, 'loadBranding').mockResolvedValue({
    history: [],
    items: [
      row,
      {
        ...row,
        kind: 'schedule',
        active: true,
        id: 'sched',
        daysOfWeek: [3],
        wallTimes: ['19:00'],
      },
      { ...row, kind: 'default', id: 'default', name: 'Club Default', art: { theme: 'major' } },
    ],
  });
  const onSaved = vi.fn();
  render(<MttBrandingStudio clubId={clubId} unionId={clubId} onSaved={onSaved} />);
  expect(load).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Tournament Branding Studio'));
  await screen.findByText('Club Default');
  // Library data renders before scoped write access has been checked.
  await screen.findByText('Default Unlocked. Schedule Artwork Can Override The Default.');
  expect(load).toHaveBeenCalledWith({ clubId, unionId: clubId });
  return { load, onSaved };
}
it('previews a default and saves only selected records before refreshing the parent', async () => {
  const apply = vi.spyOn(service, 'applyBranding').mockResolvedValue();
  const { load, onSaved } = await open();
  fireEvent.click(screen.getByText('Edit This Event'));
  fireEvent.click(screen.getByText('Club Default'));
  expect(apply).not.toHaveBeenCalled();
  const submit = screen.getByText('Apply Artwork To 1 Selected') as HTMLButtonElement;
  expect(submit.disabled).toBe(false);
  fireEvent.click(submit);
  await screen.findByText('Saved And Reloaded.');
  expect(apply).toHaveBeenCalledWith({ clubId, unionId: clubId }, [row], { theme: 'major' });
  expect(load).toHaveBeenCalledTimes(2);
  expect(onSaved).toHaveBeenCalledTimes(1);
});
it('closes stale bulk controls without replaying an uncertain save', async () => {
  const apply = vi.spyOn(service, 'applyBranding').mockRejectedValue(new Error('stale'));
  const { onSaved } = await open();
  fireEvent.click(screen.getByText('Edit This Event'));
  fireEvent.click(screen.getByText('This And Future (2)'));
  const submit = screen.getByText('Apply Artwork To 2 Selected') as HTMLButtonElement;
  expect(submit.disabled).toBe(false);
  fireEvent.click(submit);
  await screen.findByText('Save Unverified. Reload Before Trying Again.');
  expect(screen.queryByText('Edit This Event')).toBeNull();
  expect(apply).toHaveBeenCalledTimes(1);
  expect(onSaved).not.toHaveBeenCalled();
});
it('warns about conflicting amounts and duplicate slots', () => {
  expect(studioIssues([row, { ...row, id: 'second' }]).get('event:first')).toEqual(
    expect.arrayContaining(['Check Title Amount', 'Same Name And Time', 'Shared Image'])
  );
  expect(promoLines(event).join(' ')).toMatch(/50,000 Guaranteed.*35 Entry/);
  expect(promoLines({ ...event, arena: null }).join(' ')).toContain('35 Chip Entry');
});
it('filters by local calendar boundaries and fails closed on private, cancelled or unknown visibility', async () => {
  const later = { ...event, start_time: '2026-12-17T00:00:00' };
  const excluded = [
    { ...event, is_private: true },
    { ...event, is_private: undefined },
    { ...event, password_required: true },
    { ...event, status: 'CANCELLED' },
  ];
  const events = [later, ...excluded, event, { ...event, start_time: '2026-12-23T00:00:00' }];
  expect(publicSchedule(events, '2026-12-16', 1)).toEqual([event]);
  expect(publicSchedule(events, '2026-12-16', 7)).toEqual([event, later]);
  for (const item of excluded) {
    expect(render(<MttExport tournament={item} />).container.childElementCount).toBe(0);
    await expect(renderPromo(item, 'Story')).rejects.toThrow('Public Events Only');
    await expect(renderSchedule([item], 7, 0)).rejects.toThrow('No Public Events');
  }
});
it('preserves a draft while blocking a stale save after a bulk edit', async () => {
  const { container, rerender } = render(<MttArtworkEditButton tournament={event} />);
  fireEvent.click(container.querySelector('summary')!);
  fireEvent.click(await screen.findByRole('button', { name: 'Royal lion' }));
  rerender(<MttArtworkEditButton tournament={{ ...event, mtt_artwork: { theme: 'shark' } }} />);
  expect((screen.getByText('Save Artwork') as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByText('Discard'));
  expect(screen.queryByText('Save Artwork')).toBeNull();
});

import { ownWinnerName } from '../../src/components/tournament/MttExport';
it('only offers a named graphic to the sole public event winner after settlement', () => {
  const e = { ...event, status: 'COMPLETED', prize_pool_finalized: true };
  const winner = { user_id: 'player', username: 'Ace', position: 1, status: 'winner' };
  expect(ownWinnerName(e, [winner], 'player')).toBe('Ace');
  for (const patch of [
    { is_private: true },
    { is_private: undefined },
    { password_required: true },
    { status: 'RUNNING' },
    { prize_pool_finalized: false },
    { satellite_target_id: 'other' },
  ])
    expect(ownWinnerName({ ...e, ...patch }, [winner], 'player')).toBeUndefined();
  expect(ownWinnerName(e, [winner], 'other')).toBeUndefined();
  expect(ownWinnerName(e, [winner, { ...winner, user_id: 'tie' }], 'player')).toBeUndefined();
  expect(ownWinnerName(e, [{ ...winner, position: 2 }], 'player')).toBeUndefined();
  expect(ownWinnerName(e, [{ ...winner, status: 'playing' }], 'player')).toBeUndefined();
});

it('keeps the title legible independently of the rim and exports a winner name only on results', async () => {
  const lines: { value: string; color: unknown }[] = [];
  const ctx = {
    fillStyle: null,
    createLinearGradient: () => ({ addColorStop: vi.fn() }),
    drawImage: vi.fn(),
    strokeRect: vi.fn(),
    fillRect: vi.fn(),
    measureText: () => ({ width: 100 }),
    strokeText: vi.fn(),
    fillText(value: string) {
      lines.push({ value, color: this.fillStyle });
    },
  };
  vi.stubGlobal(
    'Image',
    class {
      width = 800;
      height = 400;
      decode = async () => {};
    }
  );
  try {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      ctx as unknown as CanvasRenderingContext2D
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png,preview');
    await renderPromo(event, 'Square Post', 'Winner Name');
    expect(lines[1].color).toBe('#f4f9ff');
    expect(ctx.strokeText).toHaveBeenCalled();
    expect(lines.some((l) => l.value.includes('Winner Name'))).toBe(false);
    await renderPromo({ ...event, status: 'COMPLETED' }, 'Results', 'Winner Name');
    expect(lines.filter((l) => l.value.includes('Winner Name'))).toHaveLength(1);
  } finally {
    vi.unstubAllGlobals();
  }
});
