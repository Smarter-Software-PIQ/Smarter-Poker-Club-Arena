/**
 * Kings Club Micro Tasks player extras. Every list, price and milestone comes
 * from World Hub. A 404 or unread answer is empty or retry, never invented.
 *
 * GET  /api/offerwall/leaderboard
 * POST /api/offerwall/leaderboard-privacy { optOut }
 * GET  /api/offerwall/spend-options
 * POST /api/offerwall/spend { optionId, requestId }
 * GET  /api/offerwall/chip-milestones
 * POST /api/offerwall/chip-milestones { milestoneId, requestId }
 * GET  /api/offerwall/comeback
 * POST /api/offerwall/comeback { optOut }
 * POST /api/offerwall/offer-problem { provider, offerId, clickTime, note }
 */

import { isNeverSoldForDiamonds } from './neverSoldForDiamonds';
import { supabase } from './supabase';
import { reportError } from '../utils/errorReporter';
import { runWithRequestDeadline } from '../utils/requestDeadline';
import { titleCase } from '../utils/titleCase';
import { uuid } from '../utils/uuid';
import { offerwallRequestHeaders, readPlayerTasks, type EarnFeedState } from './earnDiamondsFeed';
import { peekScreenedMicroTasksFeed, shareMicroTasksFeedRead } from './microTasksFeedCache';

export const OFFERWALL_LEADERBOARD_PATH = '/api/offerwall/leaderboard';
export const OFFERWALL_LEADERBOARD_PRIVACY_PATH = '/api/offerwall/leaderboard-privacy';
export const OFFERWALL_SPEND_OPTIONS_PATH = '/api/offerwall/spend-options';
export const OFFERWALL_SPEND_PATH = '/api/offerwall/spend';
export const OFFERWALL_CHIP_MILESTONES_PATH = '/api/offerwall/chip-milestones';
export const OFFERWALL_COMEBACK_PATH = '/api/offerwall/comeback';
export const OFFERWALL_OFFER_PROBLEM_PATH = '/api/offerwall/offer-problem';

const WAIT_MS = 20_000;

export type PlayerReadStatus = 'ready' | 'empty' | 'unavailable' | 'signed_out' | 'error';

export type LeaderboardRow = {
  username: string;
  alias?: string;
  diamonds: number;
  rank: number;
};

export type LeaderboardRead = {
  status: PlayerReadStatus;
  rows: LeaderboardRow[];
  optOut: boolean;
  error: string;
};

export type SpendKind = 'chips' | 'kings_club_perk' | 'prize_tournament';

export type SpendOption = {
  id: string;
  kind: SpendKind;
  title: string;
  diamonds: number;
  chips?: number;
};

export type SpendRead = {
  status: PlayerReadStatus;
  options: SpendOption[];
  error: string;
};

export type ChipMilestone = {
  id: string;
  diamonds: number;
  chips: number;
  claimed: boolean;
  title: string;
};

export type ChipMilestonesRead = {
  status: PlayerReadStatus;
  milestones: ChipMilestone[];
  error: string;
};

export type ComebackNudge = {
  offerId: string;
  title: string;
  words: string;
  diamondsRemaining: number | null;
};

export type ComebackRead = {
  status: PlayerReadStatus;
  nudge: ComebackNudge | null;
  optOut: boolean;
  error: string;
};

export type OfferProblemAnswer = {
  ok: boolean;
  error: string;
  ticket?: string;
  ticketStatusWords?: string;
};

const SPEND_KIND_ALIASES: Record<string, SpendKind> = {
  chips: 'chips',
  chip: 'chips',
  kings_club_perk: 'kings_club_perk',
  kings_club_perks: 'kings_club_perk',
  perk: 'kings_club_perk',
  perks: 'kings_club_perk',
  prize_tournament: 'prize_tournament',
  tournament: 'prize_tournament',
  tournament_entry: 'prize_tournament',
  prize_tournament_entry: 'prize_tournament',
};

function text(value: unknown): string {
  return String(value ?? '').trim();
}

function finiteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : null;
}

