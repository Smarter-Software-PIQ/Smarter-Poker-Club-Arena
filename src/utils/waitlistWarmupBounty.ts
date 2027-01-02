/**
 * Phase 19: Live Waitlist "Dead-Time Warmup Mode -> Return To Live Seat Card" Bridge
 * (`?warmup=1&return_clock=<CODE>`) & Player-To-Host 4K Smart TV Clock Bounty Helper.
 *
 * Kept in its own module outside `rainoutRescue.ts` so `CreateClubModal` retains its
 * strict <8 KB gzip club-entry bundle budget.
 */

const WORLD_HUB_WEB_ORIGIN = 'https://smarter.poker';
const HOST_HOME_GAME_START_URL = `${WORLD_HUB_WEB_ORIGIN}/start/home-game`;
const MAX_BOUNTY_REF_LENGTH = 64;
const PLACEHOLDER_PLAYER_BOUNTY_HANDLE_RE =
  /^(?:player|guest|anonymous|user|null|undefined|none)$/i;
const VALID_BOUNTY_REF_TOKEN_RE = /^[A-Za-z0-9_.-]+(?: [A-Za-z0-9_.-]+)*$/;

export const VALID_RETURN_CLOCK_CODE_RE = /^[A-Z0-9-]{4,24}$/i;
export const LIVE_WAITLIST_WARMUP_STORAGE_KEY = 'ca:live_waitlist_warmup:v1';
export const PLAYER_TO_HOST_CLOCK_BOUNTY_SOURCE = 'club_arena_bounty';

export interface PlayerBountyIdentityInput {
  userId?: string | number | null;
  handle?: string | number | null;
  alias?: string | number | null;
  username?: string | number | null;
}

export interface LiveWaitlistWarmupParams {
  active: boolean;
  clockCode: string | null;
  returnUrl: string | null;
}

export interface StoredLiveWaitlistWarmupSession {
  clockCode: string;
  returnUrl: string;
  dismissed: boolean;
}

function parseBooleanFlag(value: string | null): boolean {
  if (value == null) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === '1' || normalized === 'true';
}

function hasControlChars(input: string): boolean {
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function defaultSessionStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * Strictly validates `?return_clock=<CODE>` against `/^[A-Z0-9-]{4,24}$/i`
 * so `javascript:`, `https:`, `//`, path traversal, and XSS payloads can never
 * be injected into `https://smarter.poker/table-scan/<CODE>`, and Club Arena
 * stays in 1:1 parity with World Hub `/table-scan/[code]` and `/tv/[code]`.
 */
export function sanitizeReturnClockCode(rawCode: string | null | undefined): string | null {
  if (typeof rawCode !== 'string') return null;
  const trimmed = rawCode.trim();
  if (!trimmed || !VALID_RETURN_CLOCK_CODE_RE.test(trimmed)) return null;
  return trimmed.toUpperCase();
}

export function buildLiveWaitlistReturnUrl(rawCode: string | null | undefined): string | null {
  const validCode = sanitizeReturnClockCode(rawCode);
  if (!validCode) return null;
  return `${WORLD_HUB_WEB_ORIGIN}/table-scan/${encodeURIComponent(validCode)}`;
}

export function parseLiveWaitlistWarmupParams(
  searchInput: URLSearchParams | string
): LiveWaitlistWarmupParams {
  const searchParams =
    typeof searchInput === 'string' ? new URLSearchParams(searchInput) : searchInput;
  const warmupActive = parseBooleanFlag(searchParams.get('warmup'));
  const clockCode = sanitizeReturnClockCode(searchParams.get('return_clock'));
  if (!warmupActive || !clockCode) {
    return { active: false, clockCode: null, returnUrl: null };
  }
  return {
    active: true,
    clockCode,
    returnUrl: buildLiveWaitlistReturnUrl(clockCode),
  };
}

export function hasHostRescueQueryContext(searchParams: URLSearchParams): boolean {
  return (
    parseBooleanFlag(searchParams.get('rescue')) ||
    parseBooleanFlag(searchParams.get('rainout')) ||
    parseBooleanFlag(searchParams.get('auto')) ||
    Boolean(searchParams.get('table')?.trim())
  );
}

export function stripLiveWaitlistWarmupParams(searchParams: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(searchParams);
  next.delete('return_clock');
  if (!hasHostRescueQueryContext(next)) {
    next.delete('warmup');
    next.delete('title');
    next.delete('org');
  }
  return next;
}

export function readLiveWaitlistWarmupSession(
  storage: Storage | null | undefined = defaultSessionStorage()
): StoredLiveWaitlistWarmupSession | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(LIVE_WAITLIST_WARMUP_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { clockCode?: unknown; dismissed?: unknown } | null;
    if (!parsed || typeof parsed !== 'object') return null;
    const clockCode = sanitizeReturnClockCode(
      typeof parsed.clockCode === 'string' ? parsed.clockCode : null
    );
    const returnUrl = buildLiveWaitlistReturnUrl(clockCode);
    if (!clockCode || !returnUrl) return null;
    return {
      clockCode,
      returnUrl,
      dismissed: parsed.dismissed === true,
    };
  } catch {
    return null;
  }
}

