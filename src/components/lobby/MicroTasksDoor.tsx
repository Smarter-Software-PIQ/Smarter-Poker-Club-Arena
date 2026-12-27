import PromoArt from './PromoArt';
import './ClubPromotions.css';

/** The one Micro Tasks card in Active and All Offers. It opens the Micro Tasks view. */
export default function MicroTasksDoor({ count, onOpen }: { count: number; onOpen: () => void }) {
  return (
    <button type="button" className="promo-card" data-action="See All" onClick={onOpen}>
      <PromoArt banner="micro-tasks" icon="claim-reward" />
      <span className="promo-card__name">Micro Tasks</span>
      <small>
        <b className="promo-card__live">
          {count.toLocaleString('en-US')} {count === 1 ? 'Listing' : 'Listings'}
        </b>
        Check Device Requirements And Rewards Before You Start
      </small>
    </button>
  );
}
