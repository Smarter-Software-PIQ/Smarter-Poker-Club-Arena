// @vitest-environment happy-dom
/**
 * START HERE (2026-12-31): the tournament lobby's first-day strip.
 * Selection is a pure function over the rows the lobby already loaded.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import {
  hasPaidEntryOnBoard,
  selectStartHere,
  startHereLine,
  START_HERE_HORIZON_MS,
  type StartHereRow,
} from '../../src/pages/tournament/startHereSelection';
import TournamentStartHere from '../../src/pages/tournament/TournamentStartHere';

const NOW = Date.UTC(2026, 11, 31, 23, 18, 0);
const MINUTE = 60_000;
const iso = (offsetMinutes: number) => new Date(NOW + offsetMinutes * MINUTE).toISOString();

function event(id: string, buyIn: number, startsIn: number, more: Partial<StartHereRow> = {}) {
  return {
    id,
    name: id,
    buyIn,
    status: 'REGISTERING',
    startTime: iso(startsIn),
    startsWhenFull: false,
    isRegistered: false,
    started_at: null,
    current_level: 0,
    late_reg_levels: 11,
    late_reg_mins: 0,
    prize_pool_finalized: false,
    ...more,
  } satisfies StartHereRow;
}

/* The Midway board as it stood on 2026-12-31 17:18 Chicago, trimmed. */
const board = [
  event('1 Chip Spin NLH', 1, -3000, { startsWhenFull: true, late_reg_levels: 0 }),
  event('Happy Hour Bounty (NLH)', 10, 12),
  event('20 Chip Bounty (NLH)', 20, 72),
  event('Nightly 35K (NLH)', 35, 102),
  event('Satellite Into Nightly 35K (NLH)', 5, 147),
  event('Prime Time Free Buy (NLH)', 0, 192, { late_reg_mins: 60 }),
  event('3 Chip Turbo (NLH)', 3, 282),
  event('Night Owl Turbo (NLH)', 5, 342),
  event('Midnight Free Buy (NLH)', 0, 432, { late_reg_mins: 60 }),
];
const never = { hasPaidEntry: false, dismissed: false, now: NOW } as const;

afterEach(cleanup);

describe('selectStartHere', () => {
  it('names the next Free Buy and the cheapest scheduled paid event for a never-paid player', () => {
    const picks = selectStartHere(board, never);
    expect(picks?.free?.row.id).toBe('Prime Time Free Buy (NLH)');
    expect(picks?.paid?.row.id).toBe('3 Chip Turbo (NLH)');
    expect(picks?.free?.openNow).toBe(false);
  });

  it('shows nothing once the player has entered a paid tournament', () => {
    expect(selectStartHere(board, { ...never, hasPaidEntry: true })).toBeNull();
  });

  it('shows nothing while the history is not known (a failed read is not "never paid")', () => {
    expect(selectStartHere(board, { ...never, hasPaidEntry: null })).toBeNull();
  });

  it('shows nothing when dismissed', () => {
    expect(selectStartHere(board, { ...never, dismissed: true })).toBeNull();
  });

  it('a paid entry held on the board hides it even if the history read said never', () => {
    const entered = board.map((row) =>
      row.id === 'Happy Hour Bounty (NLH)' ? { ...row, isRegistered: true } : row
    );
    expect(hasPaidEntryOnBoard(entered)).toBe(true);
    expect(selectStartHere(entered, never)).toBeNull();
    // A Free Buy entry is not a paid entry.
    const freeOnly = board.map((row) => (row.buyIn === 0 ? { ...row, isRegistered: true } : row));
    expect(hasPaidEntryOnBoard(freeOnly)).toBe(false);
    expect(selectStartHere(freeOnly, never)?.free?.row.isRegistered).toBe(true);
  });

  it('with no Free Buy available it names the paid event alone', () => {
    const picks = selectStartHere(
      board.filter((row) => row.buyIn > 0),
      never
    );
    expect(picks?.free).toBeNull();
    expect(picks?.paid?.row.id).toBe('3 Chip Turbo (NLH)');
  });

  it('with no paid event available it names the Free Buy alone', () => {
    const picks = selectStartHere(
      board.filter((row) => row.buyIn === 0),
      never
    );
    expect(picks?.paid).toBeNull();
    expect(picks?.free?.row.id).toBe('Prime Time Free Buy (NLH)');
  });

  it('shows nothing when the board has neither, and never invents an event', () => {
    expect(selectStartHere([], never)).toBeNull();
    const seatFirstOnly = [board[0]];
    expect(selectStartHere(seatFirstOnly, never)).toBeNull();
    const picks = selectStartHere(board, never);
    expect(board).toContain(picks?.free?.row);
    expect(board).toContain(picks?.paid?.row);
  });

  it('never names a Spin or Sit N Go, a finished event, or one whose entry has closed', () => {
    const rows = [
      event('spin', 1, -500, { startsWhenFull: true }),
      event('done', 1, -500, { status: 'COMPLETED' }),
      event('cancelled', 1, 30, { status: 'CANCELLED' }),
      event('closed', 2, -200, {
        status: 'RUNNING',
        started_at: iso(-200),
        current_level: 14,
        prize_pool_finalized: true,
      }),
      event('overdue', 1, -5),
      event('open', 4, 45),
    ];
    expect(selectStartHere(rows, never)?.paid?.row.id).toBe('open');
  });

  it('offers a Free Buy in late registration when none is still to start, marked Open Now', () => {
    const rows = [
      event('Afternoon Free Buy (NLH)', 0, -48, {
        status: 'RUNNING',
        started_at: iso(-48),
        current_level: 8,
        late_reg_mins: 60,
      }),
      event('3 Chip Turbo (NLH)', 3, 282),
    ];
    const picks = selectStartHere(rows, never);
    expect(picks?.free?.openNow).toBe(true);
    expect(startHereLine(picks!.free!, 'Free', () => 'x')).toBe('Free Entry · Open Now');
    // An upcoming Free Buy is preferred over the one already under way.
    const both = [...rows, event('Prime Time Free Buy (NLH)', 0, 192)];
    expect(selectStartHere(both, never)?.free?.row.id).toBe('Prime Time Free Buy (NLH)');
  });

  it('breaks price ties by soonest start, then name, and prefers the next 24 hours', () => {
    const tie = [event('b', 3, 90), event('a', 3, 90), event('later', 3, 200)];
    expect(selectStartHere(tie, never)?.paid?.row.id).toBe('a');
    expect(selectStartHere([...tie].reverse(), never)?.paid?.row.id).toBe('a');
    const horizon = START_HERE_HORIZON_MS / MINUTE;
    const far = [event('cheap in two days', 1, horizon + 600), event('tonight', 5, 60)];
    expect(selectStartHere(far, never)?.paid?.row.id).toBe('tonight');
    expect(selectStartHere([far[0]], never)?.paid?.row.id).toBe('cheap in two days');
    expect(selectStartHere([event('edge', 1, horizon), far[1]], never)?.paid?.row.id).toBe('edge');
  });

  it('prints price and start with no em dash', () => {
    const picks = selectStartHere(board, never)!;
    const line = startHereLine(picks.paid!, '3', () => '10:00 PM');
    expect(line).toBe('Buy-In 3 · Starts 10:00 PM');
    expect(line).not.toContain('\u2014');
  });
});

