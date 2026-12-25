import {
  promoBannerUrl,
  promoIconUrl,
  type PromoBanner,
  type PromoDoorBanner,
  type PromoIcon,
} from '../../lib/promoArt';
import './ClubPromotions.css';

/** The banner and the icon of one promo card. Decorative: the card's words name it. */
export default function PromoArt({
  banner,
  icon,
}: {
  banner: PromoBanner | PromoDoorBanner;
  icon: PromoIcon;
}) {
  return (
    <>
      <img
        className="promo-card__banner"
        src={promoBannerUrl(banner)}
        alt=""
        width={1600}
        height={800}
        loading="lazy"
        decoding="async"
      />
      <img
        className="promo-card__icon"
        src={promoIconUrl(icon)}
        alt=""
        width={512}
        height={512}
        loading="lazy"
        decoding="async"
      />
    </>
  );
}
