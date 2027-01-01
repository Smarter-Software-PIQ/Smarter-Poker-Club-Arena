import { beforeEach, expect, it, vi } from 'vitest';
import {
  readClubPrivateDetails,
  readClubsPrivateDetails,
} from '../../src/services/clubPrivateDetails';

const db = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../src/lib/supabase', () => ({ supabase: db }));
const mine = { club_id: 'a', lobby_message: 'Hello', settings: {}, updated_at: 'r1' };
beforeEach(() => vi.clearAllMocks());

it('answers the clubs the player is in and leaves the others out', async () => {
  db.rpc.mockResolvedValue({ data: [mine], error: null });
  const details = await readClubsPrivateDetails(['a', 'b']);
  expect(db.rpc).toHaveBeenCalledWith('fn_club_private_details', { p_club_ids: ['a', 'b'] });
  expect([details.get('a'), details.has('b')]).toEqual([mine, false]);
  expect(await readClubPrivateDetails('b')).toBeNull();
});

it('asks nothing for no clubs, and never mistakes a failed read for a club with no message', async () => {
  expect((await readClubsPrivateDetails([])).size).toBe(0);
  expect(db.rpc).not.toHaveBeenCalled();
  db.rpc.mockResolvedValue({ data: null, error: new Error('Down') });
  await expect(readClubPrivateDetails('a')).rejects.toThrow('Down');
});
