/**
 * Rainout Rescue & Year-Round Online Warmup Club query-parameter parser,
 * club default builder, and World Hub live-table broadcast URL helper for
 * Club Arena HomePage and CreateClubModal.
 *
 * Validates deep links from World Hub Rainout Rescue, Year-Round Warmup &
 * Off-Night Club, and Table Scan bust-out surfaces:
 * - `/hub/club-arena?rescue=1&table=HG-849201&format=NLH&players=9&horses=1&auto=1&title=Friday%20Poker`
 * - `/hub/club-arena?warmup=1&table=BL-ATX-01&format=NLH&players=9&horses=1&auto=1&title=Thursday%20Bar%20League`
 */

export type RainoutRescueGameFormat = 'NLH' | 'PLO4' | 'PLO5' | 'PLO6' | 'MIXED' | 'MTT';

export type RainoutArrivalMode = 'rescue' | 'warmup';

export interface RainoutRescueParams {
  active: boolean;
  mode: RainoutArrivalMode;
  arrivalMode: RainoutArrivalMode;
  tableCode: string | null;
  gameFormat: RainoutRescueGameFormat;
  expectedPlayers: number;
  playerCount: number;
  horsesEnabled: boolean;
  fillWithHorses: boolean;
  autoOpenModal: boolean;
  eventTitle: string | null;
  suggestedClubName: string;
}

export interface RainoutRescueClubDefaults {
  active: boolean;
  mode: RainoutArrivalMode;
  defaultClubName: string;
  suggestedClubName: string;
  defaultDescription: string;
  gameFormat: RainoutRescueGameFormat;
  recommendedVariantLabel: string;
  playerCount: number;
  fillWithHorses: boolean;
  tableCode: string | null;
}

export interface CreateClubRescueDefaults {
  active?: boolean;
  mode?: RainoutArrivalMode;
  defaultClubName: string;
  suggestedClubName?: string;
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
  mode?: RainoutArrivalMode;
}

export const RAINOUT_RESCUE_QUERY_KEYS = [
  'rescue',
  'rainout',
  'warmup',
  'table',
  'format',
  'players',
  'horses',
  'auto',
  'title',
  'org',
] as const;

export const EXPLICIT_ARRIVAL_INTENT_KEYS = [
  'join',
  'c',
  'club',
  'clubId',
  'rescue',
  'rainout',
  'warmup',
  'return_clock',
  'create',
  'invite',
] as const;

export function hasExplicitArrivalIntent(rawSearch: string): boolean {
  if (!rawSearch || rawSearch.length <= 1) return false;
  const params = new URLSearchParams(rawSearch);
  return EXPLICIT_ARRIVAL_INTENT_KEYS.some((key) => {
    const value = params.get(key);
    if (value === null) return false;
    const trimmed = value.trim();
    if (!trimmed) return false;
    if (key === 'rescue' || key === 'rainout' || key === 'warmup') {
      const normalized = trimmed.toLowerCase();
      return normalized === '1' || normalized === 'true';
    }
    if (key === 'return_clock') {
      return /^[A-Z0-9_-]{3,24}$/i.test(trimmed);
    }
    return true;
  });
}

const VALID_TABLE_CODE_RE = /^[A-Z0-9]{2,10}(?:-[A-Z0-9]{2,16})+$/;
const MAX_TABLE_CODE_LENGTH = 24;
const NUMERIC_STRING_RE = /^-?\d+(?:\.\d+)?$/;
const DEFAULT_EXPECTED_PLAYERS = 9;
const MIN_EXPECTED_PLAYERS = 2;
const MAX_EXPECTED_PLAYERS = 200;
const MAX_EVENT_TITLE_LENGTH = 48;
const MAX_CLUB_NAME_LENGTH = 30;
const MAX_SUGGESTED_CLUB_NAME_LENGTH = 36;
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

function shortenTitleForSuffix(title: string, maxChars: number): string {
  if (maxChars <= 0) return '';
  if (title.length <= maxChars) return title;
  const rawSlice = title.slice(0, maxChars);
  const nextChar = title[maxChars];
  if (!nextChar || nextChar === ' ') return rawSlice.trim();
  const lastSpace = rawSlice.lastIndexOf(' ');
  if (lastSpace >= 4) {
    return rawSlice.slice(0, lastSpace).trim();
  }
  return rawSlice.trim();
}

