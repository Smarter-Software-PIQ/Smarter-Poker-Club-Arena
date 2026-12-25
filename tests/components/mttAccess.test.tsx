import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import { MttOperatorAccess } from '../../src/components/tournament/MttOperatorAccess';
import { checkPolicy, keys } from '../../src/services/mttOperatorPolicy';
import { mttCreateRefusal } from '../../src/services/mttCreateRefusal';
import { MttGalleryImage } from '../../src/components/tournament/MttGalleryImage';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc } }));
vi.mock('../../src/utils/clubIdResolver', () => ({
  resolveClubUUID: async (id: string) => id,
  isUUID: (id: string) => id.length === 36,
}));
const clubId = '11111111-1111-4111-8111-111111111111',
  id = '22222222-2222-4222-8222-222222222222';
const response = (data: unknown) => ({ abortSignal: async () => ({ data, error: null }) });
const user = { id, name: 'Taylor', allowed: keys };
const policy = { owner: true, version: 2, staff: [user], history: [] };
afterEach(() => {
  cleanup();
  rpc.mockReset();
});
async function open(owner = true) {
  rpc.mockReturnValueOnce(response({ ...policy, owner }));
  render(<MttOperatorAccess clubId={clubId} unionId={clubId} />);
  fireEvent.click(screen.getByText('Tournament Permissions And History'));
  const select = await screen.findByRole('combobox');
  fireEvent.change(select, { target: { value: id } });
  expect(rpc.mock.calls[0]).toEqual([
    'mtt_operator_policy',
    { p_club: clubId, p_union: clubId, p_change: null },
  ]);
}
it('records one targeted versioned change and displays the authoritative history', async () => {
  await open();
  const allowed = keys.filter((k) => k !== 'cancel');
  rpc.mockReturnValueOnce(
    response({
      ...policy,
      version: 3,
      staff: [{ ...user, allowed }],
      history: [
        {
          actor: id,
          at: '2026-12-16T19:00:00Z',
          target: id,
          action: 'restrict',
          before: { cancel: true },
          after: { cancel: false },
        },
      ],
    })
  );
  fireEvent.click(screen.getByLabelText('Cancel Tournaments'));
  const save = screen.getByText('Save Permissions');
  fireEvent.click(save);
  fireEvent.click(save);
  await screen.findByText('Permissions Saved And Verified.');
  expect(rpc).toHaveBeenCalledTimes(2);
  expect(rpc.mock.calls[1][1].p_change).toEqual({ version: 2, userId: id, allowed });
  expect(screen.getByText(/"cancel": false/)).toBeTruthy();
  expect(screen.getByText('Cancel Tournaments · No')).toBeTruthy();
  expect(screen.getByText(/Restrict ·/)).toBeTruthy();
});
it('hides stale controls on an unconfirmed response and never auto-retries', async () => {
  await open();
  rpc.mockReturnValueOnce(response(policy));
  fireEvent.click(screen.getByLabelText('Publish Events'));
  fireEvent.click(screen.getByText('Save Permissions'));
  await screen.findByText(/Save Unverified/);
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(rpc).toHaveBeenCalledTimes(2);
});
it('staff view has no escalation or access history', async () => {
  await open(false);
  expect(screen.getByText('Your Permissions').closest('fieldset')?.disabled).toBe(true);
  expect(screen.queryByText('Recent Administrative Changes')).toBeNull();
});
it('rejects forged or stale permission lists and unexpected disclosures', () => {
  for (const bad of [
    { staff: [user, user] },
    { staff: [{ ...user, allowed: ['root'] }] },
    { version: -1 },
    { owner: false, history: [{}] },
  ])
    expect(() => checkPolicy({ ...policy, ...bad }, null)).toThrow();
  expect(() =>
    checkPolicy({ ...policy, version: 3 }, { version: 2, userId: id, allowed: [] })
  ).toThrow();
});
it('keeps stage identity or ambiguous replies pending', () => {
  const e = { message: 'mtt_operator_permission_denied', code: '42501' };
  expect(mttCreateRefusal('event', {}, e, true)).toBeUndefined();
  expect(mttCreateRefusal('schedule', {}, { ...e, code: '57014' })).toBeUndefined();
});
it('falls back from AVIF to WebP to the original without an image retry loop', () => {
  const { container } = render(
    <MttGalleryImage
      source="/full.webp"
      name="00"
      catalog={{ './mtt-art/00.webp': { avif: '/a.avif', webp: '/b.webp' } }}
    />
  );
  const img = container.querySelector('img')!;
  expect(container.querySelector('source')?.getAttribute('srcset')).toBe('/a.avif');
  Object.defineProperty(img, 'currentSrc', { value: 'https://test.invalid/a.avif' });
  fireEvent.error(img);
  expect(container.querySelector('source')).toBeNull();
  expect(img.getAttribute('src')).toBe('/b.webp');
  fireEvent.error(img);
  expect(img.getAttribute('src')).toBe('/full.webp');
  fireEvent.error(img);
  expect(container.querySelector('img')).toBeNull();
});
