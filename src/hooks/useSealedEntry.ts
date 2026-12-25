import { useEffect, useRef } from 'react';
import type { SealedEntry } from '../components/games/SealedGame';
import type { EarnedGameAward, BonusGuarantee } from '../services/WheelBonusEntryService';
import type { CrashRound } from '../services/DiamondGamesService';
import type { ChoiceRound } from '../services/DiamondChoiceService';
import { sealedCrashRound, sealedRound } from '../utils/sealedGame';

/**
 * A GAME WON UNDER WHEEL CONTRACT 7 IS HANDED TO THE SEALED PAGE.
 *
 * Crash, Donkey Cross and Mines each have one route, and it serves both the
 * live games of contract 6 (cash out, cross, book) and the sealed ones of
 * contract 7. The route's own page reads the award as it always has; the moment
 * the server's quote, or a receipt the page recovered, says the game is sealed,
 * it is passed to `onSealed` and the live page is taken down. Nothing here can
 * see a contract 6 game, so nothing about it changes.
 */
export function useSealedEntry(
  clubUuid: string | null,
  earned: {
    award: EarnedGameAward | null;
    quote: BonusGuarantee | null;
    recoveredResult: Record<string, unknown> | null;
    requested: boolean;
  },
  round: CrashRound | ChoiceRound | null,
  onSealed: (clubUuid: string, entry: SealedEntry) => void
) {
  const pass = useRef(onSealed);
  pass.current = onSealed;
  const { award, quote, recoveredResult, requested } = earned;
  useEffect(() => {
    if (!clubUuid) return;
    if (round) {
      const played =
        'round_id' in round
          ? sealedCrashRound(round)
          : sealedRound(round as unknown as Record<string, unknown>);
      if (played) pass.current(clubUuid, { round: played });
      return;
    }
    if (award && quote?.sealed) {
      pass.current(clubUuid, { award, quote: quote.sealed });
      return;
    }
    // Only the wheel's own link reopens a finished game, as on the live pages.
    const played = requested && recoveredResult ? sealedRound(recoveredResult) : null;
    if (played) pass.current(clubUuid, { round: played });
  }, [award, clubUuid, quote, recoveredResult, requested, round]);
}
