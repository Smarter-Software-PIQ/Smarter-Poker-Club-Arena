/**
 * EMPTYING THE CLUB BANK. A club joins a union with no chips left in it. This is how the owner of a
 * club in no union gives up the chips that are the club's own. They go back to the Mint for good.
 * The database decides who may ask, what is in the way and what every amount is.
 */
import { supabase } from '../lib/supabase';

export interface ClubBankHoldings {
  clubName: string;
  /** Whose money or game still stands in the way, in the owner's words. */
  reason: string | null;
  bank: number;
  spins: number;
  jackpot: number;
  promo: number;
  insurance: number;
  total: number;
}

const amount = (value: unknown, name: string): number => {
  const n = Number(value);
  if (value === null || value === undefined || !Number.isFinite(n))
    throw new Error(`The Club Bank Answer Had No ${name}`);
  return n;
};

/** Null when this club has nothing to do here: it is in a union. */
export async function readClubBankHoldings(clubId: string): Promise<ClubBankHoldings | null> {
  const { data, error } = await supabase.rpc('fn_club_bank_emptying_state', { p_club_id: clubId });
  if (error) throw error;
  const answer = data as Record<string, unknown> | null;
  if (answer?.applies !== true) return null;
  return {
    clubName: String(answer.club_name ?? ''),
    reason: typeof answer.reason === 'string' ? answer.reason : null,
    bank: amount(answer.bank, 'Bank'),
    spins: amount(answer.spins, 'Spins'),
    jackpot: amount(answer.jackpot, 'Jackpot'),
    promo: amount(answer.promo, 'Promo'),
    insurance: amount(answer.insurance, 'Insurance'),
    total: amount(answer.total, 'Total'),
  };
}

/** The database answered and said no, so nothing moved. */
export class ClubBankRefusedError extends Error {}

/**
 * The chips that went back to the Mint. `total` is the figure the owner read: the database refuses if
 * it is no longer true. `requestId` names this one decision, so asking again after a lost answer is
 * answered from its receipt and gives nothing back twice.
 */
export async function emptyClubBank(
  clubId: string,
  confirmedName: string,
  total: number,
  requestId: string
): Promise<number> {
  const { data, error } = await supabase.rpc('fn_club_empties_its_bank', {
    p_club_id: clubId,
    p_confirm_name: confirmedName,
    p_total: total,
    p_request_id: requestId,
  });
  if (error) throw error;
  const answer = data as { success?: boolean; error?: string; chips_retired?: unknown } | null;
  if (answer?.success !== true)
    throw new ClubBankRefusedError(answer?.error || 'The Club Bank Could Not Be Emptied');
  return amount(answer.chips_retired, 'Total');
}
