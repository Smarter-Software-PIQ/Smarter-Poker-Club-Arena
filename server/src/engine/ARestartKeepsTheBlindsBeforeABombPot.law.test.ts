/**
 * A RESTART KEEPS THE BLINDS OF THE LAST HAND THAT POSTED THEM (2026-12-31,
 * from PR #3892).
 *
 * Nobody posts a blind in a bomb pot, so the live rotation leaves its anchors
 * on the hand before. The restart restore read only the latest hand and walked
 * the bomb pot's button to a big blind nobody had posted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  reads: 0,
  blindError: false,
}));

vi.mock('../services/supabase/client.js', () => {
  const from = () => {
    let noBomb = false;
    const query = {
      select: () => query,
      eq: () => query,
      is: () => {
        noBomb = true;
        return query;
      },
      order: () => query,
      limit: async (n: number) => {
        db.reads += 1;
        if (noBomb && db.blindError) return { data: null, error: { message: 'read refused' } };
        const rows = noBomb ? db.rows.filter((r) => r.bomb_pot == null) : db.rows;
        return { data: rows.slice(0, n), error: null };
      },
    };
    return query;
  };
  return { supabase: { from }, maintenanceSupabase: { from } };
});
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));
const { ServerTableEngine } = await import('./ServerTableEngine.js');

const seats = [1, 2, 3, 4].map((seat) => ({ seat, userId: `u${seat}` }));
const post = (seat: number, action: 'sb' | 'bb') => ({ seat, action, origin: 'forced' });
const hand = (button: number, sb: number | null, bb: number): Row => ({
  button_seat: button,
  players: seats,
  actions: [...(sb ? [post(sb, 'sb')] : []), post(bb, 'bb')],
  bomb_pot: null,
});
const bombPot = (button: number): Row => ({
  button_seat: button,
  players: seats,
  actions: [],
  bomb_pot: { ante: 5 },
});

async function restored(rows: Row[]) {
  db.rows = rows;
  const engine = new ServerTableEngine('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee') as any;
  await engine.restoreButtonFromHistory();
  return {
    button: engine.lastButtonSeat,
    sb: engine.lastSmallBlindSeat,
    bb: engine.lastBigBlindSeat,
  };
}

beforeEach(() => {
  db.reads = 0;
  db.blindError = false;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('the button and blinds a table takes back after a restart', () => {
  it('keeps the posted blinds across one bomb pot and the bomb pot button', async () => {
    expect(await restored([bombPot(2), hand(1, 2, 3)])).toEqual({ button: 2, sb: 2, bb: 3 });
  });

  it('looks past any number of bomb pots in a row', async () => {
    expect(await restored([bombPot(4), bombPot(3), bombPot(2), hand(1, 2, 3)])).toEqual({
      button: 4,
      sb: 2,
      bb: 3,
    });
  });

  it('finds a dead small blind across a bomb pot between the two hands', async () => {
    // The last hand's small blind was dead: it sat where the hand before posted its big blind.
    expect(await restored([hand(2, null, 4), bombPot(1), hand(1, 2, 3)])).toEqual({
      button: 2,
      sb: 3,
      bb: 4,
    });
  });

  it('restores the button and invents no blind when the blinds cannot be read', async () => {
    db.blindError = true;
    expect(await restored([bombPot(2), hand(1, 2, 3)])).toEqual({ button: 2, sb: 0, bb: 0 });
  });

  it('reads an ordinary table once', async () => {
    expect(await restored([hand(1, 2, 3), hand(4, 1, 2)])).toEqual({ button: 1, sb: 2, bb: 3 });
    expect(db.reads).toBe(1);
  });
});
