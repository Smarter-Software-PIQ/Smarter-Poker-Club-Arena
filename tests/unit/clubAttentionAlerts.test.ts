/**
 * The club's Member Attention Alerts setting (2027-01-01): read with
 * fn_ca_club_attention_alerts, saved with fn_ca_set_club_attention_alerts.
 * Could-not-tell is its own answer, and a refused, failed or unreadable save
 * is never reported as saved.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc: mocks.rpc } }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

import {
  readClubAttentionAlerts,
  saveClubAttentionAlerts,
} from '../../src/lib/clubAttentionAlerts';

beforeEach(() => mocks.rpc.mockReset());

describe('the read', () => {
  it('returns the setting the database holds', async () => {
    mocks.rpc.mockResolvedValueOnce({
      data: { ok: true, enabled: false, stuck_threshold: 100 },
      error: null,
    });
    expect(await readClubAttentionAlerts('club')).toEqual({ enabled: false, stuckThreshold: 100 });
    expect(mocks.rpc).toHaveBeenLastCalledWith('fn_ca_club_attention_alerts', {
      p_club_id: 'club',
    });
  });
  it('answers could-not-tell for an error, a refusal or a shape it does not know', async () => {
    for (const answer of [
      { data: null, error: { message: 'down' } },
      { data: { ok: false, reason: 'not_owner' }, error: null },
      { data: { ok: true, enabled: 'yes', stuck_threshold: 100 }, error: null },
      { data: { ok: true, enabled: true }, error: null },
      { data: null, error: null },
    ]) {
      mocks.rpc.mockResolvedValueOnce(answer);
      expect(await readClubAttentionAlerts('club')).toBeNull();
    }
    mocks.rpc.mockRejectedValueOnce(new Error('offline'));
    expect(await readClubAttentionAlerts('club')).toBeNull();
  });
});

describe('the save', () => {
  it('sends the switch and the threshold and returns what the database saved', async () => {
    mocks.rpc.mockResolvedValueOnce({
      data: { ok: true, enabled: true, stuck_threshold: 200 },
      error: null,
    });
    expect(await saveClubAttentionAlerts('club', true, 200)).toEqual({
      ok: true,
      setting: { enabled: true, stuckThreshold: 200 },
    });
    expect(mocks.rpc).toHaveBeenLastCalledWith('fn_ca_set_club_attention_alerts', {
      p_club_id: 'club',
      p_enabled: true,
      p_threshold: 200,
    });
  });
  it('names each refusal and never reports a failed save as saved', async () => {
    const refused: Array<[string, string]> = [
      ['not_owner', 'Only The Club Owner Can Change This Setting'],
      ['not_signed_in', 'Sign In Again To Change This Setting'],
      ['bad_threshold', 'Choose A Threshold Between 20 And 2000 Big Blinds'],
      ['something_new', 'Could Not Save The Member Attention Alert Setting'],
    ];
    for (const [reason, message] of refused) {
      mocks.rpc.mockResolvedValueOnce({ data: { ok: false, reason }, error: null });
      expect(await saveClubAttentionAlerts('club', true, 100)).toEqual({ ok: false, message });
    }
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: 'down' } });
    expect(await saveClubAttentionAlerts('club', true, 100)).toEqual({
      ok: false,
      message: 'Could Not Save The Member Attention Alert Setting',
    });
    mocks.rpc.mockResolvedValueOnce({ data: { ok: true }, error: null });
    expect((await saveClubAttentionAlerts('club', true, 100)).ok).toBe(false);
  });
});
