import type { DiamondGame } from '../services/DiamondGamesService';

/**
 * What the game is built to return, when the server tells an operator: the live Plinko
 * table's own figure. Null otherwise. The operator page ships in the same public files
 * as the game pages, so it may hold no figure of its own (owner rulings 2026-12-22 and
 * 2026-12-24). Crash has no one figure: its console says that the return depends on the
 * cash-out target.
 */
export function designedReturn(
  game: Exclude<DiamondGame, 'crash'>,
  tables: ReadonlyArray<{ spec_rtp: number | null; activated_at: string | null }> | undefined
): number | null {
  if (game === 'plinko') {
    // The table activated last is the one the board is dropping on now.
    let live: { spec_rtp: number | null; activated_at: string | null } | null = null;
    for (const t of tables ?? []) {
      if (!t.activated_at || t.spec_rtp === null) continue;
      if (!live || (live.activated_at ?? '') < t.activated_at) live = t;
    }
    if (live?.spec_rtp != null) return live.spec_rtp;
  }
  return null;
}
