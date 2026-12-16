import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const src = readFileSync(path.resolve(__dirname, '../..', 'src/pages/ClubHomePage.tsx'), 'utf8');

/** The body of the row-selection callback. */
const openEntryBody = (() => {
  const start = src.indexOf('const openEntry = useCallback(');
  expect(start, 'openEntry has moved or been renamed').toBeGreaterThan(-1);
  const end = src.indexOf('preloadRoute(`/table/${entry.id}`);', start);
  expect(end, 'openEntry no longer ends by preloading the table route').toBeGreaterThan(start);
  return src.slice(start, end);
})();

describe('a tournament row opens the tournament lobby directly', () => {
  it('routes only non-satellite MTT rows to /tournaments/:id before any panel state', () => {
    const guard = openEntryBody.indexOf(
      "if (entry.kind === 'mtt' && !isSatelliteEvent(entry.raw as LobbyTournamentRow)) {"
    );
    expect(guard, 'the tournament door guard is gone from openEntry').toBeGreaterThan(-1);
    expect(openEntryBody).toContain('openTournamentLobby(entry.id);');
    // The door returns before the card: the panel must never flash first.
    const panel = openEntryBody.indexOf('setPanelOpen(true);');
    expect(panel).toBeGreaterThan(guard);
    expect(openEntryBody.slice(guard, panel)).toContain('return;');
  });

  it('never reads a status to decide', () => {
    for (const status of ['running', 'late_reg', 'completed', 'registering', 'starting_soon']) {
      expect(
        openEntryBody
          .slice(0, openEntryBody.indexOf('openTournamentLobby(entry.id);'))
          .includes(`entry.status === '${status}'`),
        `openEntry gates the tournament lobby on status '${status}' again`
      ).toBe(false);
    }
  });

  it('still spends nothing on the way to the lobby', () => {
    for (const spender of ['registerMtt(', 'handleRegister(', 'joinCashGame(', 'spinQuickJoin(']) {
      expect(
        openEntryBody.includes(spender),
        `openEntry calls ${spender}...) — selecting a row must never spend`
      ).toBe(false);
    }
  });
});

describe('cash, spin and heads-up rows still open the game lobby panel', () => {
  it('falls through to the panel for everything the guard leaves alone', () => {
    expect(openEntryBody).toContain('setSelectedId(entry.id);');
    expect(openEntryBody).toContain('setPanelOpen(true);');
  });

  it('does not route cash or spin rows away from the panel', () => {
    expect(/kind === 'cash'[^)]*\)\s*{[^}]*openTournamentLobby/s.test(openEntryBody)).toBe(false);
    expect(/kind === 'spin'/.test(openEntryBody)).toBe(false);
  });
});
