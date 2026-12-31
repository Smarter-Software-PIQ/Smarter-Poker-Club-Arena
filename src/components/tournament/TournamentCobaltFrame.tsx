import { memo, type CSSProperties } from 'react';
import './TournamentCobalt.css';

// The owner's approved board is retained byte-for-byte. These viewports use
// only its decorative artwork; tournament names, values and controls remain
// real DOM. Nine slices preserve the bevels when the break card changes height.
const ART = `${import.meta.env.BASE_URL}assets/club-buttons/cobalt-dashboard/approved-reference.webp`;
export const COBALT_ART_WIDTH = 1366;
export const COBALT_ART_HEIGHT = 1025;

type FrameVariant = 'break' | 'panel' | 'silver' | 'status';
export const COBALT_FRAMES = {
  // Left outer silver bevel starts at x=802 (x=1325 is dark outer margin).
  break: { x: 802, y: 137, width: 523, height: 687, side: 20, top: 18, bottom: 20 },
  // The break card's rim for a panel with no close button. The master's painted
  // close circle reaches into the top rail's right end and the right rail, so
  // the panel draws the clean left side of the rim again in mirror.
  panel: { x: 802, y: 137, width: 523, height: 687, side: 20, top: 18, bottom: 20 },
  silver: { x: 848, y: 520, width: 435, height: 64, side: 24, top: 12, bottom: 12 },
  status: { x: 823, y: 734, width: 481, height: 59, side: 16, top: 9, bottom: 9 },
} as const;

export const COBALT_ELEMENTS = {
  silverCenter: { x: 900, y: 532, width: 12, height: 40 },
  brand: { x: 927, y: 153, width: 270, height: 27 },
  closeArt: { x: 1268, y: 149, width: 44, height: 44 },
  headerArt: { x: 815, y: 190, width: 499, height: 21 },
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

interface PrecomputedSlice {
  key: string;
  isSurface: boolean;
  style: CSSProperties | null;
  /** The same art facing the other way: beside `style`, or instead of it. */
  mirror?: 'beside' | 'only';
}

const ELEMENT_STYLES = {
  silverCenter: buildCobaltSpriteStyle(COBALT_ELEMENTS.silverCenter),
  brand: buildCobaltSpriteStyle(COBALT_ELEMENTS.brand),
  closeArt: buildCobaltSpriteStyle(COBALT_ELEMENTS.closeArt),
  headerArt: buildCobaltSpriteStyle(COBALT_ELEMENTS.headerArt),
} as const;

function precomputeFrameSlices(variant: FrameVariant): readonly PrecomputedSlice[] {
  const frame = COBALT_FRAMES[variant];
  const columns = [frame.side, frame.width - 2 * frame.side, frame.side];
  const rows = [frame.top, frame.height - frame.top - frame.bottom, frame.bottom];
  const colOffsets = [0, columns[0], columns[0] + columns[1]];
  const rowOffsets = [0, rows[0], rows[0] + rows[1]];
  const out: PrecomputedSlice[] = [];
  for (let row = 0; row < 3; row += 1) {
    for (let column = 0; column < 3; column += 1) {
      const isSurface = row === 1 && column === 1;
      const mirror =
        variant !== 'panel' || isSurface || column === 0
          ? undefined
          : column === 2
            ? 'only'
            : row === 0
              ? 'beside'
              : undefined;
      const style = isSurface
        ? variant === 'silver'
          ? ELEMENT_STYLES.silverCenter
          : null
        : buildCobaltSpriteStyle({
            x: frame.x + colOffsets[mirror === 'only' ? 0 : column],
            y: frame.y + rowOffsets[row],
            width: columns[column] / (mirror === 'beside' ? 2 : 1),
            height: rows[row],
          });
      out.push({ key: `${row}-${column}`, isSurface, style, mirror });
    }
  }
  return out;
}

const FRAME_SLICES: Record<FrameVariant, readonly PrecomputedSlice[]> = {
  break: precomputeFrameSlices('break'),
  panel: precomputeFrameSlices('panel'),
  silver: precomputeFrameSlices('silver'),
  status: precomputeFrameSlices('status'),
};

export const TournamentCobaltFrame = memo(function TournamentCobaltFrame({
  variant = 'dashboard',
}: {
  variant?: FrameVariant | 'dashboard';
}) {
  if (variant === 'dashboard') {
    return (
      <span
        className="tournament-cobalt__chrome tournament-cobalt__chrome--dashboard"
        aria-hidden="true"
      />
    );
  }
  const slices = FRAME_SLICES[variant];
  return (
    <span
      className={`tournament-cobalt__chrome tournament-cobalt__chrome--${variant}`}
      aria-hidden="true"
    >
      {slices.map((slice) => (
        <span
          key={slice.key}
          className={`tournament-cobalt__slice${slice.isSurface ? ' tournament-cobalt__surface' : ''}`}
          data-mirror={slice.mirror}
        >
          {slice.style && slice.mirror !== 'only' && (
            <span className="tournament-cobalt__art" style={slice.style} />
          )}
          {slice.style && slice.mirror && (
            <span
              className="tournament-cobalt__art tournament-cobalt__art--mirror"
              style={slice.style}
            />
          )}
        </span>
      ))}
    </span>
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
  return (
    <span className="tournament-cobalt__header-art" aria-hidden="true">
      <span className="tournament-cobalt__art" style={ELEMENT_STYLES.headerArt} />
    </span>
  );
});
