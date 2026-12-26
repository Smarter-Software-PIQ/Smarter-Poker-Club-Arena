/**
 * THE EMERGENCY MONEY FREEZE, AS THE OWNER READS AND CLEARS IT (2026-12-24).
 *
 * `fn_ca_emergency_money_freeze_evidence` says why every chip stopped and moves nothing.
 * `fn_ca_emergency_money_freeze_clear_one` ends the freeze that was read, and no other: the database checks the owner, the live
 * session, the second factor and the reason, and records who cleared it and why. This file is the
 * only caller of the clear in the app, and only the Money Freeze desk calls this file.
 */
import { supabase } from '../lib/supabase';

/** The database refuses a shorter reason. */
export const FREEZE_REASON_MIN_CHARS = 10;

export interface FreezeRoute {
  fromType: string;
  toType: string;
  category: string;
  total: number;
  recipients: number;
  /** Who was paid; null on evidence written before the alarm recorded it. */
  toHorses: boolean | null;
}
export interface FreezeEvidence {
  amount: number;
  threshold: number;
  /** When the alarm froze: everything here is what it saw at that moment. */
  trippedAt: string | null;
  windowMinutes: number;
  movements: number;
  recipients: number;
  topCategories: { category: string; total: number }[];
  routes: FreezeRoute[];
  knownRoutine: { matches: boolean; sharePercent: number; categories: string[] };
}
export interface FreezeRecord {
  id: string;
  openedAt: string;
  clearedAt: string | null;
  reason: string;
  clearReason: string | null;
}
export interface MoneyFreeze {
  open: boolean;
  freeze: (FreezeRecord & { automatic: boolean }) | null;
  evidence: FreezeEvidence | null;
  history: FreezeRecord[];
}
export type FreezeAnswer<T> =
  | { ok: true; value: T }
  | { ok: false; message: string; notOwner?: boolean };

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.map(obj) : []);
const num = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

const record = (v: Json): FreezeRecord => ({
  id: str(v.id),
  openedAt: str(v.opened_at),
  clearedAt: str(v.cleared_at) || null,
  reason: str(v.reason),
  clearReason: str(v.clear_reason) || null,
});

export function readMoneyFreeze(data: unknown): MoneyFreeze {
  const d = obj(data);
  const f = d.freeze ? obj(d.freeze) : null;
  const e = d.evidence ? obj(d.evidence) : null;
  const routine = obj(e?.known_routine);
  return {
    open: d.open === true,
    freeze: f && { ...record(f), automatic: f.automatic === true },
    evidence: e && {
      amount: num(e.amount),
      threshold: num(e.threshold),
      trippedAt: str(e.tripped_at) || null,
      windowMinutes: num(e.window_minutes),
      movements: num(e.movements),
      recipients: num(e.recipients),
      topCategories: list(e.top_categories).map((c) => ({
        category: str(c.category),
        total: num(c.total),
      })),
      routes: list(e.routes).map((r) => ({
        fromType: str(r.from_type),
        toType: str(r.to_type),
        category: str(r.category),
        total: num(r.total),
        recipients: num(r.recipients),
        toHorses: typeof r.to_horses === 'boolean' ? r.to_horses : null,
      })),
      knownRoutine: {
        matches: routine.matches === true,
        sharePercent: num(routine.share_percent),
        categories: Array.isArray(routine.categories) ? routine.categories.map(String) : [],
      },
    },
    history: list(d.history).map(record),
  };
}

const REFUSED: Record<string, string> = {
  not_owner:
    'Only The Owner Account Can Read Or End A Freeze. Sign Out, Then Sign In With The Owner Account',
  reason_too_short: `Write A Reason Of At Least ${FREEZE_REASON_MIN_CHARS} Characters`,
  another_freeze: 'A New Freeze Opened. Read Its Evidence First',
  not_open: 'Nothing Is Frozen. The Freeze Was Already Cleared',
};
const FAILED = 'The Server Did Not Answer. Try Again';
const refusal = (data: unknown) => ({
  ok: false as const,
  message: REFUSED[str(obj(data).refused_reason)] ?? FAILED,
  notOwner: obj(data).refused_reason === 'not_owner',
});

export async function fetchMoneyFreeze(): Promise<FreezeAnswer<MoneyFreeze>> {
  try {
    const { data, error } = await supabase.rpc('fn_ca_emergency_money_freeze_evidence');
    if (error) return { ok: false, message: FAILED };
    if (obj(data).ok !== true) return refusal(data);
    return { ok: true, value: readMoneyFreeze(data) };
  } catch {
    return { ok: false, message: FAILED };
  }
}

export async function clearMoneyFreeze(
  freezeId: string,
  reason: string
): Promise<FreezeAnswer<{ id: string }>> {
  try {
    const { data, error } = await supabase.rpc('fn_ca_emergency_money_freeze_clear_one', {
      p_freeze_id: freezeId,
      p_reason: reason.trim(),
    });
    if (error) return { ok: false, message: 'Not Cleared. Chip Moves Are Still Stopped' };
    if (obj(data).ok !== true) return refusal(data);
    return { ok: true, value: { id: str(obj(data).freeze_id) } };
  } catch {
    return { ok: false, message: 'No Answer Came Back. Read The Freeze Again Before Retrying' };
  }
}

const NAMES: Record<string, string> = {
  club_treasury: 'Club Bank',
  union_bank: 'Union Bank',
  union_wallet: 'Union Wallet',
  club_wallet: 'Club Wallet',
  system_mint: 'Mint',
  bbj_pool: 'Bad Beat Jackpot',
  player_wallet: 'Player Wallets',
  agent_wallet: 'Agent Wallets',
  promo_wallet: 'Promo Wallets',
  horse_funding: 'Horse Top-Ups',
  club_bank_send: 'Club Bank Sends',
};
/** A ledger word as a person reads it: club_treasury is Club Bank, agent_send is Agent Send. */
export const ledgerName = (word: string): string =>
  NAMES[word] ??
  (word || 'unknown').replace(/_/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
