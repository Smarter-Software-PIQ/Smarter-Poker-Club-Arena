/**
 * Needs Attention on the table-management board (20261217154119). The notice
 * asks fn_operator_stage_attention only for a running tournament, prints the
 * held day and its reason in Title Case, and prints nothing for an event that
 * needs nothing, a refused caller or an unreadable answer.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { supabase } from '../../src/lib/supabase';
import StageAttentionNotice from '../../src/components/tournament/StageAttentionNotice';
import { stageBlockMessage } from '../../src/services/TournamentStageService';

const T = 'a1000000-0000-4000-8000-0000000000aa';

function answer(result: { data: unknown; error: unknown }) {
  const calls: Array<[string, unknown]> = [];
  vi.spyOn(supabase, 'rpc').mockImplementation(((name: string, args: unknown) => {
    calls.push([name, args]);
    const chain: any = {
      abortSignal: () => chain,
      then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
        Promise.resolve(result).then(resolve, reject),
    };
    return chain;
  }) as never);
  return calls;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('StageAttentionNotice', () => {
  it('names the held day and why for the operator', async () => {
    const calls = answer({
      data: {
        ok: true,
        tournament_id: T,
        needs_attention: true,
        stage_no: 2,
        day_no: 2,
        reason: 'felt_differs_from_accepted_hand',
        detail: {},
        blocked_at: '2026-12-17T16:00:00Z',
      },
      error: null,
    });
    render(<StageAttentionNotice tournamentId={T} status="RUNNING" />);
    await waitFor(() => expect(screen.getByRole('status')).toBeTruthy());
    expect(screen.getByText('Needs Attention')).toBeTruthy();
    expect(
      screen.getByText('Day 2 Is Held: A Stack On The Felt Does Not Match The Last Accepted Hand')
    ).toBeTruthy();
    expect(calls).toEqual([['fn_operator_stage_attention', { p_tournament_id: T }]]);
  });

  it.each([
    ['nothing is held', { data: { ok: true, tournament_id: T, needs_attention: false }, error: null }],
    ['the caller is not an operator', { data: { ok: false, reason: 'not_authorised' }, error: null }],
    ['the read failed', { data: null, error: { message: 'timeout' } }],
    ['the answer is malformed', { data: { ok: true, tournament_id: T, needs_attention: true }, error: null }],
  ])('prints nothing when %s', async (_name, result) => {
    const calls = answer(result);
    const { container } = render(<StageAttentionNotice tournamentId={T} status="RUNNING" />);
    await waitFor(() => expect(calls).toHaveLength(1));
    await Promise.resolve();
    expect(container.textContent).toBe('');
  });

  it('asks nothing for an event that is not running', () => {
    const calls = answer({ data: null, error: null });
    const { container } = render(<StageAttentionNotice tournamentId={T} status="BAGGED" />);
    expect(calls).toHaveLength(0);
    expect(container.textContent).toBe('');
  });

  it('an unknown reason still reads as a held day, never blank', () => {
    expect(stageBlockMessage('something_new')).toBe('The Day Could Not Be Bagged');
    expect(stageBlockMessage(null)).toBe('The Day Could Not Be Bagged');
  });
});
