import { computePlacePrize } from '../../lib/payoutMath';
import { CHIP_UNIT_CENTS, DIAMOND_UNIT_CENTS } from '../../../server/src/tournament/tournamentUnit';
// Input is the resolved Rewards ladder, not total tournament stacks or gross funding.
export function winnerLabel(award, id) {
  if (
    !award ||
    award.tournamentId !== id ||
    award.isSatellite ||
    ![CHIP_UNIT_CENTS, DIAMOND_UNIT_CENTS].includes(award.unitCents)
  )
    return '';
  const amount = computePlacePrize(award.placeLadderPool, award.parsedPlaces, 1, award.unitCents);
  if (!(amount > 0)) return '';
  return (
    amount.toLocaleString('en-US', { maximumFractionDigits: 2 }) +
    ' ' +
    (award.unitCents === DIAMOND_UNIT_CENTS ? 'Diamonds' : 'Chips')
  );
}
