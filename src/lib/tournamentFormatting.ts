/**
 * Centralized locale-aware tournament formatting helpers.
 *
 * Preserves Club Arena's exact-figure rules:
 * - Never abbreviates chips with K/M suffixes on the felt.
 * - Truncates whole stacks and averages (never rounds up).
 * - Never injects `$` or em-dashes into UI copy.
 * - Requires explicit `unitCents` on money/bounty/prize formatting so chips
 *   and Diamonds never share a default unit.
 */
import { formatPrizeAtUnit, exactChips } from '../utils/format';
import { DIAMOND_UNIT_CENTS } from '../../server/src/tournament/tournamentUnit';

const ENGLISH_ORDINAL_SUFFIXES: Record<Intl.LDMLPluralRule, string> = {
  zero: 'th',
  one: 'st',
  two: 'nd',
  few: 'rd',
  many: 'th',
  other: 'th',
};

function resolveLocale(locale?: string): string {
  if (locale && locale.trim()) return locale.trim();
  return 'en-US';
}

/** Format an exact tournament chip figure (up to 2 decimal places when fractional, never rounded up). */
export function formatTournamentChips(
  amount: number | string | null | undefined,
  locale?: string
): string {
  const loc = resolveLocale(locale);
  if (loc === 'en-US') return exactChips(amount);
  const raw = typeof amount === 'string' ? Number(amount) : Number(amount ?? 0);
  if (!Number.isFinite(raw)) return '0';
  const sign = raw < 0 ? '-' : '';
  const abs = Math.abs(raw);
  const truncatedCents = Math.floor(abs * 100 + 1e-9);
  const whole = Math.floor(truncatedCents / 100);
  const frac = truncatedCents % 100;
  try {
    const formatted = new Intl.NumberFormat(loc, {
      minimumFractionDigits: frac > 0 ? 2 : 0,
      maximumFractionDigits: frac > 0 ? 2 : 0,
    }).format(frac > 0 ? whole + frac / 100 : whole);
    return `${sign}${formatted}`;
  } catch {
    return exactChips(amount);
  }
}

/** Format a whole tournament stack or average stack (truncated to whole chips, never rounded up). */
export function formatTournamentWholeStack(
  amount: number | null | undefined,
  locale?: string
): string {
  const raw = Number(amount ?? 0);
  if (!Number.isFinite(raw)) return '0';
  const whole = Math.trunc(raw);
  const loc = resolveLocale(locale);
  try {
    return new Intl.NumberFormat(loc, { maximumFractionDigits: 0 }).format(whole);
  } catch {
    return whole.toLocaleString('en-US', { maximumFractionDigits: 0 });
  }
}

/**
 * Format a tournament prize amount at its authoritative unit (`unitCents`).
 * Delegates directly to `formatPrizeAtUnit` so chip and Diamond tournaments
 * keep their exact rounding/decimals contract.
 */
export function formatTournamentPrize(
  amount: number | null | undefined,
  unitCents: number
): string {
  return formatPrizeAtUnit(amount, unitCents);
}

/** Format a tournament bounty figure at its authoritative unit (`unitCents`). */
export function formatTournamentBounty(
  amount: number | null | undefined,
  unitCents: number,
  locale?: string
): string {
  const raw = Number(amount ?? 0);
  if (!Number.isFinite(raw) || raw <= 0) return '0';
  if (unitCents === DIAMOND_UNIT_CENTS) {
    return formatPrizeAtUnit(raw, DIAMOND_UNIT_CENTS);
  }
  const loc = resolveLocale(locale);
  try {
    return new Intl.NumberFormat(loc, {
      minimumFractionDigits: Number.isInteger(raw) ? 0 : 2,
      maximumFractionDigits: 2,
    }).format(raw);
  } catch {
    return formatPrizeAtUnit(raw, unitCents);
  }
}

/** Format a tournament finishing rank as a locale-aware ordinal (e.g. `1st`, `2nd`, `18th`). */
export function formatTournamentOrdinal(rank: number, locale?: string): string {
  if (!Number.isFinite(rank)) return '';
  const n = Math.max(0, Math.trunc(rank));
  const loc = resolveLocale(locale);
  try {
    const numberStr = new Intl.NumberFormat(loc, { maximumFractionDigits: 0 }).format(n);
    if (loc.toLowerCase().startsWith('en')) {
      const rule = new Intl.PluralRules(loc, { type: 'ordinal' }).select(n);
      return `${numberStr}${ENGLISH_ORDINAL_SUFFIXES[rule] ?? 'th'}`;
    }
    return `${numberStr}.`;
  } catch {
    const mod100 = n % 100;
    if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
    const mod10 = n % 10;
    if (mod10 === 1) return `${n}st`;
    if (mod10 === 2) return `${n}nd`;
    if (mod10 === 3) return `${n}rd`;
    return `${n}th`;
  }
}

/** Format a countdown duration in seconds (`M:SS` or `H:MM:SS`). */
export function formatTournamentClock(seconds: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  return `${m}:${String(r).padStart(2, '0')}`;
}

/** Compact countdown for next scheduled break (`14m` when >= 60s, `<1m` when under a minute). */
export function formatTournamentBreakCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  if (s < 60) return '<1m';
  const mins = Math.ceil(s / 60);
  return `${mins}m`;
}
