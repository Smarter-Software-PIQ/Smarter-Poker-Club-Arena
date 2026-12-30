import { supabase } from '../lib/supabase';
import { reportError } from '../utils/errorReporter';
import type { StatsClubId, StatsScope } from './statsScope';

export interface FeeReceipt {
  id: string;
  kind: 'cash' | 'tournament';
  at: string;
  amount: number;
  /** A tournament fee is held until its event ends, then collected or refunded. */
  status: 'collected' | 'held' | 'refunded';
  club_name: string | null;
  game_name: string | null;
  hand_number: string | null;
  pot: number | null;
}
export interface FeeReceiptPage {
  receipts: FeeReceipt[];
  more: boolean;
}

const PAGE_SIZE = 20;

export const FeeReceiptService = {
  /** The caller's own fees after `after`; null when the read failed, which is not "no fees". */
  async getMine(
    scope: StatsScope,
    clubId: StatsClubId,
    after: FeeReceipt | null = null
  ): Promise<FeeReceiptPage | null> {
    try {
      const { data, error } = await supabase.rpc('ca_my_fee_receipts', {
        p_asset: scope,
        p_club_id: clubId,
        p_before: after?.at ?? null,
        p_before_id: after?.id ?? null,
        p_limit: PAGE_SIZE,
      });
      if (error) throw error;
      const page = data as Partial<FeeReceiptPage> | null;
      if (!Array.isArray(page?.receipts)) throw new Error('invalid_fee_receipts');
      return {
        receipts: page.receipts.map((r) => ({ ...r, amount: Number(r.amount) })),
        more: page.more === true,
      };
    } catch (err) {
      reportError(err, 'FeeReceiptService.getMine');
      return null;
    }
  },
};