function asList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

async function sessionToken(): Promise<string | undefined> {
  try {
    const { data, error } = await supabase.auth.getSession();
    if (error) {
      reportError(error, 'microTasksPlayer.session');
      return undefined;
    }
    return data.session?.access_token;
  } catch (error) {
    reportError(error, 'microTasksPlayer.session');
    return undefined;
  }
}

async function waitedFetch(path: string, init: RequestInit): Promise<Response> {
  return runWithRequestDeadline((signal) => fetch(path, { ...init, signal }), {
    timeoutMs: WAIT_MS,
    signal: init.signal ?? undefined,
  });
}

function playerWords(payload: Record<string, unknown>, fallback: string): string {
  const said = text(payload.error);
  if (said && !/^[A-Z0-9_]+$/i.test(said)) return titleCase(said);
  return fallback;
}

async function getOfferwall(
  path: string
): Promise<{ status: PlayerReadStatus; payload: Record<string, unknown>; error: string }> {
  const token = await sessionToken();
  if (!token) return { status: 'signed_out', payload: {}, error: '' };
  try {
    const response = await waitedFetch(path, {
      method: 'GET',
      credentials: 'same-origin',
      headers: offerwallRequestHeaders(token),
    });
    if (response.status === 401) return { status: 'signed_out', payload: {}, error: '' };
    if (response.status === 404) {
      return {
        status: 'unavailable',
        payload: {},
        error: 'This List Is Not Available Yet. Try Again.',
      };
    }
    const payload = asRecord(await response.json().catch(() => ({})));
    if (!response.ok) {
      return {
        status: 'error',
        payload,
        error: playerWords(payload, 'This List Could Not Be Loaded. Try Again.'),
      };
    }
    return { status: 'ready', payload, error: '' };
  } catch {
    return { status: 'error', payload: {}, error: 'This List Could Not Be Loaded. Try Again.' };
  }
}

async function postOfferwall(
  path: string,
  body: Record<string, unknown>
): Promise<{ ok: boolean; status: number; payload: Record<string, unknown>; error: string }> {
  const token = await sessionToken();
  if (!token) return { ok: false, status: 401, payload: {}, error: 'Sign In Again And Retry.' };
  try {
    const response = await waitedFetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: offerwallRequestHeaders(token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
    });
    const payload = asRecord(await response.json().catch(() => ({})));
    if (response.status === 401) {
      return { ok: false, status: 401, payload, error: 'Sign In Again And Retry.' };
    }
    if (response.status === 404) {
      return {
        ok: false,
        status: 404,
        payload,
        error: 'This Request Is Not Available Yet. Try Again.',
      };
    }
    if (!response.ok || payload.ok === false) {
      return {
        ok: false,
        status: response.status,
        payload,
        error: playerWords(payload, 'That Request Was Not Saved. Try Again.'),
      };
    }
    return { ok: true, status: response.status, payload, error: '' };
  } catch {
    return { ok: false, status: 0, payload: {}, error: 'That Request Was Not Saved. Try Again.' };
  }
}

/** Username only. Real names, emails and account ids never appear. */
export function parseLeaderboardRows(payload: unknown): LeaderboardRow[] {
  const source = asRecord(payload);
  const rows: LeaderboardRow[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of asList(
    source.rows ?? source.leaders ?? source.leaderboard
  ).entries()) {
    const raw = asRecord(entry);
    const username = text(raw.username ?? raw.name);
    if (!username || seen.has(username.toLowerCase())) continue;
    const diamonds = finiteNumber(raw.diamonds ?? raw.earned ?? raw.diamondsEarned);
    if (diamonds === null) continue;
    seen.add(username.toLowerCase());
    const rank = finiteNumber(raw.rank) ?? index + 1;
    const alias = text(raw.alias);
    rows.push({
      username,
      ...(alias ? { alias } : {}),
      diamonds: Math.max(0, Math.floor(diamonds)),
      rank: Math.max(1, Math.floor(rank)),
    });
  }
  return rows;
}