export function syncLiveWaitlistWarmupSession(
  searchInput: URLSearchParams | string,
  storage: Storage | null | undefined = defaultSessionStorage()
): StoredLiveWaitlistWarmupSession | null {
  const fromUrl = parseLiveWaitlistWarmupParams(searchInput);
  const existing = readLiveWaitlistWarmupSession(storage);

  if (fromUrl.active && fromUrl.clockCode && fromUrl.returnUrl) {
    if (existing && existing.clockCode === fromUrl.clockCode && existing.dismissed) {
      return existing;
    }
    const nextSession: StoredLiveWaitlistWarmupSession = {
      clockCode: fromUrl.clockCode,
      returnUrl: fromUrl.returnUrl,
      dismissed: false,
    };
    if (storage) {
      try {
        storage.setItem(
          LIVE_WAITLIST_WARMUP_STORAGE_KEY,
          JSON.stringify({ clockCode: nextSession.clockCode, dismissed: false })
        );
      } catch {
        /* Restricted storage still returns in-memory active session for the current view. */
      }
    }
    return nextSession;
  }

  return existing;
}

export function dismissLiveWaitlistWarmupSession(
  clockCode?: string | null,
  storage: Storage | null | undefined = defaultSessionStorage()
): void {
  if (!storage) return;
  const resolvedCode =
    sanitizeReturnClockCode(clockCode ?? null) ??
    readLiveWaitlistWarmupSession(storage)?.clockCode ??
    null;
  try {
    if (resolvedCode) {
      storage.setItem(
        LIVE_WAITLIST_WARMUP_STORAGE_KEY,
        JSON.stringify({ clockCode: resolvedCode, dismissed: true })
      );
    } else {
      storage.removeItem(LIVE_WAITLIST_WARMUP_STORAGE_KEY);
    }
  } catch {
    /* Ignore storage write restrictions on dismiss. */
  }
}

export function clearLiveWaitlistWarmupSession(
  storage: Storage | null | undefined = defaultSessionStorage()
): void {
  if (!storage) return;
  try {
    storage.removeItem(LIVE_WAITLIST_WARMUP_STORAGE_KEY);
  } catch {
    /* Ignore storage removal restrictions. */
  }
}

function foldPlayerBountyDiacritics(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ß/g, 'ss')
    .replace(/[øØ]/g, (ch) => (ch === 'Ø' ? 'O' : 'o'))
    .replace(/[łŁ]/g, (ch) => (ch === 'Ł' ? 'L' : 'l'))
    .replace(/[đĐ]/g, (ch) => (ch === 'Đ' ? 'D' : 'd'))
    .replace(/æ/g, 'ae')
    .replace(/Æ/g, 'AE')
    .replace(/œ/g, 'oe')
    .replace(/Œ/g, 'OE');
}

