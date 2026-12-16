import { memo } from 'react';
import './TournamentCobalt.css';

// The owner's approved board is retained byte-for-byte. These viewports use
// only its decorative artwork; tournament names, values and controls remain
// real DOM. Nine slices preserve the bevels when the dashboard changes height.
const ART = `${import.meta.env.BASE_URL}assets/club-buttons/cobalt-dashboard/approved-reference.webp`;
export const COBALT_ART_WIDTH = 1366;
export const COBALT_ART_HEIGHT = 1025;

type FrameVariant = 'dashboard' | 'break' | 'silver' | 'status';
export const COBALT_FRAMES = {
  dashboard: { x: 35, y: 525, width: 719, height: 309, side: 24, top: 17, bottom: 20 },
  // Left outer silver bevel starts at x=802 (x=1325 is dark outer margin).
  break: { x: 802, y: 137, width: 523, height: 687, side: 20, top: 18, bottom: 20 },
  silver: { x: 848, y: 520, width: 435, height: 64, side: 24, top: 12, bottom: 12 },
  status: { x: 823, y: 734, width: 481, height: 59, side: 16, top: 9, bottom: 9 },
} as const;

export const COBALT_ELEMENTS = {
  silverCenter: { x: 900, y: 532, width: 12, height: 40 },
  brand: { x: 927, y: 153, width: 270, height: 27 },
  closeArt: { x: 1268, y: 149, width: 44, height: 44 },
  headerArt: { x: 815, y: 190, width: 499, height: 21 },
} as const;

function Artwork({ x, y, width, height }: { x: number; y: number; width: number; height: number }) {
  return (
    <svg
      viewBox={`${x} ${y} ${width} ${height}`}
      preserveAspectRatio="none"
      focusable="false"
      aria-hidden="true"
    >
      <image href={ART} width={COBALT_ART_WIDTH} height={COBALT_ART_HEIGHT} />
    </svg>
  );
}

export const TournamentCobaltFrame = memo(function TournamentCobaltFrame({
  variant = 'dashboard',
}: {
  variant?: FrameVariant;
}) {
  const frame = COBALT_FRAMES[variant];
  const columns = [frame.side, frame.width - 2 * frame.side, frame.side];
  const rows = [frame.top, frame.height - frame.top - frame.bottom, frame.bottom];
  return (
    <span
      className={`tournament-cobalt__chrome tournament-cobalt__chrome--${variant}`}
      aria-hidden="true"
    >
      {rows.flatMap((height, row) =>
        columns.map((width, column) => (
          <span
            key={`${row}-${column}`}
            className={`tournament-cobalt__slice${row === 1 && column === 1 ? ' tournament-cobalt__surface' : ''}`}
          >
            {row === 1 && column === 1 && variant === 'silver' && (
              <Artwork {...COBALT_ELEMENTS.silverCenter} />
            )}
            {!(row === 1 && column === 1) && (
              <Artwork
                x={frame.x + columns.slice(0, column).reduce((sum, value) => sum + value, 0)}
                y={frame.y + rows.slice(0, row).reduce((sum, value) => sum + value, 0)}
                width={width}
                height={height}
              />
            )}
          </span>
        ))
      )}
    </span>
  );
});

export const TournamentCobaltBrand = memo(function TournamentCobaltBrand() {
  return (
    <span className="tournament-cobalt__brand" role="img" aria-label="Smarter.Poker">
      <Artwork {...COBALT_ELEMENTS.brand} />
    </span>
  );
});

export const TournamentCobaltCloseArt = memo(function TournamentCobaltCloseArt() {
  return (
    <span className="tournament-cobalt__close-art" aria-hidden="true">
      <Artwork {...COBALT_ELEMENTS.closeArt} />
    </span>
  );
});

export const TournamentCobaltHeaderArt = memo(function TournamentCobaltHeaderArt() {
  return (
    <span className="tournament-cobalt__header-art" aria-hidden="true">
      <Artwork {...COBALT_ELEMENTS.headerArt} />
    </span>
  );
});
