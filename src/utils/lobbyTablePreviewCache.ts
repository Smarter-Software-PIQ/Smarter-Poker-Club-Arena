/**
 * Short-lived in-memory cache of lobby table preview metadata so entering a
 * table from `ClubHomePage` (whether via `handleJoinTable`, `joinCashGame`
 * cluster redirect, `handleViewCashTable`, or MultiTable tab append) hydrates
 * `TablePage`'s frame-1 shell (`<0.05 ms`) before the `tables` REST read or
 * `/ws/multi` snapshot resolves — without mutating `handleJoinTable`'s
 * single-argument `navigate('/table/...')` contract.
 */

export interface LobbyTablePreview {
  tableId: string;
  name: string;
  smallBlind: number;
  bigBlind: number;
  maxPlayers: number;
  gameVariant: string;
  minBuyIn: number;
  maxBuyIn: number;
}

export interface LobbyTablePreviewSourceRow {
  id: string;
  name?: string | null;
  small_blind: number;
  big_blind: number;
  max_players?: number | null;
  game_variant?: string | null;
  min_buy_in?: number | null;
  max_buy_in?: number | null;
}

interface CachedPreviewEntry {
  preview: LobbyTablePreview;
  expiresAt: number;
}

const DEFAULT_PREVIEW_TTL_MS = 60_000;
const MAX_CACHED_PREVIEWS = 256;
const previewCache = new Map<string, CachedPreviewEntry>();

export function rememberLobbyTablePreviews(
  rows: readonly LobbyTablePreviewSourceRow[],
  clubName?: string | null,
  ttlMs: number = DEFAULT_PREVIEW_TTL_MS
): void {
  if (!Array.isArray(rows) || rows.length === 0) return;
  const expiresAt = Date.now() + Math.max(1_000, ttlMs);
  for (const row of rows) {
    if (!row || typeof row.id !== 'string' || row.id.length === 0) continue;
    previewCache.set(row.id, {
      preview: {
        tableId: row.id,
        name: row.name || clubName || 'Loading...',
        smallBlind: Number(row.small_blind) || 0,
        bigBlind: Number(row.big_blind) || 0,
        maxPlayers: Number(row.max_players) || 6,
        gameVariant: row.game_variant || 'NLH',
        minBuyIn: Number(row.min_buy_in ?? 0) || 0,
        maxBuyIn: Number(row.max_buy_in ?? 0) || 0,
      },
      expiresAt,
    });
  }
  if (previewCache.size > MAX_CACHED_PREVIEWS) {
    const now = Date.now();
    for (const [id, entry] of previewCache) {
      if (entry.expiresAt <= now || previewCache.size > MAX_CACHED_PREVIEWS) {
        previewCache.delete(id);
      }
      if (previewCache.size <= MAX_CACHED_PREVIEWS) break;
    }
  }
}

export function clearCachedLobbyTablePreviews(): void {
  previewCache.clear();
}

export function readLobbyTablePreview(
  tableId: string | undefined,
  navigationPreview?: Partial<LobbyTablePreview> | null
): LobbyTablePreview | undefined {
  if (
    navigationPreview &&
    typeof navigationPreview === 'object' &&
    (!navigationPreview.tableId || navigationPreview.tableId === tableId)
  ) {
    return {
      tableId: navigationPreview.tableId || tableId || '',
      name: navigationPreview.name || 'Loading...',
      smallBlind: Number(navigationPreview.smallBlind) || 0,
      bigBlind: Number(navigationPreview.bigBlind) || 0,
      maxPlayers: Number(navigationPreview.maxPlayers) || 6,
      gameVariant: navigationPreview.gameVariant || 'NLH',
      minBuyIn: Number(navigationPreview.minBuyIn ?? 0) || 0,
      maxBuyIn: Number(navigationPreview.maxBuyIn ?? 0) || 0,
    };
  }
  if (!tableId) return undefined;
  const cached = previewCache.get(tableId);
  if (!cached) return undefined;
  if (cached.expiresAt <= Date.now()) {
    previewCache.delete(tableId);
    return undefined;
  }
  return cached.preview;
}
