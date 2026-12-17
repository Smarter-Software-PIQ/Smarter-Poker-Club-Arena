import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, fireEvent, screen, within } from '@testing-library/react';
import * as clubs from '../../src/utils/clubIdResolver';
import * as service from '../../src/services/mttBranding';
import { MttBrandingStudio } from '../../src/components/tournament/MttBrandingStudio';
import {
  studioIssues,
  studioEvent,
  cardAssets,
} from '../../src/components/tournament/mttStudioInspection';
import {
  imageIssues,
  previewIssues,
  inspectImage,
} from '../../src/components/tournament/useStudioInspection';
import { MttArtwork } from '../../src/components/tournament/MttArtwork';

vi.mock('../../src/services/mttBrandingPolicy', () => ({
  brandingPolicy: async () => ({
    version: '0',
    defaultVersion: '0',
    hasDefault: false,
    canEdit: true,
    locked: false,
    editors: null,
    owner: false,
    staff: [],
    history: [],
  }),
}));
const club = '11111111-1111-4111-8111-111111111111';
const row: service.BrandingItem = {
  id: '1',
  kind: 'event',
  name: 'Nightly 50K',
  version: '9',
  gameType: 'NLH',
  scheduleId: 's',
  startTime: '2026-12-16T19:30:00Z',
  buyInAmount: 31.5,
  buyInFee: 3.5,
  guaranteedPrize: 50000,
  art: { theme: 'nightly' },
};
const flagged = (patch: Partial<service.BrandingItem>) =>
  studioIssues([{ ...row, ...patch }], club).get('event:1') ?? [];
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('compares explicit guaranteed and entry text to the actual terms, including the fee', () => {
  expect(flagged({ name: '35 Chip Buy-In 50,000 GTD' })).toEqual([]);
  expect(flagged({ name: 'PLO5 30 Chip Buy-In 60,000 GTD' })).toEqual(
    expect.arrayContaining([
      'Check Title Amount',
      'Check Advertised Buy-In',
      'Title And Game Differ',
    ])
  );
  expect(flagged({ name: 'Free Buy 35K' })).toContain('Check Advertised Buy-In');
  expect(flagged({ name: 'Nightly 35K', art: { includeGuarantee: true } })).not.toContain(
    'Check Title Amount'
  );
  expect(flagged({ buyInFee: null })).toContain('Check Entry And Fee');
  expect(studioEvent({ ...row, buyInFee: null }, club).buy_in_amount).toBeUndefined();
  expect(flagged({ name: 'Flight 3' })).toEqual([]);
  expect(flagged({ name: 'Supercalifragilisticexpialidocious' })).toContain(
    'Review Long Title On Mobile'
  );
});
it('detects duplicate instants and intersecting weekly rules without inventing schedule fees', () => {
  const series: service.BrandingItem = {
    ...row,
    id: 's',
    kind: 'schedule',
    active: true,
    buyInFee: null,
    daysOfWeek: [1, 3],
    wallTimes: ['19:00'],
    timeZone: 'America/Chicago',
  };
  const report = studioIssues(
    [
      row,
      { ...row, id: '2', name: ' NIGHTLY   50K ', startTime: '2026-12-16T13:30:00-06:00' },
      series,
      { ...series, id: 'other', daysOfWeek: [3, 4], wallTimes: ['12:30', '19:00:00'] },
      { ...series, id: 'bad', daysOfWeek: [91], wallTimes: ['24:61'], timeZone: 'Bogus' },
    ],
    club
  );
  for (const k of ['event:1', 'event:2', 'schedule:s', 'schedule:other'])
    expect(report.get(k)).toEqual(expect.arrayContaining(['Same Name And Time', 'Shared Image']));
  expect(report.get('schedule:s')).not.toContain('Check Entry And Fee');
  expect(report.get('schedule:bad')).toEqual(
    expect.arrayContaining(['Check Schedule Days', 'Check Schedule Times', 'Check Schedule Zone'])
  );
});
it('does not probe foreign URLs or silently count an automatic fallback as the intended asset', () => {
  const art = { imageUrl: 'https://foreign.invalid/pixel.png', logoUrl: 'javascript:void(0)' };
  expect(cardAssets({ ...row, art }, club).map((a) => a.src)).toEqual([null, null]);
  expect(flagged({ art })).toEqual([
    'Artwork Unavailable · Check Source',
    'Logo Unavailable · Check Source',
  ]);
  expect(flagged({ art: { theme: 'unlisted' } })).toContain('Unknown Theme · Fallback Shown');
  const featured = { ...row, art: { feature: 100 } };
  const { container } = render(
    <MttArtwork tournament={studioEvent(featured, club)} variant="card" />
  );
  const source = container.querySelector('.mtt-medallion img')?.getAttribute('src');
  expect(source).toBeTruthy();
  expect(cardAssets(featured, club)[1]).toEqual({ role: 'Medallion', src: source });
  expect(
    imageIssues('Artwork', { width: 120, height: 600, pixels: { soft: true, bright: true } })
  ).toEqual(
    expect.arrayContaining([
      'Artwork Low Resolution (120 × 600)',
      'Review Mobile Crop',
      'Low Detail · Check Sharpness',
      'Bright Background · Check Contrast',
    ])
  );
  expect(imageIssues('Artwork', { width: 508, height: 252 })).toEqual([
    'Contrast And Sharpness Unverified',
  ]);
});
it('compares the rendered preview against the scheduled title, price and guarantee', () => {
  const event = studioEvent(row, club);
  const { container } = render(<MttArtwork tournament={event} variant="card" />);
  const scene = container.querySelector<HTMLElement>('.mtt-scene')!;
  expect(previewIssues(scene, event)).toEqual([]);
  expect(
    previewIssues(scene, { ...event, name: 'New Title', guaranteed_prize: 60000, buy_in_fee: 8 })
  ).toEqual(
    expect.arrayContaining([
      'Outdated Preview Title',
      'Preview Guarantee Differs',
      'Preview Buy-In Differs',
    ])
  );
  const box = (x: number, y: number, w: number, h: number) => ({
    x,
    y,
    width: w,
    height: h,
    left: x,
    top: y,
    right: x + w,
    bottom: y + h,
    toJSON: () => ({}),
  });
  vi.spyOn(scene, 'getBoundingClientRect').mockReturnValue(box(0, 0, 320, 160));
  vi.spyOn(scene.querySelector('.mtt-scene-title')!, 'getBoundingClientRect').mockReturnValue(
    box(5, 10, 330, 24)
  );
  vi.spyOn(scene.querySelector('.mtt-scene-gtd')!, 'getBoundingClientRect').mockReturnValue(
    box(5, 15, 120, 24)
  );
  expect(previewIssues(scene, event)).toEqual([
    'Preview Overflows Frame',
    'Preview Elements Overlap',
  ]);
});
it('cancels image reads and counts timeouts separately from broken images', async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const first = inspectImage('/pending.webp', controller.signal);
  controller.abort();
  expect(await first).toBe('timeout');
  const timeout = inspectImage('/slow.webp', new AbortController().signal);
  await vi.advanceTimersByTimeAsync(12000);
  expect(await timeout).toBe('timeout');
  expect(imageIssues('Artwork', 'timeout')).toEqual(['Artwork Load Unverified']);
});
it('inspects a shared URL once, flags both affected cards and discards results on a club change', async () => {
  const load = vi.fn();
  vi.stubGlobal(
    'Image',
    class {
      referrerPolicy = '';
      onerror?: (() => void) | null;
      set src(value: string) {
        load(value);
        queueMicrotask(() => this.onerror?.());
      }
    }
  );
  vi.spyOn(clubs, 'resolveClubUUID').mockResolvedValue(club);
  vi.spyOn(service, 'loadBranding').mockResolvedValue({
    items: [row, { ...row, id: '2' }],
    history: [],
  });
  const { rerender } = render(<MttBrandingStudio clubId={club} />);
  fireEvent.click(screen.getByText('Tournament Branding Studio'));
  const inspection = await screen.findByRole('region', { name: 'Artwork Inspection' });
  await within(inspection).findByText(/1 Unique Image Checked/);
  expect(load).toHaveBeenCalledTimes(1);
  expect(screen.getAllByRole('list', { name: 'Review Findings' })).toHaveLength(2);
  expect(screen.getAllByText('Artwork Failed To Load', { selector: 'li' })).toHaveLength(3);
  rerender(<MttBrandingStudio clubId="different" />);
  expect(screen.queryByRole('region', { name: 'Artwork Inspection' })).toBeNull();
});

it('distinguishes unverified and conflicting satellite destinations', () => {
  expect(flagged({ satelliteLink: 'review' })).toContain(
    'Check Satellite Destination And Start Time'
  );
  expect(flagged({ satelliteLink: 'conflict' })).toContain('Conflicting Satellite Destinations');
  expect(flagged({ satelliteLink: 'linked' })).toEqual([]);
});
