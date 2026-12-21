import { Link, useInRouterContext } from 'react-router-dom';
import { PROMO_RULES_PATH } from '../../lib/freerollPromoDisclosure';

/**
 * Renders a client-side Router Link to Promo Play Through Rules when inside a
 * Router, and falls back to an ordinary anchor outside a Router (for app-root
 * portals and standalone unit harnesses).
 */
export function PromoRulesInlineLink({
  label = 'Promo Rules',
  className,
  onNavigate,
}: {
  label?: string;
  className?: string;
  onNavigate?: () => void;
}) {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return (
      <Link to={PROMO_RULES_PATH} className={className} onClick={onNavigate}>
        {label}
      </Link>
    );
  }
  return (
    <a href={PROMO_RULES_PATH} className={className} onClick={onNavigate}>
      {label}
    </a>
  );
}
