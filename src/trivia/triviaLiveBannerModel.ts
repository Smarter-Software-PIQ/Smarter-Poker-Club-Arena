/**
 * Pure Timing, Eligibility & Active-Round Model for Club Arena's Trivia Cross-Promo
 * and Open-Round Banner (`triviaLiveBannerModel.ts`).
 *
 * - Evaluates registered open tournament rounds (`1..8`, "Trivia Round X Is Open Now - Tap To Play")
 *   with strict `sessionStorage` per-round transition dedupe (`tournamentId:roundNumber`).
 * - Shows the next confirmed event, with a 20-minute offline fallback (and first 2 minutes of late/open start
 *   when joinable) before the 1:00 PM CT (Matinee) and 8:00 PM CT (Nightly) Trivia
 *   tournaments across CST (-06:00) and CDT (-05:00) in `America/Chicago`.
 * - Bounded, error-safe HTTP reads against World Hub (`publicOrigin()`), never throwing
 *   and carrying zero player-kind identifiers.
 */
import { publicOrigin } from '../lib/appBase';
import { getCachedAccessToken, getFreshAccessToken } from '../lib/authToken';

export const TRIVIA_PRE_START_WINDOW_MS = 20 * 60 * 1000;
export const TRIVIA_LATE_OPEN_WINDOW_MS = 2 * 60 * 1000;
export const TRIVIA_FETCH_TIMEOUT_MS = 5_000;
export const TRIVIA_IDLE_POLL_MS = 60_000;
export const TRIVIA_ACTIVE_ROUND_POLL_MS = 20_000;

export const TRIVIA_DISMISS_STORAGE_PREFIX = 'ca.trivia.upcoming-banner:';
export const TRIVIA_ROUND_ALERTED_PREFIX = 'ca.trivia.round-open-alerted:';
export const TRIVIA_ROUND_DISMISSED_PREFIX = 'ca.trivia.round-open-dismissed:';

const CHICAGO_TZ = 'America/Chicago';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TERMINAL_SEAT_STATES = new Set(['finished', 'no_show', 'bye']);

const chicagoFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: CHICAGO_TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface TriviaViewerEligibility {
  entered?: boolean;
  firstNightlyFree?: boolean;
  freeEntry?: boolean;
  seatTicket?: boolean;
}

export interface TriviaScheduleEvent {
  tournamentId?: string;
  scheduleKind?: string;
  scheduleKey?: string;
  state?: string;
  startsAt?: string;
  registrationClosesAt?: string;
  localDate?: string;
  localStartTime?: string;
  seatsRemaining?: number;
  viewer?: TriviaViewerEligibility | null;
}

export interface TriviaMyRunSnapshot {
  entered?: boolean;
  entrant?: {
    status?: string;
  } | null;
  current?: {
    roundNumber?: number;
    phase?: string;
    opensAt?: string;
    matchupId?: string;
    deadlineAt?: string;
    seat?: {
      state?: string;
    } | null;
  } | null;
}

export interface TriviaBannerSnapshot {
  event: TriviaScheduleEvent | null;
  myRun: TriviaMyRunSnapshot | null;
  serverOffsetMs: number;
}

export type TriviaBannerViewModel =
  | {
      kind: 'round_open';
      dismissed: boolean;
      roundNumber: number;
      tournamentId: string;
      dedupeKey: string;
      shouldFireTransition: boolean;
      eyebrow: string;
      headline: string;
      detail: string;
      ctaLabel: string;
      href: string;
    }
  | {
      kind: 'upcoming';
      dismissed: boolean;
      slot: 'matinee' | 'nightly';
      slotClockLabel: string;
      eventLabel: string;
      dateKey: string;
      dismissKey: string;
      tournamentId: string;
      isLateOpen: boolean;
      secondsRemaining: number;
      clockText: string;
      valueBadge: string;
      eyebrow: string;
      headline: string;
      ctaLabel: string;
      href: string;
    };

function defaultSessionStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

function readChicagoWall(epochMs: number) {
  const parts = chicagoFormatter.formatToParts(new Date(epochMs));
  const num = (type: string) => Number(parts.find((p) => p.type === type)?.value || 0);
  const str = (type: string) => parts.find((p) => p.type === type)?.value || '';
  const rawHour = num('hour');
  return {
    year: num('year'),
    month: num('month'),
    day: num('day'),
    yearStr: str('year'),
    monthStr: str('month'),
    dayStr: str('day'),
    hour: rawHour === 24 ? 0 : rawHour,
    minute: num('minute'),
    second: num('second'),
  };
}

/**
 * Exact UTC epoch ms for `(year, month, day, hour, minute, 0)` in `America/Chicago`
 * across CST (-06:00) and CDT (-05:00) transitions.
 */
export function chicagoTriviaSlotEpochMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute = 0
): number {
  const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0);
  let guess = targetAsUtc + 6 * 3600 * 1000;
  for (let pass = 0; pass < 2; pass += 1) {
    const wall = readChicagoWall(guess);
    const wallAsUtc = Date.UTC(
      wall.year,
      wall.month - 1,
      wall.day,
      wall.hour,
      wall.minute,
      wall.second
    );
    guess += targetAsUtc - wallAsUtc;
  }
  return guess;
}

export function getChicagoTriviaDateKey(nowMs: number): string {
  const p = readChicagoWall(nowMs);
  return `${p.yearStr}-${p.monthStr}-${p.dayStr}`;
}

