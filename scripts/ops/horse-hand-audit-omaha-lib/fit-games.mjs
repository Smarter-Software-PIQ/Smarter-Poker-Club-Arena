// The games a range-table fit (../omaha-facing-bet-range-fit.mjs) may name, kept here so tests can read them
// without starting the fit's command line.
/** The games a fit may name. The engine's tables are PLO4/PLO5 (the default); PLO6 is fitted only for the hand audit. */
export const FIT_GAMES = ['plo4', 'plo5', 'plo6'];
export const DEFAULT_FIT_GAMES = ['plo4', 'plo5'];
/** --games a,b (default plo4,plo5). Anything outside FIT_GAMES is refused. */
export function fitGames(raw) {
  if (raw === undefined || raw === null) return DEFAULT_FIT_GAMES.slice();
  const g = String(raw)
    .split(',')
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
  if (!g.length || g.some((x) => !FIT_GAMES.includes(x)))
    throw new Error(`--games takes ${FIT_GAMES.join(',')}`);
  return [...new Set(g)];
}
/** hole-card counts a shown hand may have in a fit over `games` */
export const fitHoleCounts = (games) => games.map((g) => Number(g.slice(3)));
