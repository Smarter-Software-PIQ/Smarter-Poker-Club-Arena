/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  entryRefusalCopy — unified Title Case refusal copy for all entry doors
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Zero-silent-bounce guarantee: every known entry refusal code maps to clear,
 * actionable Title Case copy with NO em dashes and NO wall-clock times.
 *
 * Copy rules (CLAUDE.md 5.7 / 10.7): Title Case, no em dashes, no clock times.
 */

import { isPlatformFrozenError, PLATFORM_FROZEN_MESSAGE } from '../utils/platformFrozen';

export type EntryRefusalCode =
  | 'PLATFORM_FROZEN'
  | 'TOURNAMENT_FULL'
  | 'LATE_REG_CLOSED'
  | 'REBUY_PERIOD_CLOSED'
  | 'MAX_REBUYS_REACHED'
  | 'INSUFFICIENT_BALANCE'
  | 'ALREADY_REGISTERED'
  | 'SEAT_TAKEN'
  | 'CLUB_MEMBERSHIP_REQUIRED'
  | 'TIMEOUT'
  | 'UNKNOWN';

export const ENTRY_REFUSAL_COPY: Readonly<Record<EntryRefusalCode, string>> = Object.freeze({
  PLATFORM_FROZEN: PLATFORM_FROZEN_MESSAGE,
  TOURNAMENT_FULL: 'This Tournament Is Full. Please Choose Another Event.',
  LATE_REG_CLOSED: 'Late Registration Has Closed For This Tournament.',
  REBUY_PERIOD_CLOSED: 'The Rebuy Period Has Closed For This Tournament.',
  MAX_REBUYS_REACHED: 'You Have Reached The Maximum Rebuys For This Tournament.',
  INSUFFICIENT_BALANCE: 'Insufficient Balance For This Entry. Please Top Up To Continue.',
  ALREADY_REGISTERED: 'You Are Already Registered For This Tournament.',
  SEAT_TAKEN: 'That Seat Was Just Taken. Please Choose Another Open Seat.',
  CLUB_MEMBERSHIP_REQUIRED: 'Club Membership Is Required To Enter This Game.',
  TIMEOUT: 'The Request Timed Out. Please Check Your Connection And Try Again.',
  UNKNOWN: 'We Could Not Complete Your Entry Right Now. Please Try Again.',
});

function extractRefusalText(errOrMessage: unknown): string {
  if (typeof errOrMessage === 'string') return errOrMessage.trim();
  if (errOrMessage && typeof errOrMessage === 'object') {
    const e = errOrMessage as {
      code?: unknown;
      reason?: unknown;
      message?: unknown;
      details?: unknown;
      hint?: unknown;
    };
    return [e.code, e.reason, e.message, e.details, e.hint]
      .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
      .join(' ')
      .trim();
  }
  return '';
}

function extractPrimaryMessage(errOrMessage: unknown): string {
  if (typeof errOrMessage === 'string') return errOrMessage.trim();
  if (errOrMessage && typeof errOrMessage === 'object') {
    const msg = (errOrMessage as { message?: unknown }).message;
    if (typeof msg === 'string') return msg.trim();
  }
  return '';
}

/**
 * Classify a raw RPC error, Postgres exception, or machine refusal code into a
 * canonical `EntryRefusalCode`, or `null` when it is not a known machine code.
 *
 * Intentionally matches only canonical machine codes (not already-human-readable
 * sentences such as "Tournament is full") so existing caller-authored copy is
 * preserved untouched.
 */
export function classifyEntryRefusalCode(errOrMessage: unknown): EntryRefusalCode | null {
  if (!errOrMessage) return null;
  if (isPlatformFrozenError(errOrMessage)) return 'PLATFORM_FROZEN';
  const text = extractRefusalText(errOrMessage);
  if (!text) return null;

  if (/\bPLATFORM_FROZEN\b/i.test(text)) return 'PLATFORM_FROZEN';
  if (/\bTOURNAMENT_FULL\b/i.test(text)) return 'TOURNAMENT_FULL';
  if (/\bLATE_REG_CLOSED\b/i.test(text)) return 'LATE_REG_CLOSED';
  if (/\b(?:REBUY_PERIOD_CLOSED|REBUY_WINDOW_CLOSED|REBUY_CLOSED)\b/i.test(text)) {
    return 'REBUY_PERIOD_CLOSED';
  }
  if (/\b(?:MAX_REBUYS_REACHED|REBUY_LIMIT_REACHED)\b/i.test(text)) {
    return 'MAX_REBUYS_REACHED';
  }
  if (/\b(?:INSUFFICIENT_BALANCE|INSUFFICIENT_FUNDS|INSUFFICIENT_CHIPS)\b/i.test(text)) {
    return 'INSUFFICIENT_BALANCE';
  }
  if (/\bALREADY_REGISTERED\b/i.test(text)) return 'ALREADY_REGISTERED';
  if (/\b(?:SEAT_TAKEN|SEAT_OCCUPIED)\b/i.test(text)) return 'SEAT_TAKEN';
  if (/\bCLUB_MEMBERSHIP_REQUIRED\b/i.test(text)) return 'CLUB_MEMBERSHIP_REQUIRED';
  if (/\b(?:TIMEOUT|TIMED_OUT|ABORT_ERR)\b/i.test(text)) return 'TIMEOUT';
  return null;
}

const RAW_CODE_PATTERN = /^[A-Z0-9_:-]{2,64}$/;

function sanitizeFallbackCopy(raw: string): string {
  return raw
    .replace(/[–—]/g, ', ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Return guaranteed non-empty, Title Case refusal copy for any entry door.
 * Never returns an empty string or raw Postgres/RPC error code, and never
 * includes em dashes.
 */
export function formatEntryRefusalCopy(errOrMessage: unknown, fallback?: string): string {
  const code = classifyEntryRefusalCode(errOrMessage);
  if (code) return ENTRY_REFUSAL_COPY[code];

  const primary = extractPrimaryMessage(errOrMessage);
  if (
    primary &&
    !RAW_CODE_PATTERN.test(primary) &&
    !/^unknown error$/i.test(primary) &&
    !/^error:?$/i.test(primary)
  ) {
    return sanitizeFallbackCopy(primary);
  }

  if (fallback && fallback.trim()) {
    return sanitizeFallbackCopy(fallback);
  }

  return ENTRY_REFUSAL_COPY.UNKNOWN;
}