export function formatTriviaCountdownMmSs(seconds: number): string {
  if (!Number.isFinite(seconds)) return '00:00';
  const whole = Math.max(0, Math.trunc(seconds));
  const mins = Math.floor(whole / 60);
  const secs = whole % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function buildTriviaUpcomingDismissKey(
  dateKey: string,
  slot: 'matinee' | 'nightly'
): string {
  const d = dateKey.trim();
  return d ? `dismissed:${d}:${slot}` : '';
}

export function isTriviaUpcomingDismissed(
  dismissKey: string,
  storage?: StorageLike | null
): boolean {
  if (!dismissKey) return false;
  const store = storage === undefined ? defaultSessionStorage() : storage;
  if (!store) return false;
  try {
    return (
      store.getItem(`${TRIVIA_DISMISS_STORAGE_PREFIX}${dismissKey}`) === '1' ||
      store.getItem(dismissKey) === '1'
    );
  } catch {
    return false;
  }
}

export function dismissTriviaUpcoming(dismissKey: string, storage?: StorageLike | null): boolean {
  if (!dismissKey) return false;
  const store = storage === undefined ? defaultSessionStorage() : storage;
  if (!store) return false;
  try {
    store.setItem(`${TRIVIA_DISMISS_STORAGE_PREFIX}${dismissKey}`, '1');
    store.setItem(dismissKey, '1');
    return true;
  } catch {
    return false;
  }
}

export function markTriviaRoundAlerted(dedupeKey: string, storage?: StorageLike | null): boolean {
  if (!dedupeKey) return false;
  const store = storage === undefined ? defaultSessionStorage() : storage;
  if (!store) return false;
  try {
    store.setItem(`${TRIVIA_ROUND_ALERTED_PREFIX}${dedupeKey}`, '1');
    return true;
  } catch {
    return false;
  }
}

export function hasTriviaRoundAlerted(dedupeKey: string, storage?: StorageLike | null): boolean {
  if (!dedupeKey) return false;
  const store = storage === undefined ? defaultSessionStorage() : storage;
  if (!store) return false;
  try {
    return store.getItem(`${TRIVIA_ROUND_ALERTED_PREFIX}${dedupeKey}`) === '1';
  } catch {
    return false;
  }
}

export function dismissTriviaRoundBanner(dedupeKey: string, storage?: StorageLike | null): boolean {
  if (!dedupeKey) return false;
  const store = storage === undefined ? defaultSessionStorage() : storage;
  if (!store) return false;
  try {
    store.setItem(`${TRIVIA_ROUND_DISMISSED_PREFIX}${dedupeKey}`, '1');
    return true;
  } catch {
    return false;
  }
}

export function isTriviaRoundDismissed(dedupeKey: string, storage?: StorageLike | null): boolean {
  if (!dedupeKey) return false;
  const store = storage === undefined ? defaultSessionStorage() : storage;
  if (!store) return false;
  try {
    return store.getItem(`${TRIVIA_ROUND_DISMISSED_PREFIX}${dedupeKey}`) === '1';
  } catch {
    return false;
  }
}

// Clear only this game. Older clients also wrote the unprefixed slot key.
// Keep the separate round notification receipt so Show never replays it.
export function restoreTriviaBanner(
  model: TriviaBannerViewModel,
  storage = defaultSessionStorage()
): boolean {
  if (!storage?.removeItem) return false;
  try {
    if (model.kind === 'round_open') {
      storage.removeItem(`${TRIVIA_ROUND_DISMISSED_PREFIX}${model.dedupeKey}`);
    } else {
      storage.removeItem(`${TRIVIA_DISMISS_STORAGE_PREFIX}${model.dismissKey}`);
      storage.removeItem(model.dismissKey);
    }
    return true;
  } catch {
    return false;
  }
}

export function resolveTriviaValueBadge(
  event: TriviaScheduleEvent | null,
  signedIn: boolean
): string {
  const viewer = event?.viewer ?? null;
  if (viewer?.seatTicket === true) return 'Free Seat Ticket Ready';
  if (viewer?.firstNightlyFree === true || viewer?.freeEntry === true) return 'First Entry Free';
  if (viewer && (viewer.firstNightlyFree === false || viewer.entered === true)) {
    return '';
  }
  if (signedIn && !viewer) return '';
  return 'First Entry Free';
}

export function buildTriviaTournamentsHref(tournamentId = '', origin = publicOrigin()): string {
  const base = `${origin.replace(/\/$/, '')}/hub/trivia/tournaments`;
  const cleanId = tournamentId.trim();
  return cleanId ? `${base}?tournamentId=${encodeURIComponent(cleanId)}` : base;
}

export function buildClubTriviaFreerollHref(
  clubUuid: string | null | undefined,
  origin = publicOrigin()
): string | null {
  const trimmed = typeof clubUuid === 'string' ? clubUuid.trim() : '';
  if (!UUID_RE.test(trimmed)) return null;
  return `${origin.replace(/\/$/, '')}/hub/trivia/tournaments?tab=club-nights&clubId=${encodeURIComponent(trimmed)}`;
}

function inferSlot(
  event: TriviaScheduleEvent | null,
  startMs: number
): { slot: 'matinee' | 'nightly'; slotClockLabel: string; eventLabel: string } {
  const key = String(event?.scheduleKey || '')
    .trim()
    .toLowerCase();
  if (key.startsWith('matinee:') || event?.localStartTime === '13:00') {
    return { slot: 'matinee', slotClockLabel: '1:00 PM CT', eventLabel: 'Trivia Matinee' };
  }
  if (key.startsWith('nightly:') || event?.localStartTime === '20:00') {
    return { slot: 'nightly', slotClockLabel: '8:00 PM CT', eventLabel: 'Nightly Trivia' };
  }
  const wall = readChicagoWall(startMs);
  return wall.hour < 17
    ? { slot: 'matinee', slotClockLabel: '1:00 PM CT', eventLabel: 'Trivia Matinee' }
    : { slot: 'nightly', slotClockLabel: '8:00 PM CT', eventLabel: 'Nightly Trivia' };
}

function candidateSlotsAround(nowMs: number) {
  const wall = readChicagoWall(nowMs);
  const out: Array<{
    slot: 'matinee' | 'nightly';
    slotClockLabel: string;
    eventLabel: string;
    dateKey: string;
    startMs: number;
  }> = [];
  for (const delta of [-1, 0, 1]) {
    const d = new Date(Date.UTC(wall.year, wall.month - 1, wall.day + delta));
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth() + 1;
    const day = d.getUTCDate();
    const dateKey = `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    out.push({
      slot: 'matinee',
      slotClockLabel: '1:00 PM CT',
      eventLabel: 'Trivia Matinee',
      dateKey,
      startMs: chicagoTriviaSlotEpochMs(y, m, day, 13, 0),
    });
    out.push({
      slot: 'nightly',
      slotClockLabel: '8:00 PM CT',
      eventLabel: 'Nightly Trivia',
      dateKey,
      startMs: chicagoTriviaSlotEpochMs(y, m, day, 20, 0),
    });
  }
  return out;
}

function isJoinableAfterStart(event: TriviaScheduleEvent | null, nowMs: number): boolean {
  if (!event) return true;
  const state = String(event.state || '').toLowerCase();
  if (['settled', 'settling', 'cancelled', 'held'].includes(state)) return false;
  if (
    typeof event.seatsRemaining === 'number' &&
    event.seatsRemaining <= 0 &&
    !event.viewer?.entered
  ) {
    return false;
  }
  if (event.registrationClosesAt) {
    const closesMs = Date.parse(event.registrationClosesAt);
    if (Number.isFinite(closesMs) && nowMs >= closesMs && !event.viewer?.entered) {
      return false;
    }
  }
  return ['registration', 'scheduled', 'live'].includes(state);
}

/**
 * Pure evaluator returning either:
 *   1. Registered active open-round alert ("Trivia Round X Is Open Now - Tap To Play"),
 *   2. Next scheduled game / 2m late-open cross-promo countdown banner, or
 *   3. `null` when nothing applies or the current event was dismissed.
 */
export function evaluateTriviaLiveBanner({
  nowMs,
  signedIn = false,
  event = null,
  myRun = null,
  origin = publicOrigin(),
  storage = undefined,
  includeDismissed = false,
}: {
  nowMs: number;
  signedIn?: boolean;
  event?: TriviaScheduleEvent | null;
  myRun?: TriviaMyRunSnapshot | null;
  origin?: string;
  storage?: StorageLike | null;
  includeDismissed?: boolean;
}): TriviaBannerViewModel | null {
  if (!Number.isFinite(nowMs)) return null;

  // Priority 1: Signed-in entrant with an active open unplayed round (1..8)
  const tournamentId = typeof event?.tournamentId === 'string' ? event.tournamentId.trim() : '';
  if (
    signedIn &&
    tournamentId &&
    String(event?.state || '').toLowerCase() === 'live' &&
    myRun?.entered === true
  ) {
    const entrantStatus = String(myRun.entrant?.status || '').toLowerCase();
    const current = myRun.current;
    const roundNumber = Number(current?.roundNumber);
    const phase = String(current?.phase || '').toLowerCase();
    const seatState = String(current?.seat?.state || '').toLowerCase();
    const deadlineMs = current?.deadlineAt ? Date.parse(current.deadlineAt) : NaN;
    const beforeDeadline = !Number.isFinite(deadlineMs) || nowMs < deadlineMs;

    if (
      entrantStatus !== 'eliminated' &&
      entrantStatus !== 'champion' &&
      phase === 'playing' &&
      Number.isInteger(roundNumber) &&
      roundNumber >= 1 &&
      roundNumber <= 8 &&
      !TERMINAL_SEAT_STATES.has(seatState) &&
      beforeDeadline
    ) {
      const dedupeKey = `${tournamentId}:${roundNumber}`;
      const dismissed = isTriviaRoundDismissed(dedupeKey, storage);
      if (includeDismissed || !dismissed) {
        const shouldFireTransition = !dismissed && !hasTriviaRoundAlerted(dedupeKey, storage);
        return {
          kind: 'round_open',
          dismissed,
          roundNumber,
          tournamentId,
          dedupeKey,
          shouldFireTransition,
          eyebrow: 'Your Next Trivia Round Is Open',
          headline: `Trivia Round ${roundNumber} Is Open Now - Tap To Play`,
          detail: 'Answer Your 10 Questions Before Time Runs Out',
          ctaLabel: `Play Round ${roundNumber}`,
          href: buildTriviaTournamentsHref(tournamentId, origin),
        };
      }
    }
  }

  // Priority 2: Confirmed schedule first. Only inferred slots use the short preview window.
  let resolved: {
    slot: 'matinee' | 'nightly';
    slotClockLabel: string;
    eventLabel: string;
    dateKey: string;
    startMs: number;
    tournamentId: string;
    isLateOpen: boolean;
    entered: boolean;
  } | null = null;

  if (event) {
    const state = String(event.state || '').toLowerCase();
    if (!['settled', 'cancelled'].includes(state) && event.startsAt) {
      const startMs = Date.parse(event.startsAt);
      if (Number.isFinite(startMs)) {
        const deltaMs = startMs - nowMs;
        const inPre = deltaMs > 0 && (state === 'scheduled' || state === 'registration');
        const inLate =
          deltaMs <= 0 &&
          Math.abs(deltaMs) <= TRIVIA_LATE_OPEN_WINDOW_MS &&
          isJoinableAfterStart(event, nowMs);
        if (inPre || inLate) {
          const slotMeta = inferSlot(event, startMs);
          const dateKey =
            (typeof event.localDate === 'string' && event.localDate.trim()) ||
            getChicagoTriviaDateKey(startMs);
          resolved = {
            ...slotMeta,
            dateKey,
            startMs,
            tournamentId,
            isLateOpen: inLate,
            entered: event.viewer?.entered === true,
          };
        }
      }
    }
  } else {
    for (const candidate of candidateSlotsAround(nowMs)) {
      const deltaMs = candidate.startMs - nowMs;
      const inPre = deltaMs > 0 && deltaMs <= TRIVIA_PRE_START_WINDOW_MS;
      const inLate = deltaMs <= 0 && Math.abs(deltaMs) <= TRIVIA_LATE_OPEN_WINDOW_MS;
      if (inPre || inLate) {
        resolved = {
          ...candidate,
          tournamentId: '',
          isLateOpen: inLate,
          entered: false,
        };
        break;
      }
    }
  }

  if (!resolved) return null;

  const dismissKey = buildTriviaUpcomingDismissKey(resolved.dateKey, resolved.slot);
  const dismissed = isTriviaUpcomingDismissed(dismissKey, storage);
  if (dismissed && !includeDismissed) return null;

  const secondsRemaining = Math.max(0, Math.ceil((resolved.startMs - nowMs) / 1000));
  const hours = Math.floor(secondsRemaining / 3600);
  const minutesAndSeconds = formatTriviaCountdownMmSs(secondsRemaining % 3600);
  const clockText = hours ? `${hours}:${minutesAndSeconds}` : minutesAndSeconds;
  const valueBadge = resolveTriviaValueBadge(event, signedIn);

  const title = resolved.isLateOpen ? 'Trivia Live Now' : `Trivia Live In ${clockText}`;
  return {
    kind: 'upcoming',
    dismissed,
    slot: resolved.slot,
    slotClockLabel: resolved.slotClockLabel,
    eventLabel: resolved.eventLabel,
    dateKey: resolved.dateKey,
    dismissKey,
    tournamentId: resolved.tournamentId,
    isLateOpen: resolved.isLateOpen,
    secondsRemaining,
    clockText,
    valueBadge,
    eyebrow: `${resolved.eventLabel.replace(/^Trivia /, '')} At ${resolved.slotClockLabel}`,
    headline: valueBadge ? `${title} - ${valueBadge}` : title,
    ctaLabel: resolved.entered ? 'Open My Run' : 'Play',
    href: buildTriviaTournamentsHref(resolved.tournamentId, origin),
  };
}

/**
 * Bounded, error-safe snapshot reader against World Hub Trivia endpoints.
 */
export async function fetchTriviaLiveBannerSnapshot({
  signedIn,
  fetchImpl = typeof globalThis.fetch === 'function' ? globalThis.fetch : undefined,
  origin = publicOrigin(),
}: {
  signedIn: boolean;
  fetchImpl?: typeof fetch;
  origin?: string;
}): Promise<TriviaBannerSnapshot> {
  if (typeof fetchImpl !== 'function') {
    return { event: null, myRun: null, serverOffsetMs: 0 };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TRIVIA_FETCH_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = {};
    if (signedIn) {
      const token = getCachedAccessToken() ?? (await getFreshAccessToken().catch(() => null));
      if (token) headers.Authorization = `Bearer ${token}`;
    }

    const base = origin.replace(/\/$/, '');
    const scheduleRes = await fetchImpl(`${base}/api/trivia/nightly/schedule?days=2`, {
      method: 'GET',
      headers,
      cache: 'no-store',
      signal: controller.signal,
    });
    const receivedAtMs = Date.now();
    if (!scheduleRes.ok) {
      return { event: null, myRun: null, serverOffsetMs: 0 };
    }
    const payload = (await scheduleRes.json().catch(() => null)) as {
      success?: boolean;
      serverTime?: string;
      instances?: TriviaScheduleEvent[];
    } | null;
    if (!payload || payload.success !== true || !Array.isArray(payload.instances)) {
      return { event: null, myRun: null, serverOffsetMs: 0 };
    }

    const serverMs = payload.serverTime ? Date.parse(payload.serverTime) : NaN;
    const serverOffsetMs = Number.isFinite(serverMs) ? serverMs - receivedAtMs : 0;

    const nowMs = receivedAtMs + serverOffsetMs;
    const events = payload.instances.filter((item) => item?.scheduleKind === 'public_nightly');
    // An entrant may still have rounds long after registration closed. For
    // everyone else an expired game must not obscure the next scheduled one.
    const active =
      signedIn &&
      events.find((item) => item.viewer?.entered === true && item.state?.toLowerCase() === 'live');
    const nextEvent =
      active ||
      events.find((item) => {
        const delta = Date.parse(item.startsAt ?? '') - nowMs;
        const state = item.state?.toLowerCase();
        if (delta > 0) return state === 'scheduled' || state === 'registration';
        return delta >= -TRIVIA_LATE_OPEN_WINDOW_MS && isJoinableAfterStart(item, nowMs);
      }) ||
      null;

    let myRun: TriviaMyRunSnapshot | null = null;
    if (
      signedIn &&
      nextEvent &&
      String(nextEvent.state || '').toLowerCase() === 'live' &&
      nextEvent.viewer?.entered === true &&
      typeof nextEvent.tournamentId === 'string' &&
      nextEvent.tournamentId
    ) {
      const runRes = await fetchImpl(
        `${base}/api/trivia/nightly/my-run?tournamentId=${encodeURIComponent(nextEvent.tournamentId)}`,
        {
          method: 'GET',
          headers,
          cache: 'no-store',
          signal: controller.signal,
        }
      ).catch(() => null);
      if (runRes && runRes.ok) {
        const runJson = (await runRes.json().catch(() => null)) as
          | (TriviaMyRunSnapshot & { success?: boolean })
          | null;
        if (runJson && runJson.success === true) {
          myRun = runJson;
        }
      }
    }

    return { event: nextEvent, myRun, serverOffsetMs };
  } catch {
    return { event: null, myRun: null, serverOffsetMs: 0 };
  } finally {
    clearTimeout(timeout);
  }
}
