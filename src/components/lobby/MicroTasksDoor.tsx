import PromoArt from './PromoArt';
import './ClubPromotions.css';

/** The one Micro Tasks card in All Offers. It opens the Micro Tasks view. */
export default function MicroTasksDoor({ count, onOpen }: { count: number; onOpen: () => void }) {
  return (
    <button type="button" className="promo-card" data-action="See All" onClick={onOpen}>
      <PromoArt banner="micro-tasks" icon="claim-reward" />
      <span className="promo-card__name">Micro Tasks</span>
      <small>
        <b className="promo-card__live">
          {count.toLocaleString('en-US')} Tasks And Surveys Open Now
        </b>
        Finish One On A Partner Site And Earn Diamonds
      </small>
    </button>
  );
}
