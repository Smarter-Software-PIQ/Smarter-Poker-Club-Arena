import { useEffect, useRef } from 'react';
import { HAND_HISTORY_PAGE } from '../lib/handHistoryLive';
import { handHistoryService } from '../services/HandHistoryService';
import {
  KNOCKOUT_REPLAY_MS,
  savedHandKnockouts,
  type KnockoutHand,
} from '../utils/bountyBroadcast';
import { reportError } from '../utils/errorReporter';
import { serverNow } from '../utils/serverClock';

/**
 * Immediate rebuys can bypass both elimination broadcasts. The saved-hand
 * notification is discrete, but unlike seat_knockout it is not retained by
 * the hub. Read the viewer's committed hands on admission and on a socket
 * gap, including hands saved while tournament metadata was still loading.
 * Every source enters the same hand/victim guard at the chair.
 */
export function useCommittedKnockouts(
  tableId: string | undefined,
  tournamentId: string | undefined,
  viewerId: string,
  engineLastEvent: Record<string, unknown> | null,
  queueSeatKnockout: (event: Record<string, unknown>) => void
) {
  const receive = useRef<((event: Record<string, unknown>) => void) | null>(null);
  useEffect(() => {
    if (!tableId || !tournamentId || !viewerId || viewerId === 'guest') return;
    let active = true;
    const reading = new Set<string>();
    const delivered = new Set<string>();
    const present = (data: KnockoutHand) => {
      if (
        !active ||
        data.table_id !== tableId ||
        data.tournament_id !== tournamentId ||
        !data.id ||
        delivered.has(data.id)
      )
        return;
      for (const hit of savedHandKnockouts(data, tournamentId)) queueSeatKnockout(hit);
      delivered.add(data.id);
      const oldest = delivered.values().next();
      if (delivered.size > HAND_HISTORY_PAGE && !oldest.done) delivered.delete(oldest.value);
    };

    const recover = async () => {
      const since = serverNow() - KNOCKOUT_REPLAY_MS;
      try {
        const hands = await handHistoryService.getRecentKnockoutHands(tableId, since);
        for (const hand of hands) present(hand);
      } catch (error) {
        reportError(error, 'TablePage.knockout_gap_read_failed');
      }
    };

    async function take(id: string) {
      if (reading.has(id) || delivered.has(id)) return;
      reading.add(id);
      try {
        const hand = await handHistoryService.getKnockoutHand(id);
        if (hand) present(hand);
      } catch (error) {
        reportError(error, 'TablePage.saved_knockout_read_failed');
        // A failed read is not a playback receipt. One bounded review also
        // covers another hand committed during the failed request.
        if (active) await recover();
      } finally {
        reading.delete(id);
      }
    }

    receive.current = (event) => {
      if (event.type === 'engine_event_gap') {
        void recover();
      } else if (
        (event.type === 'hand_history_saved' || event.type === 'observed_hand_saved') &&
        event.table_id === tableId &&
        typeof event.hand_id === 'string' &&
        event.hand_id
      ) {
        void take(event.hand_id);
      }
    };
    void recover();
    return () => {
      active = false;
      receive.current = null;
    };
  }, [tableId, tournamentId, viewerId, queueSeatKnockout]);

  useEffect(() => {
    if (engineLastEvent) receive.current?.(engineLastEvent);
  }, [engineLastEvent, tableId, tournamentId, viewerId]);
}
