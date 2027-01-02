import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc } }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

import { gameManagementService } from '../../src/services/GameManagementService';

const answer = (data: unknown, error: unknown = null) => rpc.mockResolvedValue({ data, error });
beforeEach(() => rpc.mockReset());

describe('a closed game is opened again in one tap', () => {
  it('asks once, for that game', async () => {
    answer({ ok: true, already_open: false, kind: 'table', id: 'new', name: 'Friday Game' });
    await expect(gameManagementService.openAgain('table', 'old')).resolves.toEqual({
      id: 'new',
      name: 'Friday Game',
      alreadyOpen: false,
      startTime: null,
    });
    expect(rpc.mock.calls).toEqual([['fn_open_game_again', { p_kind: 'table', p_game_id: 'old' }]]);
  });

  it.each([
    ['same_game_open', undefined, 'A Game At These Stakes Is Already Open.'],
    ['comes_back_by_itself', undefined, /Makes It Again By Itself/],
    ['not_authorized', undefined, /permission/],
    ['tournament_start_outside_daily_hours', undefined, /6:00 AM To 11:00 PM/],
    ['operating_access_required', 'The Server Says Why.', 'The Server Says Why.'],
    ['something_new', undefined, 'The Game Could Not Be Opened Again. Try Again.'],
  ])('says why it did not: %s', async (reason, message, said) => {
    answer({ ok: false, reason, message });
    await expect(gameManagementService.openAgain('tournament', 'old')).rejects.toThrow(said);
  });

  it('never calls an answer it cannot read a success', async () => {
    for (const data of [null, {}, { ok: true }]) {
      answer(data);
      await expect(gameManagementService.openAgain('table', 'old')).rejects.toThrow(/Again/);
    }
    answer(null, { message: 'STAKES_INVALID: no' });
    await expect(gameManagementService.openAgain('table', 'old')).rejects.toThrow(
      'Those Stakes Are Not Valid'
    );
  });

  it('is offered where the game was closed, with no second question', () => {
    const page = readFileSync('src/pages/GameManagementPage.tsx', 'utf8');
    const body = page.slice(
      page.indexOf('const openAgain = async'),
      page.indexOf('const openContractHistory')
    );
    expect(body).toContain('gameManagementService.openAgain(game.kind, game.id)');
    expect(body).not.toContain('confirmDialog');
    // Right after closing, and later on the closed game itself.
    expect(page).toMatch(/gameManagementService\.close\([^;]*;\s*setLastClosed\(game\);/);
    expect(page).toContain('onClick={() => void openAgain(lastClosed)}');
    expect(page).toContain('onClick={() => void openAgain(game)}');
  });
});
