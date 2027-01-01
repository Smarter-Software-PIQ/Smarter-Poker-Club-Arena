import { useId, type CSSProperties, type ReactNode } from 'react';

/** The live board, masthead and overlays share this coordinate system. */
export default function TableFelt({ src, children }: { src?: string; children: ReactNode }) {
  const detailId = 'felt-detail-' + useId().replace(/:/g, '');
  return (
    <div className="table-felt">
      {/* A mild, unity-gain sharpen on the static skin only. Preserve the
          transparent edge so no black fringe is introduced around the rail. */}
      <svg width="0" height="0" aria-hidden="true" style={{ position: 'absolute' }}>
        <defs>
          <filter id={detailId} colorInterpolationFilters="sRGB">
            <feConvolveMatrix
              order="3"
              kernelMatrix="0 -1 0 -1 16 -1 0 -1 0"
              divisor="12"
              preserveAlpha="true"
            />
          </filter>
        </defs>
      </svg>
      <img
        style={{ '--sp-felt-detail': `url(#${detailId})` } as CSSProperties}
        className="table-art"
        src={src}
        alt=""
        draggable={false}
        decoding="sync"
        loading="eager"
        fetchPriority="high"
      />
      <div className="table-rail">
        <div className="table-surface">{children}</div>
      </div>
    </div>
  );
}
