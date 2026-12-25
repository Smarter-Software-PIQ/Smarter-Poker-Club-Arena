import { cashoutService } from './CashoutService';
import type { PromoPayoutFacts } from '../utils/promoPayoutGate';
import { reportError } from '../utils/errorReporter';

/**
 * Who may decide each pending request, from the cashout queue's own verified
 * reader. Words only: an unreadable queue is an empty map and the server still
 * rules on every decision.
 */
export async function readPendingCashoutGates(
  userId: string,
  clubUuid: string
): Promise<Record<string, PromoPayoutFacts>> {
  try {
    const rows = await cashoutService.getAgentPendingCashouts(userId, clubUuid);
    return Object.fromEntries(
      rows.map(({ id, isPromoOnly, canDecide, payoutOpensAt }) => [
        id,
        { isPromoOnly, canDecide, payoutOpensAt },
      ])
    );
  } catch (err) {
    reportError(err, 'CashoutGateService.readPendingCashoutGates');
    return {};
  }
}
