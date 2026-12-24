import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ error: null as null | { message: string } }));
vi.mock('../../src/lib/supabase', () => {
  const chain: any = {};
  for (const name of ['select', 'eq', 'in', 'not', 'order', 'limit', 'update', 'delete'])
    chain[name] = () => chain;
  chain.maybeSingle = async () => ({ data: null, error: null });
  chain.upsert = async () => ({ error: db.error });
  chain.insert = async () => ({ error: db.error });
  const client = { from: () => chain, rpc: async () => ({ data: null, error: null }) };
  return { supabase: client, default: client };
});
vi.mock('../../src/hooks/useVipIntroEligibility', () => ({
  VIP_MEMBERSHIP_PURCHASE_PATH: '/marketplace',
  useVipIntroEligibility: () => ({ priceLine: null, reasonLine: null }),
}));

import { buildReplay, replayInputFromRow } from '../../src/utils/handReplay';
import HandDetailView from '../../src/components/handdetail/HandDetailView';
import AdvancedStatsSummary from '../../src/components/stats/AdvancedStatsSummary';
import PositionsTab from '../../src/pages/stats/PositionsTab';
import PerformanceTab from '../../src/pages/stats/PerformanceTab';
import { normalizeFull } from '../../src/pages/stats/playerStatsPageModel';
import { isNotesLimit, playerNotesService } from '../../src/services/PlayerNotesService';
import { describeImport } from '../../src/services/notes/playerNotesTransfer';

afterEach(cleanup);

const row = (actions: unknown) => ({
  id: 'h1',
  hand_number: 7,
  created_at: '2026-12-01T00:00:00Z',
  game_variant: 'nlh',
  small_blind: 1,
  big_blind: 2,
  pot_size: 37,
  rake_amount: 2,
  bbj_amount: 1,
  button_seat: 1,
  community_cards: ['Ah', 'Kd', '2c'],
  players: [
    { seat: 1, userId: 'a', username: 'Alice', stack: 117 },
    { seat: 2, userId: 'b', username: 'Bob', stack: 80 },
  ],
  winners: [{ userId: 'a', amount: 37, potIndex: 0 }],
  pots: [{ index: 0, amount: 37 }],
  actions,
});
const RECEIPT = {
  locked: 'full_hand_history',
  settled: {
    a: { invested: 20, returned: 37, net: 17 },
    b: { invested: 20, returned: 0, net: -20 },
  },
};

describe('an old hand whose log the server withheld', () => {
  it('takes every seat’s money from the server’s receipt, not from a missing log', () => {
    const model = buildReplay(replayInputFromRow(row(RECEIPT) as never));
    expect(model.logLocked).toBe(true);
    expect(model.players.map((p) => [p.username, p.invested, p.net])).toEqual([
      ['Alice', 20, 17],
      ['Bob', 20, -20],
    ]);
  });

  it('is never called locked because the log is merely empty', () => {
    expect(buildReplay(replayInputFromRow(row([]) as never)).logLocked).toBeUndefined();
    expect(buildReplay(replayInputFromRow(row(null) as never)).logLocked).toBeUndefined();
  });

  it('shows results, rake and fee, says how to open it, and draws no street', () => {
    const model = buildReplay(replayInputFromRow(row(RECEIPT) as never));
    render(
      <MemoryRouter>
        <HandDetailView model={model} currentUserId="a" />
      </MemoryRouter>
    );
    const results = screen.getByLabelText('Hand Results').textContent ?? '';
    for (const text of ['Alice', 'Bob', '+17', '20', 'Rake', 'Jackpot Fee'])
      expect(results).toContain(text);
    expect(screen.getByTestId('member-lock').textContent).toContain('Flag This Hand');
    expect(screen.queryByText('Preflop')).toBeNull();
  });
});

describe('the 26th note', () => {
  it('is told apart from a failed save, by every writer', async () => {
    db.error = { message: 'PLAYER_NOTES_LIMIT' };
    const writes = [
      () => playerNotesService.saveNote('me', 'them', { text: 'x', tags: [], colorLabel: 'none' }),
      () => playerNotesService.setNoteColor('me', 'them', 'red'),
      () => playerNotesService.appendNoteLine('me', 'them', 'x'),
    ];
    for (const write of writes) expect(isNotesLimit(await write().catch((e) => e))).toBe(true);
    db.error = { message: 'network' };
    for (const write of writes) expect(isNotesLimit(await write().catch((e) => e))).toBe(false);
  });

  it('says how many imported notes were not added', () => {
    const summary = {
      created: 1,
      merged: 0,
      unchanged: 0,
      invalid: 0,
      missingPlayer: 0,
      tooLong: 0,
      failed: 0,
      overLimit: 3,
    };
    expect(describeImport(summary)).toContain('3 Not Added: 25 Notes Are Free');
  });
});

describe('advanced stats the server withheld', () => {
  const overall = normalizeFull({}).overall;
  it('shows the members only panel for positions, and only on the server’s word', () => {
    const props = {
      panelResetKey: 'k',
      targetUserId: 'me',
      windowDays: 30,
      openHandEvidence: () => {},
    };
    const locked = normalizeFull({ locked_sections: ['positions', 'play_rates'] });
    const { unmount } = render(
      <MemoryRouter>
        <PositionsTab {...props} full={locked} />
      </MemoryRouter>
    );
    expect(screen.getByTestId('member-lock').textContent).toContain('Always Free');
    unmount();
    expect(normalizeFull({ positions: [] }).overall.locked).toBe(false);
  });

  it('says With VIP for a withheld rate and keeps the headline', () => {
    render(
      <MemoryRouter>
        <PerformanceTab
          overall={{ ...overall, locked: true, total_hands: 10, vpip: 0.4 }}
          showdownWinRate="50%"
          isOwnProfile={false}
          panelResetKey="k"
          targetUserId="me"
          windowDays={30}
          printing={false}
        />
      </MemoryRouter>
    );
    expect(screen.getAllByText('With VIP')).toHaveLength(5);
    expect(screen.getByText('40.0%')).toBeTruthy();
    // A withheld rate is not a missing sample.
    expect(document.body.textContent).not.toMatch(/Denominator Unavailable/i);
  });

  it('keeps hourly rate, profit rate and showdowns in the analysis panel', () => {
    render(
      <AdvancedStatsSummary
        initialData={{
          locked: true,
          total_hands: 812,
          cash_hands: 812,
          total_profit: 412,
          cash_hours_played: 4,
          bb_per_100: 6.3,
          showdowns_won: 86,
          showdowns_total: 160,
          metric_availability: { cash_hours_played: true },
        }}
      />
    );
    expect(screen.getAllByText('With VIP')).toHaveLength(4);
    const text = document.body.textContent ?? '';
    for (const free of ['+103', '812', '53.8%', '+6.3']) expect(text).toContain(free);
  });
});
