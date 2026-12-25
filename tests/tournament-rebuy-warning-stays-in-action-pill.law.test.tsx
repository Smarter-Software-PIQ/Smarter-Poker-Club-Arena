import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { TableTabBar, type TabInfo } from '../src/components/table/TableTabBar';
import { isLastRebuyLevel, tournamentHeroInHand } from '../src/lib/tournamentRebuyNotice';

vi.mock('../src/lib/supabase', () => ({
  supabase: { auth: { getSession: vi.fn(async () => ({ data: { session: null } })) } },
}));
vi.mock('../src/components/table/TableMenu', () => ({
  default: () => null,
  createDefaultMenuSections: () => [],
}));
vi.mock('../src/hooks/useButtonImage', () => ({
  useButtonImage: (iconName: string) => `/test-buttons/${iconName}.webp`,
}));
vi.mock('../src/core/MasterBus', () => ({
  masterBus: { emit: vi.fn(), subscribe: vi.fn(() => () => {}) },
}));

const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8');
const tab = (overrides: Partial<TabInfo> = {}): TabInfo => ({
  id: 'table-1',
  name: 'NLH 500/1000',
  stakes: '500/1000',
  isMyTurn: false,
  seated: true,
  heroSeated: true,
  isTournament: true,
  gameCode: 'MTT',
  tournamentName: 'Midway Free Buy (NLH)',
  heroInHand: false,
  lastRebuyLevel: true,
  ...overrides,
});
const bar = (tabs: TabInfo[], onTabSelect = () => {}) => (
  <TableTabBar
    tabs={tabs}
    activeTabId={tabs[0].id}
    onTabSelect={onTabSelect}
    onAddTable={() => {}}
  />
);

afterEach(cleanup);

describe("the final rebuy warning belongs to the seated player's action pill", () => {
  it('renders inside the correct pill and keeps the normal pill menu', () => {
    const onTabSelect = vi.fn();
    const { container } = render(
      bar([tab(), tab({ id: 'table-2', lastRebuyLevel: false })], onTabSelect)
    );
    const notice = screen.getByTestId('last-level-for-rebuy');
    expect(notice.textContent).toBe('Last Level For Rebuy');
    expect(notice.closest('button')?.getAttribute('data-tabid')).toBe('table-1');
    expect(container.querySelector('[data-tabid="table-2"]')?.textContent).toBe('Midway Free Buy');
    expect(document.querySelector('.tournament-rebuy-notice')).toBeNull();

    fireEvent.click(notice);
    expect(screen.getByRole('menu', { name: 'NLH 500/1000 Quick Actions' })).toBeTruthy();
    expect(onTabSelect).not.toHaveBeenCalled();
  });

  it('clears immediately on a new hand and restores the event name when the window closes', () => {
    const view = render(bar([tab()]));
    expect(screen.getByTestId('last-level-for-rebuy')).toBeTruthy();
    view.rerender(bar([tab({ heroInHand: true, holeCards: 'Ah,Qc' })]));
    expect(screen.queryByTestId('last-level-for-rebuy')).toBeNull();
    expect(view.container.querySelectorAll('.table-tab-bar__mini-card')).toHaveLength(2);
    view.rerender(bar([tab({ lastRebuyLevel: false })]));
    expect(screen.queryByTestId('last-level-for-rebuy')).toBeNull();
    expect(view.container.querySelector('[data-tabid="table-1"]')?.textContent).toBe(
      'Midway Free Buy'
    );
  });

  it.each<Partial<TabInfo>>([
    { heroInHand: true }, // Waiting for another player or all-in, even before cards arrive.
    { heroInHand: undefined },
    { heroSeated: false },
    { heroSeated: undefined },
    { seated: false },
    { seated: undefined },
    { lastRebuyLevel: false },
    { lastRebuyLevel: undefined },
    { isTournament: false, gameCode: 'NLH' },
    { isMyTurn: true },
    { holeCards: 'Ah,Qc' }, // Cards also suppress a stale out-of-hand report.
  ])('does not announce an ineligible or uncertain hero state: %j', (overrides) => {
    render(bar([tab(overrides)]));
    expect(screen.queryByTestId('last-level-for-rebuy')).toBeNull();
  });

  it('preserves cards and their draining turn clock ahead of every notice', () => {
    const { container } = render(
      bar([
        tab({
          heroInHand: true,
          holeCards: 'Ah,Qc',
          isMyTurn: true,
          turnProgress: 0.4,
          timeRemaining: 4,
          decisionKind: 'insurance',
          decisionSecondsLeft: 4,
          timeBankSecondsLeft: 4,
        }),
      ])
    );
    expect(screen.queryByTestId('last-level-for-rebuy')).toBeNull();
    expect(container.querySelectorAll('.table-tab-bar__mini-card')).toHaveLength(2);
    expect(container.querySelector<HTMLElement>('.table-tab-bar__timer-bar')?.style.width).toBe(
      '40%'
    );
    expect(container.querySelector('.table-tab-bar__tab--flash')).toBeTruthy();
    expect(container.textContent).not.toContain('Insure');
    expect(container.textContent).not.toContain('Time Bank');
  });

  it.each([
    [{ decisionKind: 'insurance', decisionSecondsLeft: 7 }, 'Insure'],
    [{ timeBankSecondsLeft: 7 }, 'Time Bank'],
    [{ sitOutSecondsLeft: 57 }, 'Seat'],
  ] as const)('retains a pending clock instead of the rebuy notice', (clock, label) => {
    const { container } = render(bar([tab(clock)]));
    expect(screen.queryByTestId('last-level-for-rebuy')).toBeNull();
    expect(container.querySelector('.table-tab-bar__tab-name')?.textContent).toBe(label);
  });
});

