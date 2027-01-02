/**
 * A RETAINED HAND A REPLACEMENT ENGINE COMMITS IS COUNTED (2026-11-12,
 * HVH2D-EXE-002, the verifier's follow-up to #10640).
 *
 * `fn_ca_resume_hand_submission` commits a retained original through the same
 * door as every other hand, so the exact-memory trigger fires inside that call
 * on the row the ORIGINAL engine built. That engine's `logHandHistory` threw
 * before its own count (the hand was retained because its commit could not be
 * proved), so the hand was on neither side of the signal.
 *
 * `resumeRetainedHandSubmission` calls this only when the door answers
 * `financial_handoff: true`, which it does for the one call whose transaction
 * made the commit; any later call finds the receipt and answers false. The
 * resume answer carries no row facts, so the four columns the trigger reads
 * are read back from the stored row: one primary-key read per handed-off
 * hand, and a read only (the row is written by the accepted-hand transaction
 * and nowhere else). Not awaited, and it cannot throw: a failed or empty read
 * leaves the hand uncounted and the admission exactly as it was.
 *
 * THE LIFETIME PROFILES AND THE PLAYER HUD LEARN IT TOO (2026-12-25, alert 448614,
 * OpponentHudDrift). They are fed by `logHandHistory` and the Lightning settlement
 * only, so a handed-off hand was in hand_history and in nobody's profile: the two
 * tournament hands retained at 22:13 and committed at 22:14 Chicago on 2026-12-23
 * were the whole of that day's No Limit drift (18 of 492,472 dealt seats). The same one read
 * now carries the public columns the two stores parse, and each gets the hand once.
 * A hand the switch-on catch-up also read is refused by its id.
 *
 * SO IS A LIGHTNING HAND THAT SETTLED WITHOUT AN ANSWER TO ITS HOST (2026-12-31, alert 466539). The host learns a hand
 * from its own settle answer. A hand settled later from its kept result (LightningKeptHandSettler), or found already
 * settled when its result was offered for keeping (LightningUnsettledHand), never gave one: hand 0d280f9d ended as the
 * 01:00Z break began, settled at 01:05:05Z, and was in nobody's profile. Both call this, once per hand.
 */
import { opponentHudOnAcceptedHand } from '../OpponentHudStore.js';
import { playerHudOnAcceptedHand } from '../playerHud/PlayerHudFormatStore.js';
import { supabase } from './client.js';
import { countStoredHandMemoryDomain } from './handMemoryDomainSignal.js';

/** The memory-domain columns, and the public record the profile stores parse (no store copies a player's cards). */
const HANDED_OFF_HAND_COLUMNS =
  'id,created_at,ended_at,public_memory_domain,game_variant,tournament_id,big_blind,button_seat,bomb_pot,' +
  'community_cards,community_cards2,community_cards3,rit_boards,showdown,winners,players,actions';

export function learnHandedOffHand(handId: string, speed: 'table' | 'lightning' = 'table'): void {
  void (async () => {
    try {
      const { data, error } = await supabase
        .from('hand_history')
        .select(HANDED_OFF_HAND_COLUMNS)
        .eq('id', handId)
        .maybeSingle();
      if (error || !data) return;
      const row = data as unknown as Record<string, unknown>;
      countStoredHandMemoryDomain(row, speed);
      opponentHudOnAcceptedHand({ ...row, id: handId });
      playerHudOnAcceptedHand(row, handId);
    } catch {
      /* learning must never endanger an accepted hand */
    }
  })();
}
