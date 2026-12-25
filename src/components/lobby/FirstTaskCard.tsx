import { starterReason, type EarnOffer } from '../../lib/earnDiamondsFeed';
import MicroTaskCard from './MicroTaskCard';

/** Best For You Now when it is a first task. */
export default function FirstTaskCard({
  offer,
  onOpen,
}: {
  offer: EarnOffer;
  onOpen: (offerId: string) => void;
}) {
  return (
    <MicroTaskCard
      offer={offer}
      reason={starterReason(offer)}
      onStart={(task) => onOpen(task.id)}
    />
  );
}
