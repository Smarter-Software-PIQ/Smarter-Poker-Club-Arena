/**
 * Rainout Rescue query-parameter parser and sanitizer for Club Arena HomePage.
 *
 * Validates deep links from World Hub Rainout Rescue and Table Scan bust-out
 * surfaces (`/hub/club-arena?rescue=1&table=HG-849201&format=NLH&players=9&horses=1`).
 */

export type RainoutRescueGameFormat = 'NLH' | 'PLO4' | 'PLO5' | 'PLO6' | 'MTT';

export interface RainoutRescueParams {
  active: boolean;
  tableCode: string | null;
  gameFormat: RainoutRescueGameFormat;
  expectedPlayers: number;
  horsesEnabled: boolean;
}

export const RAINOUT_RESCUE_QUERY_KEYS = [
  'rescue',
  'table',
  'format',
  'players',
  'horses',
] as const;

const VALID_TABLE_CODE_RE = /^[A-Z]{2,4}-[A-Z0-9]{3,16}$/;
const NUMERIC_STRING_RE = /^-?\d+(?:\.\d+)?$/;
const DEFAULT_EXPECTED_PLAYERS = 9;
const MIN_EXPECTED_PLAYERS = 2;
const MAX_EXPECTED_PLAYERS = 200;

function parseBooleanFlag(value: string | null): boolean {
  if (value == null) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === '1' || normalized === 'true';
}

function sanitizeTableCode(rawTable: string | null): string | null {
  if (!rawTable) return null;
  const candidate = rawTable.trim().toUpperCase();
  return VALID_TABLE_CODE_RE.test(candidate) ? candidate : null;
}

function normalizeGameFormat(rawFormat: string | null): RainoutRescueGameFormat {
  if (!rawFormat) return 'NLH';
  const token = rawFormat
    .trim()
    .toLowerCase()
    .replace(/[\s'_-]+/g, '');
  switch (token) {
    case 'nlh':
    case 'nlhe':
    case 'holdem':
    case 'texasholdem':
      return 'NLH';
    case 'plo':
    case 'plo4':
    case 'omaha':
    case 'omaha4':
      return 'PLO4';
    case 'plo5':
    case 'omaha5':
      return 'PLO5';
    case 'plo6':
    case 'omaha6':
      return 'PLO6';
    case 'mtt':
    case 'tournament':
      return 'MTT';
    default:
      return 'NLH';
  }
}

function clampExpectedPlayers(rawPlayers: string | null): number {
  if (rawPlayers == null) return DEFAULT_EXPECTED_PLAYERS;
  const trimmed = rawPlayers.trim();
  if (!trimmed || !NUMERIC_STRING_RE.test(trimmed)) return DEFAULT_EXPECTED_PLAYERS;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return DEFAULT_EXPECTED_PLAYERS;
  const integer = Math.trunc(parsed);
  return Math.min(MAX_EXPECTED_PLAYERS, Math.max(MIN_EXPECTED_PLAYERS, integer));
}

export function parseRainoutRescueParams(searchParams: URLSearchParams): RainoutRescueParams {
  return {
    active: parseBooleanFlag(searchParams.get('rescue')),
    tableCode: sanitizeTableCode(searchParams.get('table')),
    gameFormat: normalizeGameFormat(searchParams.get('format')),
    expectedPlayers: clampExpectedPlayers(searchParams.get('players')),
    horsesEnabled: parseBooleanFlag(searchParams.get('horses')),
  };
}

export function stripRainoutRescueParams(searchParams: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(searchParams);
  for (const key of RAINOUT_RESCUE_QUERY_KEYS) {
    next.delete(key);
  }
  return next;
}