describe('the existing tournament entry window owns the final-level signal', () => {
  const now = Date.parse('2026-12-14T19:59:00Z');
  const running = {
    status: 'RUNNING',
    current_level: 8,
    late_reg_levels: 9,
    rebuy_levels: 9,
    rebuy_cost: 35,
    started_at: '2026-12-14T18:30:00Z',
    late_reg_mins: 90,
  };

  it('is true only during the last eligible level', () => {
    expect(isLastRebuyLevel({ ...running, current_level: 7 }, now)).toBe(false);
    expect(isLastRebuyLevel(running, now)).toBe(true);
    expect(isLastRebuyLevel({ ...running, current_level: 9 }, now)).toBe(false);
    expect(isLastRebuyLevel({ ...running, current_level: 10 }, now)).toBe(false);
  });

  it('expires at the exact minute boundary even if the same level remains on the table', () => {
    expect(isLastRebuyLevel(running, Date.parse('2026-12-14T19:59:59.999Z'))).toBe(true);
    expect(isLastRebuyLevel(running, Date.parse('2026-12-14T20:00:00Z'))).toBe(false);
  });

  it('honors free rebuys, reentries, and explicit closure without advertising freezeouts', () => {
    expect(isLastRebuyLevel({ ...running, rebuy_cost: 0, rebuy_chips: 3000 }, now)).toBe(true);
    expect(isLastRebuyLevel({ ...running, rebuy_cost: 0, is_reentry: true }, now)).toBe(true);
    expect(isLastRebuyLevel({ ...running, rebuy_cost: 0 }, now)).toBe(false);
    expect(isLastRebuyLevel({ ...running, prize_pool_finalized: true }, now)).toBe(false);
    expect(isLastRebuyLevel({ ...running, late_reg_levels: 0 }, now)).toBe(false);
    expect(isLastRebuyLevel({ ...running, status: 'COMPLETED' }, now)).toBe(false);
    expect(isLastRebuyLevel({ ...running, status: 'PAUSED' }, now)).toBe(false);
  });

  it('honors a shorter rebuy_levels cap and suppresses the notice once hero exhausts max_rebuys', () => {
    const shorterRebuy = { ...running, late_reg_levels: 9, rebuy_levels: 6 };
    expect(isLastRebuyLevel({ ...shorterRebuy, current_level: 4 }, now)).toBe(false);
    expect(isLastRebuyLevel({ ...shorterRebuy, current_level: 5 }, now)).toBe(true);
    expect(isLastRebuyLevel({ ...shorterRebuy, current_level: 6 }, now)).toBe(false);
    expect(isLastRebuyLevel({ ...shorterRebuy, current_level: 8 }, now)).toBe(false);
    // Max rebuys exhausted (including explicit 0 cap per SQL process_tournament_rebuy)
    // suppresses the pill while null / undefined remain unlimited.
    expect(isLastRebuyLevel({ ...running, max_rebuys: 2 }, now, 1)).toBe(true);
    expect(isLastRebuyLevel({ ...running, max_rebuys: 2 }, now, 2)).toBe(false);
    expect(isLastRebuyLevel({ ...running, max_rebuys: 2 }, now, 3)).toBe(false);
    expect(isLastRebuyLevel({ ...running, max_rebuys: 0 }, now, 0)).toBe(false);
    expect(isLastRebuyLevel({ ...running, max_rebuys: null }, now, 5)).toBe(true);
    expect(isLastRebuyLevel({ ...running, max_rebuys: undefined }, now, 5)).toBe(true);
  });

  it('does not invent a final level from missing, malformed, or minutes-only state', () => {
    expect(isLastRebuyLevel(null, now)).toBe(false);
    expect(isLastRebuyLevel(running, Number.NaN)).toBe(false);
    expect(isLastRebuyLevel({ ...running, current_level: null, late_reg_levels: 1 }, now)).toBe(
      false
    );
    expect(isLastRebuyLevel({ ...running, current_level: -1 }, now)).toBe(false);
    expect(isLastRebuyLevel({ ...running, current_level: 8.5 }, now)).toBe(false);
    expect(isLastRebuyLevel({ ...running, late_reg_levels: 0, rebuy_levels: 0 }, now)).toBe(false);
    expect(isLastRebuyLevel({ ...running, rebuy_cost: Number.POSITIVE_INFINITY }, now)).toBe(false);
  });
});

