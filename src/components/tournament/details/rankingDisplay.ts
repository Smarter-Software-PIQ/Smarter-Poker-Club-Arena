/**
 * Pure formatting and derivation helpers for Tournament Ranking rows, headers,
 * Watch modal table peeks, search matching, and stable numeral layout widths.
 *
 * Extracted so every formatting rule (sub-10 BB precision, blind header text,
 * table-peek aggregation, stable column width, localStorage preference) is
 * deterministic and directly unit-testable without mocking a full lobby tree.
 */
import { chipsCompact, isPlayerOut, type TournamentEntry, type TournamentTable } from './types';

export type RankingDisplayMode = 'chips' | 'bb';

const DISPLAY_MODE_STORAGE_KEY = 'ca.ranking.displayMode';

export interface FormattedRankingBB {
  text: string;
  /** True below 10 BB so short stacks receive the house refusal-red tint. */
  isShort: boolean;
}

/**
 * Format a player's stack in Big Blinds.
 * - Below 10 BB: 1 decimal place (dropping `.0` for exact integers so `"5 BB"`
 *   stays crisp and compact), and `"< 0.1 BB"` for tiny positive dust stacks.
 * - 10 BB and above: whole Big Blinds with locale grouping (`"20 BB"`, `"154 BB"`).
 * - Returns null when no valid positive Big Blind is known.
 */
export function formatRankingBB(stack: number, bigBlind: number): FormattedRankingBB | null {
  const validBB = Number.isFinite(bigBlind) && bigBlind > 0 ? bigBlind : 0;
  if (validBB <= 0) return null;
  const safeStack = Number.isFinite(stack) && stack > 0 ? stack : 0;
  if (safeStack <= 0) return { text: '0 BB', isShort: true };

  const exact = safeStack / validBB;
  if (exact < 10) {
    const tenth = Math.floor(exact * 10) / 10;
    if (tenth < 0.1) return { text: '< 0.1 BB', isShort: true };
    const formatted = Number.isInteger(tenth) ? String(tenth) : tenth.toFixed(1);
    return { text: `${formatted} BB`, isShort: true };
  }

  return { text: `${Math.trunc(exact).toLocaleString()} BB`, isShort: false };
}

/**
 * Compact current-blind summary for the Ranking header so every BB figure on
 * the board immediately shows the level and blind denominator behind it.
 */
export function formatRankingBlindHeader(
  levelIndex: number,
  smallBlind: number,
  bigBlind: number,
  ante: number,
  isBba: boolean
): string | null {
  const validBB = Number.isFinite(bigBlind) && bigBlind > 0 ? bigBlind : 0;
  if (validBB <= 0) return null;
  const validSB = Number.isFinite(smallBlind) && smallBlind > 0 ? smallBlind : 0;
  const validAnte = Number.isFinite(ante) && ante > 0 ? ante : 0;

  const levelPart = Number.isInteger(levelIndex) && levelIndex >= 0 ? `Lv ${levelIndex + 1}` : '';
  const blindsPart =
    validSB > 0
      ? `${chipsCompact(validSB)}/${chipsCompact(validBB)}`
      : `BB ${chipsCompact(validBB)}`;
  const antePart =
    validAnte > 0
      ? isBba
        ? ` (${chipsCompact(validAnte)} BBA)`
        : ` (${chipsCompact(validAnte)} Ante)`
      : '';

  return levelPart ? `${levelPart} · ${blindsPart}${antePart}` : `${blindsPart}${antePart}`;
}

/** Express a stack relative to field average (`"128% Avg"`), or null when unavailable. */
export function formatAvgPct(stack: number, avgStack: number): string | null {
  if (!Number.isFinite(stack) || !Number.isFinite(avgStack) || avgStack <= 0 || stack <= 0) {
    return null;
  }
  return `${Math.round((stack / avgStack) * 100)}% Avg`;
}

/**
 * Compute a stable minimum pixel width for `.rk-nums` based on the chip leader's
 * formatted length, preventing horizontal jitter when stacks cross digit
 * boundaries during live updates while keeping a strict upper cap for 375px screens.
 */
export function computeRankingNumsMinWidthPx(leaderChips: number, bigBlind: number): number {
  const safeLeader = Number.isFinite(leaderChips) && leaderChips > 0 ? Math.trunc(leaderChips) : 0;
  const chipChars = Math.max(5, safeLeader.toLocaleString().length);
  const validBB = Number.isFinite(bigBlind) && bigBlind > 0 ? bigBlind : 0;
  const bbChars =
    validBB > 0 && safeLeader > 0
      ? Math.max(5, `${Math.trunc(safeLeader / validBB).toLocaleString()} BB`.length)
      : 5;
  return Math.min(120, Math.max(76, Math.round(Math.max(chipChars * 9.5, bbChars * 7.2))));
}

export interface TablePeekSummary {
  seatedCount: number;
  maxSeats: number;
  avgStack: number;
  avgBB: string | null;
  otherPlayers: string[];
}

/**
 * Build a zero-query table summary for the Watch confirmation modal from the
 * already-loaded entries and tables props.
 */
export function summarizeTablePeek(
  tableId: string | null | undefined,
  subjectUserId: string,
  entries: readonly TournamentEntry[],
  tables: readonly TournamentTable[],
  bigBlind: number
): TablePeekSummary | null {
  if (!tableId) return null;
  const seated = entries.filter((e) => !isPlayerOut(e) && e.table_id === tableId);
  if (seated.length === 0) return null;

  const table = tables.find((t) => t.id === tableId);
  const totalChips = seated.reduce(
    (sum, e) =>
      sum + (Number.isFinite(Number(e.chips)) && Number(e.chips) > 0 ? Number(e.chips) : 0),
    0
  );
  const avgStack = Math.trunc(totalChips / seated.length);
  const bb = formatRankingBB(avgStack, bigBlind);
  const otherPlayers = [...seated]
    .filter((e) => e.user_id !== subjectUserId)
    .sort((a, b) => (Number(b.chips) || 0) - (Number(a.chips) || 0))
    .slice(0, 3)
    .map((e) => e.username)
    .filter(Boolean);

  return {
    seatedCount: seated.length,
    maxSeats: table?.max_players && table.max_players > 0 ? table.max_players : seated.length,
    avgStack,
    avgBB: bb?.text ?? null,
    otherPlayers,
  };
}

/** Case-insensitive match against player username, table label, or player code. */
export function matchesRankingSearch(
  entry: TournamentEntry,
  tableName: string | undefined,
  rawQuery: string
): boolean {
  // Payouts retain the complete field for prize arithmetic. Even a
  // table-name match must not surface an excluded player's result.
  if (entry.unlisted) return false;
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  if ((entry.username || '').toLowerCase().includes(q)) return true;
  if (tableName && tableName.toLowerCase().includes(q)) return true;
  if (entry.player_code && entry.player_code.toLowerCase().includes(q)) return true;
  return false;
}

export function readRankingDisplayMode(): RankingDisplayMode {
  try {
    const saved = window.localStorage?.getItem(DISPLAY_MODE_STORAGE_KEY);
    return saved === 'bb' ? 'bb' : 'chips';
  } catch {
    return 'chips';
  }
}

export function writeRankingDisplayMode(mode: RankingDisplayMode): void {
  try {
    window.localStorage?.setItem(DISPLAY_MODE_STORAGE_KEY, mode);
  } catch {
    // Private browsing or unavailable storage — preference stays in memory for this session.
  }
}
