import { useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { readClubPromoReady } from '../lib/clubPromoReady';
import { depositTextHref, type PromoCampaign } from '../lib/promoCampaigns';
import { referralIdFor } from '../lib/referralId';
import { reportError } from '../utils/errorReporter';

/** How long an out-of-chips player waits for the offer before the popup opens without it. */
export const DEPOSIT_OFFER_WAIT_MS = 2_500;

export interface FirstDepositOffer {
  campaign: PromoCampaign;
  /** Opens the player's own messages app, addressed and already written. */
  textHref: string;
}

type Answer = { scope: string; offer: FirstDepositOffer | null };

/**
 * The club's live First Deposit Bonus for this player, read only when `wanted`.
 * `settled` is true once there is an answer, or the wait is over: a slow read
 * never holds the popup, and a late one never rewrites a popup already open.
 */
export function useFirstDepositOffer(
  clubId: string | null | undefined,
  userId: string | null | undefined,
  wanted: boolean
): { settled: boolean; offer: FirstDepositOffer | null } {
  const scope = wanted && clubId && userId ? `${userId}:${clubId}` : null;
  const [answer, setAnswer] = useState<Answer | null>(null);
  const latest = useRef(scope);
  latest.current = scope;
  useEffect(() => {
    if (!scope || !clubId || !userId) {
      setAnswer(null);
      return;
    }
    let done = false;
    const settle = (offer: FirstDepositOffer | null) => {
      if (done || latest.current !== scope) return;
      done = true;
      setAnswer({ scope, offer });
    };
    const timer = setTimeout(() => settle(null), DEPOSIT_OFFER_WAIT_MS);
    void (async () => {
      try {
        const [ready, profile] = await Promise.all([
          readClubPromoReady(clubId, userId, { fresh: true }),
          supabase.from('profiles').select('player_number').eq('id', userId).maybeSingle(),
        ]);
        // Without the number the text still sends; it just does not name the player.
        if (profile.error) reportError(profile.error, 'useFirstDepositOffer.playerNumber');
        const number = profile.error ? null : referralIdFor(profile.data?.player_number);
        for (const campaign of ready.campaigns) {
          const textHref = depositTextHref(campaign, number);
          if (textHref) return settle({ campaign, textHref });
        }
        settle(null);
      } catch (err) {
        reportError(err, 'useFirstDepositOffer');
        settle(null);
      }
    })();
    return () => {
      done = true;
      clearTimeout(timer);
    };
  }, [scope, clubId, userId]);
  return answer && answer.scope === scope
    ? { settled: true, offer: answer.offer }
    : { settled: false, offer: null };
}