describe('hero participation is not a turn indicator or a card-count guess', () => {
  it.each(['active', 'all_in', 'away', 'disconnected', undefined])(
    'keeps a live %s player in the hand without requiring private cards',
    (status) => expect(tournamentHeroInHand({ status }, true, false, false)).toBe(true)
  );

  it('recognizes folding, elimination, not being dealt in, hand completion, and a parked break', () => {
    expect(tournamentHeroInHand({ status: 'folded' }, true, false, false)).toBe(false);
    expect(tournamentHeroInHand({ status: 'eliminated' }, true, false, false)).toBe(false);
    expect(tournamentHeroInHand({ status: 'sitting_out' }, true, false, false)).toBe(false);
    expect(tournamentHeroInHand({ status: 'active' }, false, false, false)).toBe(false);
    expect(tournamentHeroInHand({ status: 'active' }, true, true, false)).toBe(false);
    expect(tournamentHeroInHand({ status: 'active' }, true, false, true)).toBe(false);
    expect(tournamentHeroInHand(null, false, false, false)).toBeUndefined();
  });
});

it('passes the owning tournament and explicit hero verdict through the real tab pipeline', () => {
  const page = read('src/pages/TablePage.tsx');
  const multi = read('src/pages/MultiTablePage.tsx');
  expect(page).toContain('tournamentDockSnapshot?.tournamentId === tableState.tournamentId');
  expect(page).toContain('tournamentDockSnapshot?.lastRebuyLevel === true');
  expect(page).toMatch(
    /const heroTabInHand = tournamentHeroInHand\(\s*tableState\.players\[tableState\.heroSeat - 1\],\s*tableState\.isHandInProgress,\s*heroHandIsOver,\s*breakHidesCards\s*\)/
  );
  expect(page).toContain('heroInHand: heroTabInHand');
  expect(page).toContain('lastRebuyLevel: heroLastRebuyLevel');
  expect(multi).toContain('heroInHand: t.heroInHand');
  expect(multi).toContain('lastRebuyLevel: t.lastRebuyLevel');
  expect(read('src/components/tournament/TournamentHUD.tsx')).not.toContain(
    'className="tournament-rebuy-notice"'
  );
});

it('keeps the approved amber alert contained and readable with reduced motion', () => {
  const css = read('src/components/table/TableTabBar.css');
  const notice = css.match(/\.table-tab-bar__rebuy-notice \{([^}]+)\}/)?.[1];
  expect(notice).toBeDefined();
  expect(notice).toContain('color: #ffe98a');
  expect(notice).toContain('animation: tableTabRebuyFlash');
  expect(notice).not.toMatch(/position:\s*(fixed|absolute)/);
  expect(css).toMatch(
    /\.table-tab-bar__tab\.table-tab-bar__tab--folded\.table-tab-bar__tab--rebuy\s*\{\s*opacity:\s*1;\s*filter:\s*none;/
  );
  expect(css).toMatch(
    /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.table-tab-bar__rebuy-notice\s*\{\s*animation: none;\s*opacity: 1;/
  );
});
