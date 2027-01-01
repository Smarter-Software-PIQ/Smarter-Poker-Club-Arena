import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import LobbyTable from '../../src/components/lobby/LobbyTable';
import { tournamentEntry, type LobbyTournamentRow } from '../../src/components/lobby/lobbyEntries';
import { formatCardStartTime } from '../../src/components/lobby/cardStartTime';

vi.mock('../../src/hooks/useSpinTierAvailability', () => ({
  useSpinTierAvailability: () => null,
}));
vi.mock('../../src/services/tableWarmup', () => ({
  warmTable: vi.fn(),
  observeLobbyTableWarmups: () => () => undefined,
}));

const NOW = Date.parse('2026-11-01T18:00:00Z');
const START = '2026-11-04T05:15:08.000Z';
const LOCAL_START = formatCardStartTime(START, NOW)!;

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mount(width: number, overrides: Partial<LobbyTournamentRow> = {}) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('max-width') ? width <= 660 : false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  const source: LobbyTournamentRow = {
    id: 'future-tournament',
    name: 'Nightly 10K (NLH)',
    game_type: 'NLH',
    format_contract: 'mtt-v2',
    buy_in_amount: 35,
    buy_in_fee: 0,
    guaranteed_prize: 10000,
    start_time: START,
    status: 'REGISTERING',
    current_players: 2,
    max_players: null,
    starting_chips: 20000,
    ...overrides,
  };
  const onSelect = vi.fn();
  const onActivate = vi.fn();
  const onRegister = vi.fn();
  render(
    <MemoryRouter>
      <LobbyTable
        entries={[tournamentEntry(source, 'mtt')]}
        category="MTT"
        selectedId={null}
        onSelect={onSelect}
        onActivate={onActivate}
        ctx={{
          favoriteIds: new Set(),
          seatedIds: new Set(),
          registeredIds: new Set(),
          waitlistedIds: new Set(),
          onRegister,
        }}
      />
    </MemoryRouter>
  );
  return { onSelect, onActivate, onRegister };
}

describe('exact start time is touch-accessible on the real lobby row', () => {
  it.each([
    ['compact', 393, '.compact-lobby'],
    ['wide', 1280, '.lobby-table-wrap'],
  ] as const)(
    '%s switches the clock without selecting or activating a tournament',
    (_, width, selector) => {
      const actions = mount(width);
      const board = document.querySelector(selector);
      expect(board).not.toBeNull();
      const ui = within(board as HTMLElement);
      const showExact = ui.getByRole('button', { name: 'Show Exact Start Time' });
      expect(showExact).toHaveAttribute('aria-pressed', 'false');
      expect(within(showExact).getByText('2d 11h', { selector: 'strong' })).toBeInTheDocument();
      // The label carries the start in the viewer's own zone.
      expect(within(showExact).getByText(`Starts ${LOCAL_START}`)).toBeInTheDocument();
      expect(showExact).not.toHaveTextContent('59:15:08');

      fireEvent.click(showExact);
      const showCountdown = ui.getByRole('button', { name: 'Show Countdown' });
      expect(showCountdown).toHaveAttribute('aria-pressed', 'true');
      const time = showCountdown.querySelector('time');
      expect(time).toHaveAttribute('datetime', START);
      const instant = new Date(START);
      expect(showCountdown).toHaveTextContent(
        instant.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
      );
      expect(showCountdown).toHaveTextContent(
        instant.toLocaleTimeString('en-US', {
          hour: 'numeric',
          minute: '2-digit',
          timeZoneName: 'short',
        })
      );
      expect(showCountdown).toHaveAttribute(
        'title',
        instant.toLocaleString('en-US', { dateStyle: 'full', timeStyle: 'long' })
      );
      expect(within(showCountdown).queryByText('2d 11h')).toBeNull();

      fireEvent.click(showCountdown);
      const restored = ui.getByRole('button', { name: 'Show Exact Start Time' });
      expect(within(restored).getByText('2d 11h', { selector: 'strong' })).toBeInTheDocument();
      expect(restored).toHaveAttribute('aria-pressed', 'false');
      fireEvent.doubleClick(restored);
      for (const action of Object.values(actions)) expect(action).not.toHaveBeenCalled();
    }
  );
});

describe('the local start time prints on the card beside the countdown', () => {
  const boards = [
    ['compact', 393, '.compact-lobby'],
    ['wide', 1280, '.lobby-table-wrap'],
  ] as const;

  it('names another day, in the viewer zone', () => {
    expect(LOCAL_START).toMatch(/^(Tue|Wed) \d{1,2}:\d{2} (AM|PM)$/);
  });

  it.each(boards)('%s: the countdown label carries it', (_, width, selector) => {
    mount(width);
    const board = document.querySelector(selector) as HTMLElement;
    const clock = board.querySelector('.premium-lobby-clock') as HTMLElement;
    expect(clock).toHaveAttribute('data-start-label', 'true');
    expect(clock.querySelector('.premium-lobby-clock__label')).toHaveTextContent(
      `Starts ${LOCAL_START}`
    );
    expect(clock.querySelector('.premium-lobby-clock__value')).toHaveTextContent('2d 11h');
  });

  it.each(boards)(
    '%s: a running event in late registration invents no start time',
    (_, width, selector) => {
      const started = new Date(NOW - 10 * 60_000).toISOString();
      mount(width, {
        status: 'RUNNING',
        start_time: started,
        started_at: started,
        late_reg_mins: 60,
      } as Partial<LobbyTournamentRow>);
      const board = document.querySelector(selector) as HTMLElement;
      expect(board.querySelector('[data-start-label]')).toBeNull();
      expect(board.querySelector('.premium-lobby-clock__label')).toHaveTextContent('Late Reg Ends');
      expect(board.textContent).not.toMatch(/Starts \d/);
    }
  );

  it('the countdown keeps ticking under the label', () => {
    vi.setSystemTime(Date.parse(START) - 90_000);
    mount(393);
    const value = () =>
      document.querySelector('.compact-lobby .premium-lobby-clock__value')?.textContent;
    expect(value()).toBe('1:30');
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(value()).toBe('1:28');
  });

  it('one layout only: no switch, second cell or art chip is left in the source', async () => {
    const { readFileSync } = await import('node:fs');
    const source = [
      'LobbyTable.tsx',
      'PremiumMttRows.css',
      'cardStartTime.ts',
      'lobbyCardContext.ts',
    ]
      .map((file) => readFileSync(`src/components/lobby/${file}`, 'utf8'))
      .join('\n');
    expect(source).not.toMatch(
      /startTimeLayout|CARD_START_TIME_LAYOUT|lt-start-chip|premium-lobby-start-time|lt-name__startpart/
    );
  });

  it('the countdown is centred under the label on the card', async () => {
    const { readFileSync } = await import('node:fs');
    const css = readFileSync('src/components/lobby/PremiumMttRows.css', 'utf8');
    const rules = [
      ...css.matchAll(
        /\.has-premium-chassis tbody tr\[data-mtt-artwork\] \+ tr\[data-id\] \.premium-lobby-clock \{([^}]*)\}/g
      ),
    ].map((match) => match[1]);
    // The last rule wins: the clock hugs its longer line and centres the other on it.
    const last = rules.at(-1) ?? '';
    expect(last).toMatch(/width:\s*max-content/);
    expect(last).toMatch(/align-items:\s*center/);
    expect(last).toMatch(/text-align:\s*center/);
  });
});