export function isPlaceholderPlayerBountyHandle(
  rawValue: string | number | null | undefined
): boolean {
  if (rawValue == null) return false;
  const normalized = foldPlayerBountyDiacritics(String(rawValue))
    .replace(/[@'\u2018\u2019#()]+/g, '')
    .trim()
    .replace(/\s+/g, ' ');
  return PLACEHOLDER_PLAYER_BOUNTY_HANDLE_RE.test(normalized);
}

export function sanitizePlayerBountyRef(
  rawUserIdOrHandle: string | number | null | undefined
): string | null {
  if (rawUserIdOrHandle == null) return null;
  if (typeof rawUserIdOrHandle === 'number' && !Number.isFinite(rawUserIdOrHandle)) return null;
  const trimmed = String(rawUserIdOrHandle).trim();
  if (!trimmed || trimmed.length > MAX_BOUNTY_REF_LENGTH * 2) return null;
  if (
    hasControlChars(trimmed) ||
    /[<>`"\\/]/.test(trimmed) ||
    /^(?:javascript|data|vbscript|https?|file)\s*:/i.test(trimmed) ||
    /\bon[a-z]+\s*=/i.test(trimmed)
  ) {
    return null;
  }
  const normalized = foldPlayerBountyDiacritics(trimmed)
    .replace(/[@'\u2018\u2019#()]+/g, '')
    .replace(/[^A-Za-z0-9_.\s-]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (
    normalized.length < 2 ||
    normalized.length > MAX_BOUNTY_REF_LENGTH ||
    PLACEHOLDER_PLAYER_BOUNTY_HANDLE_RE.test(normalized) ||
    !VALID_BOUNTY_REF_TOKEN_RE.test(normalized)
  ) {
    return null;
  }
  return normalized;
}

export function buildPlayerToHostBountyUrl(
  userIdOrInput?: PlayerBountyIdentityInput | string | number | null,
  optionalHandle?: string | number | null
): string {
  let cleanPrimary: string | null = null;
  let cleanHandle: string | null = null;

  if (typeof userIdOrInput === 'object' && userIdOrInput !== null) {
    cleanPrimary = sanitizePlayerBountyRef(userIdOrInput.userId);
    cleanHandle =
      sanitizePlayerBountyRef(userIdOrInput.handle) ??
      sanitizePlayerBountyRef(userIdOrInput.alias) ??
      sanitizePlayerBountyRef(userIdOrInput.username);
  } else {
    cleanPrimary = sanitizePlayerBountyRef(userIdOrInput);
    cleanHandle = sanitizePlayerBountyRef(optionalHandle);
  }

  const refPlayer = cleanPrimary ?? cleanHandle;
  if (!refPlayer) {
    return `${HOST_HOME_GAME_START_URL}?utm_source=${PLAYER_TO_HOST_CLOCK_BOUNTY_SOURCE}`;
  }

  const refHandle =
    cleanPrimary && cleanHandle && cleanHandle.toLowerCase() !== cleanPrimary.toLowerCase()
      ? cleanHandle
      : null;

  if (refHandle) {
    return `${HOST_HOME_GAME_START_URL}?ref_player=${encodeURIComponent(refPlayer)}&ref_handle=${encodeURIComponent(refHandle)}&utm_source=${PLAYER_TO_HOST_CLOCK_BOUNTY_SOURCE}`;
  }

  return `${HOST_HOME_GAME_START_URL}?ref_player=${encodeURIComponent(refPlayer)}&utm_source=${PLAYER_TO_HOST_CLOCK_BOUNTY_SOURCE}`;
}

export const buildPlayerToHostClockInviteUrl = buildPlayerToHostBountyUrl;

export function buildPlayerToHostClockShareMessage(
  userIdOrInput?: PlayerBountyIdentityInput | string | number | null,
  optionalHandle?: string | number | null
): {
  title: string;
  text: string;
  url: string;
} {
  return {
    title: 'Free 4K Smart TV Poker Blind Clock - Smarter.Poker',
    text: 'Run Free 4K Smart TV Blind Clocks, Live QR Waitlists, And Instant Payout Calculators At Our Next Live Poker Game On Smarter.Poker.',
    url: buildPlayerToHostBountyUrl(userIdOrInput, optionalHandle),
  };
}
