/**
 * Rainout Rescue query-parameter parser, club default builder, and World Hub
 * live-table broadcast URL helper for Club Arena HomePage and CreateClubModal.
 *
 * Validates deep links from World Hub Rainout Rescue and Table Scan bust-out
 * surfaces (`/hub/club-arena?rescue=1&table=HG-849201&format=NLH&players=9&horses=1&auto=1&title=Friday%20Poker`).
 */

export type RainoutRescueGameFormat = 'NLH' | 'PLO4' | 'PLO5' | 'PLO6' | 'MIXED' | 'MTT';

export interface RainoutRescueParams {
  active: boolean;
  tableCode: string | null;
  gameFormat: RainoutRescueGameFormat;
  expectedPlayers: number;
  playerCount: number;
  horsesEnabled: boolean;
  fillWithHorses: boolean;
  autoOpenModal: boolean;
  eventTitle: string | null;
}

export interface RainoutRescueClubDefaults {
  active: boolean;
  defaultClubName: string;
  defaultDescription: string;
  gameFormat: RainoutRescueGameFormat;
  recommendedVariantLabel: string;
  playerCount: number;
  fillWithHorses: boolean;
  tableCode: string | null;
}

export interface CreateClubRescueDefaults {
  active?: boolean;
  defaultClubName: string;
  defaultDescription: string;
  gameFormat: string;
  recommendedVariantLabel?: string;
  playerCount: number;
  fillWithHorses: boolean;
  tableCode: string | null;
}

export interface CreatedRescueClubReceipt {
  id: string;
  clubCode: string;
  name: string;
  tableCode: string | null;
  inviteUrl: string;
  broadcastUrl: string | null;
}

export const RAINOUT_RESCUE_QUERY_KEYS = [
  'rescue',
  'table',
  'format',
  'players',
  'horses',
  'auto',
  'title',
] as const;

const VALID_TABLE_CODE_RE = /^[A-Z0-9]{2,10}(?:-[A-Z0-9]{2,16})+$/;
const MAX_TABLE_CODE_LENGTH = 24;
const NUMERIC_STRING_RE = /^-?\d+(?:\.\d+)?$/;
const DEFAULT_EXPECTED_PLAYERS = 9;
const MIN_EXPECTED_PLAYERS = 2;
const MAX_EXPECTED_PLAYERS = 200;
const MAX_EVENT_TITLE_LENGTH = 48;
const MAX_CLUB_NAME_LENGTH = 30;
const MAX_CLUB_DESCRIPTION_LENGTH = 180;
const WORLD_HUB_WEB_ORIGIN = 'https://smarter.poker';
const CLUB_ARENA_JOIN_BASE = 'https://smarter.poker/hub/club-arena';

function parseBooleanFlag(value: string | null): boolean {
  if (value == null) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === '1' || normalized === 'true';
}

function sanitizeTableCode(rawTable: string | null | undefined): string | null {
  if (!rawTable) return null;
  const candidate = rawTable.trim().toUpperCase();
  if (candidate.length > MAX_TABLE_CODE_LENGTH) return null;
  return VALID_TABLE_CODE_RE.test(candidate) ? candidate : null;
}

function hasControlChars(input: string): boolean {
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function replaceControlCharsWithSpace(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    out += code < 32 || code === 127 ? ' ' : input[i];
  }
  return out;
}