export function spendKindOf(raw: Record<string, unknown>): SpendKind | null {
  const kind = text(raw.kind ?? raw.type ?? raw.category)
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  const title = text(raw.title ?? raw.name).toLowerCase();
  if (isNeverSoldForDiamonds(kind, title)) return null;
  return SPEND_KIND_ALIASES[kind] ?? null;
}

export function parseSpendOptions(payload: unknown): SpendOption[] {
  const source = asRecord(payload);
  const options: SpendOption[] = [];
  const seen = new Set<string>();
  for (const entry of asList(source.options ?? source.spendOptions ?? source.items)) {
    const raw = asRecord(entry);
    const id = text(raw.id ?? raw.optionId);
    const kind = spendKindOf(raw);
    const diamonds = finiteNumber(raw.diamonds ?? raw.priceDiamonds ?? raw.costDiamonds);
    if (!id || !kind || diamonds === null || diamonds <= 0 || seen.has(id)) continue;
    seen.add(id);
    const chips = finiteNumber(raw.chips ?? raw.chipAmount);
    options.push({
      id,
      kind,
      title: text(raw.title ?? raw.name) || id,
      diamonds: Math.floor(diamonds),
      ...(chips !== null && chips > 0 ? { chips: Math.floor(chips) } : {}),
    });
  }
  return options;
}

export function parseChipMilestones(payload: unknown): ChipMilestone[] {
  const source = asRecord(payload);
  const milestones: ChipMilestone[] = [];
  const seen = new Set<string>();
  for (const entry of asList(source.milestones ?? source.chipMilestones ?? source.levels)) {
    const raw = asRecord(entry);
    const id = text(raw.id ?? raw.milestoneId);
    const diamonds = finiteNumber(raw.diamonds ?? raw.diamondsRequired ?? raw.level);
    const chips = finiteNumber(raw.chips ?? raw.chipAmount ?? raw.rewardChips);
    if (!id || diamonds === null || chips === null || seen.has(id)) continue;
    seen.add(id);
    milestones.push({
      id,
      diamonds: Math.max(0, Math.floor(diamonds)),
      chips: Math.max(0, Math.floor(chips)),
      claimed: raw.claimed === true || raw.claimed === 'true',
      title:
        text(raw.title ?? raw.name) || `${Math.floor(diamonds).toLocaleString('en-US')} Diamonds`,
    });
  }
  return milestones;
}

export function parseComebackNudge(payload: unknown): ComebackNudge | null {
  const source = asRecord(payload);
  const raw = asRecord(source.nudge ?? source.comebackNudge ?? source.comeback ?? source);
  const offerId = text(raw.offerId ?? raw.offer_id ?? raw.id);
  const words = text(raw.words ?? raw.message ?? raw.title);
  if (!offerId && !words) return null;
  const remaining = finiteNumber(raw.diamondsRemaining ?? raw.remainingDiamonds ?? raw.diamonds);
  return {
    offerId,
    title: text(raw.title ?? raw.offerTitle),
    words,
    diamondsRemaining: remaining === null ? null : Math.max(0, Math.floor(remaining)),
  };
}

export async function readMicroTasksLeaderboard(): Promise<LeaderboardRead> {
  const answer = await getOfferwall(OFFERWALL_LEADERBOARD_PATH);
  if (answer.status !== 'ready') {
    return { status: answer.status, rows: [], optOut: false, error: answer.error };
  }
  const rows = parseLeaderboardRows(answer.payload);
  return {
    status: rows.length === 0 ? 'empty' : 'ready',
    rows,
    optOut: answer.payload.optOut === true || answer.payload.opt_out === true,
    error: '',
  };
}

export async function setMicroTasksLeaderboardPrivacy(
  optOut: boolean
): Promise<{ ok: boolean; optOut: boolean; error: string }> {
  const answer = await postOfferwall(OFFERWALL_LEADERBOARD_PRIVACY_PATH, { optOut });
  return {
    ok: answer.ok,
    optOut: answer.ok ? answer.payload.optOut === true || optOut : optOut,
    error: answer.error,
  };
}