function buildClubNameForMode(
  eventTitle: string | null,
  tableCode: string | null,
  mode: RainoutArrivalMode,
  maxLength: number
): string {
  if (mode === 'warmup') {
    const fallback =
      maxLength >= 32 ? 'Smarter Poker Online Warmup Club' : 'Smarter Poker Warmup Club';
    if (eventTitle) {
      const suffix = ' Online Club';
      const full = `${eventTitle}${suffix}`;
      if (full.length <= maxLength) return full;
      const shortened = shortenTitleForSuffix(eventTitle, maxLength - suffix.length);
      return shortened.length > 0 ? `${shortened}${suffix}` : fallback;
    }
    if (tableCode) {
      const suffix = ' Online Club';
      const full = `${tableCode}${suffix}`;
      if (full.length <= maxLength) return full;
      const maxCodeChars = maxLength - suffix.length;
      const shortenedCode = tableCode.slice(0, maxCodeChars).replace(/-+$/, '').trim();
      return shortenedCode.length >= 2 ? `${shortenedCode}${suffix}` : fallback;
    }
    return fallback;
  }

  if (eventTitle) {
    const suffix = ' Online Club';
    const full = `${eventTitle}${suffix}`;
    if (full.length <= maxLength) return full;
    const maxTitleChars = maxLength - suffix.length;
    const shortened = eventTitle.slice(0, maxTitleChars).trim();
    return shortened.length > 0 ? `${shortened}${suffix}` : 'Rainout Rescue Poker Club';
  }
  if (tableCode) {
    const full = `Table ${tableCode} Rescue Club`;
    if (full.length <= maxLength) return full;
    const compact = `${tableCode} Rescue Club`;
    if (compact.length <= maxLength) return compact;
    return compact.slice(0, maxLength).trim();
  }
  return 'Rainout Rescue Poker Club';
}

export function parseRainoutRescueParams(
  searchInput: URLSearchParams | string
): RainoutRescueParams {
  const searchParams =
    typeof searchInput === 'string' ? new URLSearchParams(searchInput) : searchInput;
  const rescueActive =
    parseBooleanFlag(searchParams.get('rescue')) || parseBooleanFlag(searchParams.get('rainout'));
  const warmupActive = parseBooleanFlag(searchParams.get('warmup'));
  const active = rescueActive || warmupActive;
  const mode: RainoutArrivalMode = warmupActive && !rescueActive ? 'warmup' : 'rescue';
  const tableCode = sanitizeTableCode(searchParams.get('table'));
  const eventTitle =
    sanitizeEventTitle(searchParams.get('title')) ?? sanitizeEventTitle(searchParams.get('org'));
  const players = clampExpectedPlayers(searchParams.get('players'));
  const horses = parseBooleanFlag(searchParams.get('horses'));
  const suggestedClubName = buildClubNameForMode(
    eventTitle,
    tableCode,
    mode,
    MAX_SUGGESTED_CLUB_NAME_LENGTH
  );

  return {
    active,
    mode,
    arrivalMode: mode,
    tableCode,
    gameFormat: normalizeGameFormat(searchParams.get('format')),
    expectedPlayers: players,
    playerCount: players,
    horsesEnabled: horses,
    fillWithHorses: horses,
    autoOpenModal: parseBooleanFlag(searchParams.get('auto')),
    eventTitle,
    suggestedClubName,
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
  mode?: RainoutArrivalMode | null;
  arrivalMode?: RainoutArrivalMode | null;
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
  const mode: RainoutArrivalMode =
    params.mode === 'warmup' || params.arrivalMode === 'warmup' ? 'warmup' : 'rescue';
  const tableCode = sanitizeTableCode(params.tableCode ?? null);
  const eventTitle = sanitizeEventTitle(params.eventTitle ?? null);
  const gameFormat = normalizeGameFormat(params.gameFormat ?? null);
  const recommendedVariantLabel = variantLabelForFormat(gameFormat);
  const playerCount = clampExpectedPlayers(params.playerCount ?? params.expectedPlayers ?? null);
  const fillWithHorses = Boolean(params.fillWithHorses ?? params.horsesEnabled ?? false);
  const suggestedClubName = buildClubNameForMode(
    eventTitle,
    tableCode,
    mode,
    MAX_SUGGESTED_CLUB_NAME_LENGTH
  );
  const defaultClubName = buildClubNameForMode(eventTitle, tableCode, mode, MAX_CLUB_NAME_LENGTH);

  const originClause =
    mode === 'warmup'
      ? eventTitle && tableCode
        ? `Year-round online warmup and off-night club for ${eventTitle} (Table ${tableCode}).`
        : eventTitle
          ? `Year-round online warmup and off-night club for ${eventTitle}.`
          : tableCode
            ? `Year-round online warmup and off-night club for Table ${tableCode}.`
            : 'Year-round online warmup and off-night club for live poker players.'
      : eventTitle && tableCode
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
    mode,
    defaultClubName,
    suggestedClubName,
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
  clubJoinUrlOrCode: string | number | null | undefined,
  mode?: RainoutArrivalMode
): string | null {
  const validTableCode = sanitizeTableCode(tableCode ?? null);
  if (!validTableCode || clubJoinUrlOrCode == null) return null;
  const clubJoinUrl = buildClubArenaInviteUrl(clubJoinUrlOrCode);
  if (!clubJoinUrl) return null;
  const encodedTable = encodeURIComponent(validTableCode);
  const encodedUrl = encodeURIComponent(clubJoinUrl);
  return mode === 'warmup'
    ? `${WORLD_HUB_WEB_ORIGIN}/tv/${encodedTable}?warmupUrl=${encodedUrl}&mode=warmup`
    : `${WORLD_HUB_WEB_ORIGIN}/tv/${encodedTable}?rescueUrl=${encodedUrl}`;
}