describe('TournamentStartHere', () => {
  function mount(picks = selectStartHere(board, never)!, canRegister = true) {
    const onRegister = vi.fn();
    const onDismiss = vi.fn();
    render(
      <MemoryRouter>
        <div className="arena-workspace">
          <TournamentStartHere
            picks={picks}
            canRegister={canRegister}
            titleOf={(row) => row.name}
            priceOf={(row) => String(row.buyIn)}
            clockOf={() => '10:00 PM'}
            onRegister={onRegister}
            onDismiss={onDismiss}
          />
        </div>
      </MemoryRouter>
    );
    return { onRegister, onDismiss };
  }

  it('renders one arena case with both events, each a link to its own page', () => {
    mount();
    expect(screen.getByRole('heading', { name: /Start Here/ })).toBeTruthy();
    const links = screen.getAllByRole('link');
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      '/tournaments/Prime Time Free Buy (NLH)',
      '/tournaments/3 Chip Turbo (NLH)',
    ]);
    expect(
      document.querySelector('[data-start-here="paid"] .arena-ops-row__copy small')?.textContent
    ).toBe('Buy-In 3 · Starts 10:00 PM');
    expect(document.querySelector('.arena-case .arena-section-title')).toBeTruthy();
    expect(document.querySelector('[class*="sc-"], .spade-console')).toBeNull();
  });

  it("each row carries its own Register key, and the close key uses the page's dismiss", () => {
    const { onRegister, onDismiss } = mount();
    const rows = Array.from(document.querySelectorAll('li.tl-start-here__row'));
    expect(rows).toHaveLength(2);
    // One key per row, beside the link and never inside it; the free row's is lit.
    for (const row of rows) {
      expect(row.querySelectorAll('button')).toHaveLength(1);
      expect(row.querySelector('a button')).toBeNull();
      expect(row.querySelector('button')?.textContent).toBe('Register');
    }
    expect(rows[0].querySelector('.arena-ops-primary')).toBeTruthy();
    expect(rows[1].querySelector('.arena-ops-primary')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Register For 3 Chip Turbo (NLH)' }));
    expect(onRegister).toHaveBeenCalledWith('3 Chip Turbo (NLH)');
    fireEvent.click(screen.getByRole('button', { name: 'Register For Prime Time Free Buy (NLH)' }));
    expect(onRegister).toHaveBeenLastCalledWith('Prime Time Free Buy (NLH)');
    expect(onDismiss).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss Start Here' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Not Now')).toBeNull();
  });

  it('offers no Register key for an event already entered, or when the answer is unknown', () => {
    const picks = selectStartHere(
      board.map((row) =>
        row.buyIn === 0
          ? { ...row, isRegistered: true }
          : row.id === '3 Chip Turbo (NLH)'
            ? { ...row, isRegistered: null }
            : row
      ),
      never
    )!;
    mount(picks);
    expect(screen.queryAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([
      'Dismiss Start Here',
    ]);
    expect(screen.getByText('Registered')).toBeTruthy();
  });

  it('lights the paid key when the free row offers none', () => {
    const picks = selectStartHere(
      board.map((row) => (row.buyIn === 0 ? { ...row, isRegistered: true } : row)),
      never
    )!;
    mount(picks);
    const lit = document.querySelectorAll('.tl-start-here__key.arena-ops-primary');
    expect(lit).toHaveLength(1);
    expect(lit[0].querySelector('button')?.getAttribute('aria-label')).toBe(
      'Register For 3 Chip Turbo (NLH)'
    );
  });
});
