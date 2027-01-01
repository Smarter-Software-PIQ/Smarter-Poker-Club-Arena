/**
 * LAW: A CREATOR WHO CANNOT CLOSE A PRIVATE GAME IS HEARD (2026-12-31).
 *
 * One creator pressed Unregister & Close 14 times and was refused 14 times. The refused call rolls
 * back, so the player's own report is the only record that names the match. The lobby and invite
 * buttons used to report nothing. This pins both ends: the client writes the report, and the watch
 * reads exactly that source and those fields.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
const reportError = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/supabase', () => ({ supabase: { rpc } }));
vi.mock('../src/utils/errorReporter', () => ({ reportError }));

import { closePrivateSeatFirstMatch } from '../src/lib/privateSeatFirstMatch';

const ROOT = join(__dirname, '..');
const DIR = join(ROOT, 'supabase/migrations');
const FILE = readdirSync(DIR).find((f) => f.endsWith('_a_refused_private_close_is_heard.sql'))!;
const sql = readFileSync(join(DIR, FILE), 'utf8');
const MATCH = '1c65760c-8180-45bc-a72b-cf412af1432e';
const SOURCE = 'privateSeatFirstMatch.close_refused';

describe('a creator who cannot close a private game is heard', () => {
  beforeEach(() => {
    rpc.mockReset();
    reportError.mockReset();
  });

  it('reports a refusal by an error with the match, the reason and the code', async () => {
    const error = {
      code: '42501',
      message: 'Tournament lifecycle changes must use fn_close_managed_game',
    };
    rpc.mockResolvedValue({ data: null, error });
    expect(await closePrivateSeatFirstMatch(MATCH)).toMatchObject({
      ok: false,
      reason: error.message,
    });
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith(error, SOURCE, {
      tournamentId: MATCH,
      refusal: 'error',
      reason: error.message,
      sqlstate: '42501',
    });
  });

  it('reports an answered refusal, and a request that got no answer, as what they are', async () => {
    rpc.mockResolvedValueOnce({ data: { ok: false, reason: 'game_not_found' }, error: null });
    await closePrivateSeatFirstMatch(MATCH);
    rpc.mockResolvedValueOnce({
      data: null,
      error: { code: '', message: 'TypeError: Load failed' },
    });
    await closePrivateSeatFirstMatch(MATCH);
    expect(reportError.mock.calls.map((c) => c[2].refusal)).toEqual(['answer', 'unanswered']);
  });

  it.each(['game_already_started', 'not_creator', 'platform_frozen'])(
    'does not report %s, which is the rule working',
    async (reason) => {
      rpc.mockResolvedValue({ data: { ok: false, reason }, error: null });
      expect((await closePrivateSeatFirstMatch(MATCH)).reason).toBe(reason);
      expect(reportError).not.toHaveBeenCalled();
    }
  );

  it('does not report a close that worked', async () => {
    rpc.mockResolvedValue({ data: { ok: true, refunded_count: 1 }, error: null });
    expect((await closePrivateSeatFirstMatch(MATCH)).ok).toBe(true);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('the watch reads that source and those fields, and covers both formats', () => {
    expect(sql).toContain(`e.source = '${SOURCE}'`);
    expect(sql).toContain("e.context->>'tournamentId' = h.tournament_id::text");
    expect(sql).toContain("e.context->>'refusal' IN ('error', 'answer', 'unanswered')");
    expect(sql).toContain("('game_already_started', 'not_creator', 'platform_frozen')");
    expect(sql).not.toMatch(/m\.format\s*(=|IN)/);
  });

  it('it is an agent warning, declares how it clears, and pages nobody', () => {
    expect(sql).toMatch(/c_alert, 'firing', 'warning'/);
    expect(sql).not.toMatch(
      /'firing', 'critical'|FUNCTION public\.fn_ca_(owner_page_kind|a_real_alert)/
    );
    const declared = JSON.parse(
      readFileSync(join(ROOT, 'docs/reliability-controller/alert-producer-resolution.json'), 'utf8')
    ).sources['private-match-close-watch'];
    expect(declared.resolvers).toEqual(['fn_ca_private_close_refused_watch']);
    expect(
      readFileSync(join(ROOT, '.github/workflows/migration-pg17-proofs.yml'), 'utf8')
    ).toContain('scripts/ci/test-a-refused-private-close-is-heard.py');
  });
});
