import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Dan 2026-12-30. The Sit & Go loss card first vanished because closing the
 * table cancelled it (#14761). It then still lived only in that browser tab,
 * so closing the app lost it; a Spin loss was never protected or asked to play
 * again at all; and a Yes could not be taken back.
 */
const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  user: 'hero' as string | null,
  pending: null as unknown,
  report: vi.fn(),
}));
vi.mock('../src/lib/authUtils', () => ({
  readLocalSession: () => (mocks.user ? { userId: mocks.user } : null),
}));
vi.mock('../src/lib/supabase', () => ({ supabase: { rpc: mocks.rpc } }));
vi.mock('../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../src/services/pendingSessionSummary', () => ({
  peekSessionSummary: () => mocks.pending,
}));
vi.mock('../src/services/tournamentSeatExitReport', () => ({
  reportRemovedTournamentSeats: mocks.report,
}));
import {
  recordResultCardStep,
  resetResultCardReceipts,
  restoreUnseenFinish,
} from '../src/services/resultCardReceipts';

const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8');
const migration = read(
  'supabase/migrations/20261230231719_a_finished_game_waits_for_the_player_who_has_not_seen_it.sql'
);
const away = () => false;

beforeEach(() => {
  resetResultCardReceipts();
  vi.clearAllMocks();
  mocks.user = 'hero';
  mocks.pending = null;
  mocks.rpc.mockResolvedValue({ data: { tournament_id: 't', table_id: 'tbl' }, error: null });
});

describe('an unseen finish comes back', () => {
  it('through the same report a closed seat uses, once per page load', async () => {
    await restoreUnseenFinish(away);
    await restoreUnseenFinish(away);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('ca_my_unseen_finish');
    expect(mocks.report).toHaveBeenCalledOnce();
    expect(mocks.report.mock.calls[0].slice(0, 2)).toEqual([['tbl'], 'hero']);
  });

  it('never over a table, another card or a signed-out page', async () => {
    await restoreUnseenFinish(() => true);
    mocks.pending = { tournament: {} };
    await restoreUnseenFinish(away);
    mocks.pending = null;
    mocks.user = null;
    await restoreUnseenFinish(away);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('is abandoned when the player sits down or signs out while it is read', async () => {
    let atTable = false;
    await restoreUnseenFinish(() => atTable);
    const isCurrent = mocks.report.mock.calls[0][2] as () => boolean;
    expect(isCurrent()).toBe(true);
    atTable = true;
    expect(isCurrent()).toBe(false);
    atTable = false;
    mocks.user = 'someone-else';
    expect(isCurrent()).toBe(false);
  });

  it('asks again after a failed read and never throws at the page', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: new Error('offline') });
    await expect(restoreUnseenFinish(away)).resolves.toBeUndefined();
    await restoreUnseenFinish(away);
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
  });
});

describe('a receipt', () => {
  it('is written once, and again only if it failed', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: new Error('offline') });
    await recordResultCardStep('t', 'dismissed');
    await recordResultCardStep('t', 'dismissed');
    await recordResultCardStep('t', 'dismissed');
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
  });

  it('belongs to the caller, about their own entry, and moves nothing', () => {
    expect(migration).toContain('tp.user_id = v_uid');
    const writes = [...migration.matchAll(/\b(?:INSERT INTO|UPDATE|DELETE FROM)\s+([\w.]+)/g)];
    expect([...new Set(writes.map((m) => m[1]))]).toEqual(['smarter_private.result_card_receipts']);
    for (const door of ['ca_result_card_step(uuid, text)', 'ca_my_unseen_finish()'])
      expect(migration).toContain(`REVOKE ALL ON FUNCTION public.${door} FROM PUBLIC, anon`);
  });

  it('never brings back a card already closed or one the player has played past', () => {
    expect(migration).toContain("r.step IN ('dismissed', 'play_again')");
    expect(migration).toContain('later.registered_at > v_ended');
  });
});

describe('a Spin loss is a Sit & Go loss', () => {
  const page = read('src/pages/TablePage.tsx');
  it('keeps its card when the table closes first', () => {
    expect(page).toMatch(
      /format_contract === 'sng-v1'\s*\? 'sng'\s*: tournData\?\.format_contract === 'spin-v1'\s*\? 'spin'/
    );
    expect(page).toMatch(/const confirmedReplayableLoss =\s*loadedReplayKind !== null/);
    expect(page).toContain(
      'flushReplayableLoss = confirmedReplayableLoss ? runFinishExitOnce : null'
    );
  });
});

describe('the second answer on the card', () => {
  it("is a full touch target in the card's own colours, never a bare browser button", () => {
    const css = read('src/components/session/ChipStackReport.css');
    const rule = css.slice(css.indexOf('.chip-report-note button {'));
    const body = rule.slice(0, rule.indexOf('}'));
    for (const part of ['min-height: 44px', 'background: #0a203a', 'border: 1px solid #799abe'])
      expect(body).toContain(part);
  });
});
