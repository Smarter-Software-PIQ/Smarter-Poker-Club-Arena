import { supabase } from '../lib/supabase';
import { parsePayoutOpensAt, type PromoPayoutFacts } from '../utils/promoPayoutGate';
import { reportError } from '../utils/errorReporter';

/**
 * Who may decide each pending request, from the same server card as the queue.
 * Words only: an unreadable answer is an empty map and the server still rules.
 */
export async function readPendingCashoutGates(
  clubUuid: string
): Promise<Record<string, PromoPayoutFacts>> {
  try {
    const { data, error } = await supabase.rpc('fn_cashout_queue_v2', {
      p_club_id: clubUuid,
      p_status: 'pending',
    });
    if (error || !Array.isArray(data)) return {};
    const gates: Record<string, PromoPayoutFacts> = {};
    for (const row of data as Record<string, unknown>[]) {
      if (!row || typeof row.id !== 'string' || typeof row.can_decide !== 'boolean') continue;
      gates[row.id] = {
        isPromoOnly: row.is_promo_only === true,
        canDecide: row.can_decide,
        payoutOpensAt: parsePayoutOpensAt(row.payout_opens_at),
      };
    }
    return gates;
  } catch (err) {
    reportError(err, 'CashoutGateService.readPendingCashoutGates');
    return {};
  }
}
