import { PROMO_PLAY_THROUGH_SENDER_TERMS } from '../legal/promoPlayThroughTerms';
import PromoPlayThroughHelp from './PromoPlayThroughHelp';
import './PromoChipRulesHelp.css';

/** The sender's promo terms, one tap away and never a paragraph on the page. */
export default function PromoChipRulesHelp() {
  return (
    <div className="promo-chip-rules">
      <span>Promo Chip Rules</span>
      <PromoPlayThroughHelp>
        <p>{PROMO_PLAY_THROUGH_SENDER_TERMS}</p>
      </PromoPlayThroughHelp>
    </div>
  );
}