export async function readMicroTasksSpendOptions(): Promise<SpendRead> {
  const answer = await getOfferwall(OFFERWALL_SPEND_OPTIONS_PATH);
  if (answer.status !== 'ready') {
    return { status: answer.status, options: [], error: answer.error };
  }
  const options = parseSpendOptions(answer.payload);
  return { status: options.length === 0 ? 'empty' : 'ready', options, error: '' };
}

export async function spendMicroTasksDiamonds(
  optionId: string,
  requestId: string = uuid()
): Promise<{ ok: boolean; error: string; requestId: string; href: string; note: string }> {
  const answer = await postOfferwall(OFFERWALL_SPEND_PATH, { optionId, requestId });
  // Perks and tournament entries are bought on their own page: nothing was charged here.
  const { payload } = answer;
  const elsewhere = answer.ok && payload.charged === false;
  const href = elsewhere && /^\/hub\//.test(String(payload.href)) ? String(payload.href) : '';
  return {
    ok: answer.ok,
    error: answer.error,
    requestId,
    href,
    note: elsewhere ? String(payload.note || 'Buy This On Its Own Page.') : '',
  };
}

export async function readMicroTasksChipMilestones(): Promise<ChipMilestonesRead> {
  const answer = await getOfferwall(OFFERWALL_CHIP_MILESTONES_PATH);
  if (answer.status !== 'ready') {
    return { status: answer.status, milestones: [], error: answer.error };
  }
  const milestones = parseChipMilestones(answer.payload);
  return { status: milestones.length === 0 ? 'empty' : 'ready', milestones, error: '' };
}

export async function claimMicroTasksChipMilestone(
  milestoneId: string,
  requestId: string = uuid()
): Promise<{ ok: boolean; error: string; requestId: string }> {
  const answer = await postOfferwall(OFFERWALL_CHIP_MILESTONES_PATH, {
    milestoneId,
    requestId,
  });
  return { ok: answer.ok, error: answer.error, requestId };
}

export async function readMicroTasksComeback(): Promise<ComebackRead> {
  const answer = await getOfferwall(OFFERWALL_COMEBACK_PATH);
  if (answer.status !== 'ready') {
    return { status: answer.status, nudge: null, optOut: false, error: answer.error };
  }
  const optOut = answer.payload.optOut === true || answer.payload.opt_out === true;
  const nudge = optOut ? null : parseComebackNudge(answer.payload);
  return {
    status: nudge ? 'ready' : 'empty',
    nudge,
    optOut,
    error: '',
  };
}

export async function setMicroTasksComebackOptOut(
  optOut: boolean
): Promise<{ ok: boolean; error: string }> {
  const answer = await postOfferwall(OFFERWALL_COMEBACK_PATH, { optOut });
  return { ok: answer.ok, error: answer.error };
}

export async function submitOfferProblem(input: {
  provider: string;
  offerId: string;
  clickTime: string;
  note: string;
}): Promise<OfferProblemAnswer> {
  const answer = await postOfferwall(OFFERWALL_OFFER_PROBLEM_PATH, {
    provider: input.provider,
    offerId: input.offerId,
    clickTime: input.clickTime,
    note: input.note.trim(),
  });
  if (!answer.ok) {
    return { ok: false, error: answer.error || 'Your Report Was Not Sent. Please Try Again.' };
  }
  const ticket = text(answer.payload.ticket);
  const ticketStatusWords = text(answer.payload.ticketStatusWords);
  return {
    ok: true,
    error: '',
    ...(ticket ? { ticket } : {}),
    ...(ticketStatusWords ? { ticketStatusWords } : {}),
  };
}

/** Warm the screened feed in the app shell so Micro Tasks can open at once. */
export function preloadMicroTasksFeed(userId: string): Promise<EarnFeedState> {
  return shareMicroTasksFeedRead(userId, () => readPlayerTasks(userId));
}

export function peekPreloadedMicroTasksFeed(userId: string): EarnFeedState | null {
  return peekScreenedMicroTasksFeed(userId);
}
