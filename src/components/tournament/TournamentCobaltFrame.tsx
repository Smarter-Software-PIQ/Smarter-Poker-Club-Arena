import { memo, type CSSProperties } from 'react';
import './TournamentCobalt.css';

// The original brand and close glyphs remain on the shared sprite.
const ART = `${import.meta.env.BASE_URL}assets/club-buttons/cobalt-dashboard/approved-reference.webp`;
export const COBALT_ART_WIDTH = 1366;
export const COBALT_ART_HEIGHT = 1025;

type FrameVariant = 'dashboard' | 'break' | 'silver' | 'status';
export const COBALT_ELEMENTS = {
  brand: { x: 927, y: 153, width: 270, height: 27 },
  closeArt: { x: 1268, y: 149, width: 44, height: 44 },
} as const;

interface ArtRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Map a source crop rect `(x, y, width, height)` inside the `1366x1025` master
 * WebP to algebraically identical CSS sprite background coordinates. All slices
 * share one decoded GPU image texture in WebKit/Blink instead of mounting up to
 * 54 separate `<svg><image>` raster subtrees on multi-table break screens.
 */
function buildCobaltSpriteStyle({ x, y, width, height }: ArtRect): CSSProperties {
  const sizeX = ((COBALT_ART_WIDTH / width) * 100).toFixed(6);
  const sizeY = ((COBALT_ART_HEIGHT / height) * 100).toFixed(6);
  const posX = ((x / (COBALT_ART_WIDTH - width)) * 100).toFixed(6);
  const posY = ((y / (COBALT_ART_HEIGHT - height)) * 100).toFixed(6);
  return {
    backgroundImage: `url("${ART}")`,
    backgroundSize: `${sizeX}% ${sizeY}%`,
    backgroundPosition: `${posX}% ${posY}%`,
  };
}

const ELEMENT_STYLES = {
  brand: buildCobaltSpriteStyle(COBALT_ELEMENTS.brand),
  closeArt: buildCobaltSpriteStyle(COBALT_ELEMENTS.closeArt),
} as const;

export const TournamentCobaltFrame = memo(function TournamentCobaltFrame({
  variant = 'dashboard',
}: {
  variant?: FrameVariant;
}) {
  return (
    <span
      aria-hidden="true"
      className={`tournament-cobalt__chrome tournament-cobalt__chrome--${variant}`}
    />
  );
});

export const TournamentCobaltBrand = memo(function TournamentCobaltBrand() {
  return (
    <span className="tournament-cobalt__brand" role="img" aria-label="Smarter.Poker">
      <span className="tournament-cobalt__art" style={ELEMENT_STYLES.brand} />
    </span>
  );
});

export const TournamentCobaltCloseArt = memo(function TournamentCobaltCloseArt() {
  return (
    <span className="tournament-cobalt__close-art" aria-hidden="true">
      <span className="tournament-cobalt__art" style={ELEMENT_STYLES.closeArt} />
    </span>
  );
});

export const TournamentCobaltHeaderArt = memo(function TournamentCobaltHeaderArt() {
  return <span className="tournament-cobalt__header-art" aria-hidden="true" />;
});