function sanitizeEventTitle(rawTitle: string | null | undefined): string | null {
  if (!rawTitle) return null;
  const trimmed = rawTitle.trim();
  if (!trimmed) return null;
  if (/[<>`]/.test(trimmed) || /javascript\s*:/i.test(trimmed) || /\bon[a-z]+\s*=/i.test(trimmed)) {
    return null;
  }
  const cleaned = replaceControlCharsWithSpace(trimmed)
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_EVENT_TITLE_LENGTH)
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

function normalizeGameFormat(rawFormat: string | null | undefined): RainoutRescueGameFormat {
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
    case 'mixed':
    case 'mix':
    case 'mixedgame':
    case 'mixedgames':
    case 'horse':
      return 'MIXED';
    case 'mtt':
    case 'tournament':
      return 'MTT';
    default:
      return 'NLH';
  }
}

function variantLabelForFormat(format: RainoutRescueGameFormat): string {
  switch (format) {
    case 'NLH':
      return "No-Limit Hold'em";
    case 'PLO4':
      return '4-Card Pot-Limit Omaha';
    case 'PLO5':
      return '5-Card Pot-Limit Omaha';
    case 'PLO6':
      return '6-Card Pot-Limit Omaha';
    case 'MIXED':
      return "Mixed Hold'em And Omaha";
    case 'MTT':
      return 'Multi-Table Tournament';
  }
}

function clampExpectedPlayers(rawPlayers: string | number | null | undefined): number {
  if (rawPlayers == null) return DEFAULT_EXPECTED_PLAYERS;
  if (typeof rawPlayers === 'number') {
    if (!Number.isFinite(rawPlayers)) return DEFAULT_EXPECTED_PLAYERS;
    return Math.min(MAX_EXPECTED_PLAYERS, Math.max(MIN_EXPECTED_PLAYERS, Math.trunc(rawPlayers)));
  }
  const trimmed = rawPlayers.trim();
  if (!trimmed || !NUMERIC_STRING_RE.test(trimmed)) return DEFAULT_EXPECTED_PLAYERS;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return DEFAULT_EXPECTED_PLAYERS;
  const integer = Math.trunc(parsed);
  return Math.min(MAX_EXPECTED_PLAYERS, Math.max(MIN_EXPECTED_PLAYERS, integer));
}

function buildSafeClubName(eventTitle: string | null, tableCode: string | null): string {
  if (eventTitle) {
    const suffix = ' Online Club';
    const full = `${eventTitle}${suffix}`;
    if (full.length <= MAX_CLUB_NAME_LENGTH) return full;
    const maxTitleChars = MAX_CLUB_NAME_LENGTH - suffix.length;
    const shortened = eventTitle.slice(0, maxTitleChars).trim();
    return shortened.length > 0 ? `${shortened}${suffix}` : 'Rainout Rescue Poker Club';
  }
  if (tableCode) {
    const full = `Table ${tableCode} Rescue Club`;
    if (full.length <= MAX_CLUB_NAME_LENGTH) return full;
    const compact = `${tableCode} Rescue Club`;
    if (compact.length <= MAX_CLUB_NAME_LENGTH) return compact;
    return compact.slice(0, MAX_CLUB_NAME_LENGTH).trim();
  }
  return 'Rainout Rescue Poker Club';
}

export function parseRainoutRescueParams(searchParams: URLSearchParams): RainoutRescueParams {
  const players = clampExpectedPlayers(searchParams.get('players'));
  const horses = parseBooleanFlag(searchParams.get('horses'));
  return {
    active: parseBooleanFlag(searchParams.get('rescue')),
    tableCode: sanitizeTableCode(searchParams.get('table')),
    gameFormat: normalizeGameFormat(searchParams.get('format')),
    expectedPlayers: players,
    playerCount: players,
    horsesEnabled: horses,
    fillWithHorses: horses,
    autoOpenModal: parseBooleanFlag(searchParams.get('auto')),
    eventTitle: sanitizeEventTitle(searchParams.get('title')),
  };
}

export function stripRainoutRescueParams(searchParams: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(searchParams);
  for (const key of RAINOUT_RESCUE_QUERY_KEYS) {
    next.delete(key);
  }
  return next;
}

export interface RainoutRescueDefaultsInput {
  active?: boolean;
  tableCode?: string | null;
  gameFormat?: string | null;
  playerCount?: number | null;
  expectedPlayers?: number | null;
  fillWithHorses?: boolean | null;
  horsesEnabled?: boolean | null;
  eventTitle?: string | null;
}

export function buildRainoutRescueClubDefaults(
  params: RainoutRescueDefaultsInput
): RainoutRescueClubDefaults {
  const tableCode = sanitizeTableCode(params.tableCode ?? null);
  const eventTitle = sanitizeEventTitle(params.eventTitle ?? null);
  const gameFormat = normalizeGameFormat(params.gameFormat ?? null);
  const recommendedVariantLabel = variantLabelForFormat(gameFormat);
  const playerCount = clampExpectedPlayers(params.playerCount ?? params.expectedPlayers ?? null);
  const fillWithHorses = Boolean(params.fillWithHorses ?? params.horsesEnabled ?? false);
  const defaultClubName = buildSafeClubName(eventTitle, tableCode);

  const originClause =
    eventTitle && tableCode
      ? `Online backup room for ${eventTitle} (Table ${tableCode}).`
      : eventTitle
        ? `Online backup room for ${eventTitle}.`
        : tableCode
          ? `Online backup room for live Table ${tableCode}.`
          : 'Private online backup room for live poker night.';
  const specClause = fillWithHorses
    ? `Configured for ${playerCount}-Max ${gameFormat} (${recommendedVariantLabel}) with AI Horses ready to fill open seats.`
    : `Configured for ${playerCount}-Max ${gameFormat} (${recommendedVariantLabel}).`;
  const combinedDescription = `${originClause} ${specClause}`;
  const defaultDescription =
    combinedDescription.length <= MAX_CLUB_DESCRIPTION_LENGTH
      ? combinedDescription
      : `${originClause} Configured for ${playerCount}-Max ${gameFormat}${fillWithHorses ? ' with AI Horses ready.' : '.'}`.slice(
          0,
          MAX_CLUB_DESCRIPTION_LENGTH
        );

  return {
    active: params.active ?? true,
    defaultClubName,
    defaultDescription,
    gameFormat,
    recommendedVariantLabel,
    playerCount,
    fillWithHorses,
    tableCode,
  };
}

export function buildClubArenaInviteUrl(clubJoinUrlOrCode: string | number): string | null {
  const raw = String(clubJoinUrlOrCode ?? '').trim();
  if (!raw || /[<>`\\]/.test(raw) || hasControlChars(raw)) return null;

  if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw);
      if (parsed.origin !== WORLD_HUB_WEB_ORIGIN) return null;
      if (
        !parsed.pathname.startsWith('/hub/club-arena') &&
        !parsed.pathname.startsWith('/clubs/')
      ) {
        return null;
      }
      return `${WORLD_HUB_WEB_ORIGIN}${parsed.pathname}${parsed.search}`;
    } catch {
      return null;
    }
  }

  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith('//')) {
    return null;
  }

  if (raw.startsWith('/')) {
    if (!raw.startsWith('/hub/club-arena') && !raw.startsWith('/clubs/')) {
      return null;
    }
    return `${WORLD_HUB_WEB_ORIGIN}${raw}`;
  }

  return `${CLUB_ARENA_JOIN_BASE}?join=${encodeURIComponent(raw)}`;
}

export function buildWorldHubRescueReturnUrl(
  tableCode: string | null | undefined,
  clubJoinUrlOrCode: string | number | null | undefined
): string | null {
  const validTableCode = sanitizeTableCode(tableCode ?? null);
  if (!validTableCode || clubJoinUrlOrCode == null) return null;
  const clubJoinUrl = buildClubArenaInviteUrl(clubJoinUrlOrCode);
  if (!clubJoinUrl) return null;
  return `${WORLD_HUB_WEB_ORIGIN}/tv/${encodeURIComponent(validTableCode)}?rescueUrl=${encodeURIComponent(clubJoinUrl)}`;
}
