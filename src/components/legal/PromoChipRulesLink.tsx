import { Link } from 'react-router-dom';
import './PromoChipRulesLink.css';

export default function PromoChipRulesLink({ club }: { club?: string | null }) {
  return (
    <Link
      className="arena-ledger-row promo-rules-link"
      to="/legal/promo-chips"
      state={club ? { promoClub: club } : null}
      aria-label="Promo Chip Rules"
    >
      <span>Promo Chip Rules</span> <small>2× / 4× Examples</small>
    </Link>
  );
}
