import React from 'react';

export function TrophyCrestIcon({ className = '' }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 28 28"
      width="22"
      height="22"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient
          id="lb-trophy-metal"
          x1="5"
          y1="3"
          x2="23"
          y2="24"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="38%" stopColor="#C8D8E8" />
          <stop offset="100%" stopColor="#586C82" />
        </linearGradient>
      </defs>
      <path
        d="M8.5 5H19.5V10.8C19.5 13.95 17.04 16.5 14 16.5C10.96 16.5 8.5 13.95 8.5 10.8V5Z"
        fill="url(#lb-trophy-metal)"
        stroke="#ECF4FC"
        strokeWidth="1.1"
      />
      <path
        d="M8.5 6.8H5.4C5.4 9.8 6.6 11.4 8.6 11.8M19.5 6.8H22.6C22.6 9.8 21.4 11.4 19.4 11.8"
        stroke="#C8D8E8"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
      <path d="M14 16.5V20.5" stroke="#D5E3F0" strokeWidth="2.1" strokeLinecap="round" />
      <path
        d="M9.8 20.8H18.2L19.4 23.5H8.6L9.8 20.8Z"
        fill="url(#lb-trophy-metal)"
        stroke="#ECF4FC"
        strokeWidth="0.9"
      />
    </svg>
  );
}

export function GoldTrophyIcon({ className = '' }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient
          id="lb-gold-trophy"
          x1="3"
          y1="2"
          x2="21"
          y2="22"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#FFF7C8" />
          <stop offset="42%" stopColor="#F2BE4B" />
          <stop offset="100%" stopColor="#8A5910" />
        </linearGradient>
      </defs>
      <path
        d="M7 3.8H17V9.4C17 12.2 14.76 14.5 12 14.5C9.24 14.5 7 12.2 7 9.4V3.8Z"
        fill="url(#lb-gold-trophy)"
        stroke="#FFEFB8"
        strokeWidth="1.1"
      />
      <path
        d="M7 5.8H4.4C4.4 8.7 5.5 10.2 7.2 10.5M17 5.8H19.6C19.6 8.7 18.5 10.2 16.8 10.5"
        stroke="#F2BE4B"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
      <path d="M12 14.5V18" stroke="#F2BE4B" strokeWidth="2" strokeLinecap="round" />
      <path
        d="M8.4 18.4H15.6L16.6 21H7.4L8.4 18.4Z"
        fill="url(#lb-gold-trophy)"
        stroke="#FFEFB8"
        strokeWidth="0.9"
      />
    </svg>
  );
}

export function HeaderChevronWing({ side }: { side: 'left' | 'right' }) {
  return (
    <svg
      className={`lb-title-wing lb-title-wing--${side}`}
      viewBox="0 0 46 28"
      width="34"
      height="22"
      fill="none"
      aria-hidden="true"
      style={side === 'right' ? { transform: 'scaleX(-1)' } : undefined}
    >
      <path d="M0 14H28" stroke="#4CAEE0" strokeOpacity="0.45" strokeWidth="1" />
      <path d="M10 6L24 14L10 22" stroke="#5CC9F5" strokeOpacity="0.34" strokeWidth="1" />
      <path
        d="M40 3L29 14L40 25"
        stroke="#88DFFF"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function SearchGlassIcon({ className = '' }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 20 20"
      width="17"
      height="17"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="8.8" cy="8.8" r="5.6" stroke="currentColor" strokeWidth="1.65" />
      <path
        d="M13.2 13.2L16.8 16.8"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function ChevronIcon({
  direction = 'down',
  className = '',
}: {
  direction?: 'up' | 'down';
  className?: string;
}) {
  return (
    <svg
      className={className}
      viewBox="0 0 12 8"
      width="10"
      height="7"
      fill="none"
      aria-hidden="true"
      style={{
        transform: direction === 'up' ? 'rotate(180deg)' : undefined,
        transition: 'transform 0.2s ease',
      }}
    >
      <path d="M1.2 1.2L6 6.6L10.8 1.2H1.2Z" fill="currentColor" />
    </svg>
  );
}

const SHIELD_GRADIENTS: Record<
  'hero' | 'gold' | 'silver' | 'bronze' | 'steel',
  {
    outerTop: string;
    outerBot: string;
    innerTop: string;
    innerBot: string;
    stroke: string;
    wing: string;
  }
> = {
  hero: {
    outerTop: '#96B5D4',
    outerBot: '#294260',
    innerTop: '#244568',
    innerBot: '#0F1F35',
    stroke: '#DCEAF8',
    wing: '#BCD4EC',
  },
  gold: {
    outerTop: '#FFE9A3',
    outerBot: '#8A5B10',
    innerTop: '#9E701B',
    innerBot: '#462C06',
    stroke: '#FFF0BA',
    wing: '#F7CE66',
  },
  silver: {
    outerTop: '#F0F6FC',
    outerBot: '#55677B',
    innerTop: '#63788E',
    innerBot: '#273445',
    stroke: '#F4F9FF',
    wing: '#D4E1EE',
  },
  bronze: {
    outerTop: '#FFC796',
    outerBot: '#743B16',
    innerTop: '#8C4C22',
    innerBot: '#3C1D0B',
    stroke: '#FFD2A8',
    wing: '#EA9F64',
  },
  steel: {
    outerTop: '#4A5F78',
    outerBot: '#1B283A',
    innerTop: '#1A293E',
    innerBot: '#0C1422',
    stroke: '#8197B0',
    wing: '#8197B0',
  },
};

export function RankShield({
  rank,
  label,
  size = 'row',
}: {
  rank: number | null;
  label: string;
  size?: 'hero' | 'row';
}) {
  const tier =
    size === 'hero'
      ? 'hero'
      : rank === 1
        ? 'gold'
        : rank === 2
          ? 'silver'
          : rank === 3
            ? 'bronze'
            : 'steel';
  const hasWings = tier !== 'steel';
  const pal = SHIELD_GRADIENTS[tier];
  const uid = `lb-sh-${tier}-${size}`;

  return (
    <span className={`lb-shield lb-shield--${tier} lb-shield--${size}`}>
      {hasWings ? (
        <svg className="lb-shield-bg" viewBox="0 0 64 52" fill="none" aria-hidden="true">
          <defs>
            <linearGradient
              id={`${uid}-o`}
              x1="16"
              y1="3"
              x2="48"
              y2="48"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor={pal.outerTop} />
              <stop offset="100%" stopColor={pal.outerBot} />
            </linearGradient>
            <linearGradient
              id={`${uid}-i`}
              x1="20"
              y1="7"
              x2="44"
              y2="44"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor={pal.innerTop} />
              <stop offset="100%" stopColor={pal.innerBot} />
            </linearGradient>
          </defs>
          {/* Sculpted Laurel Wings */}
          <path
            d="M12 11L3 14.5L9 19.5L4.5 24.5L10.5 29L7.5 34.5L16.5 37.5"
            className="lb-shield-wing"
            stroke={pal.wing}
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M52 11L61 14.5L55 19.5L59.5 24.5L53.5 29L56.5 34.5L47.5 37.5"
            className="lb-shield-wing"
            stroke={pal.wing}
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {/* Outer Beveled Shield Crest */}
          <path
            d="M32 3L50 10V25C50 35.8 42.3 43.2 32 47.8C21.7 43.2 14 35.8 14 25V10L32 3Z"
            fill={`url(#${uid}-o)`}
            stroke={pal.stroke}
            strokeWidth="1.6"
          />
          {/* Inner Recessed Metallic Shield */}
          <path
            d="M32 6.8L46.4 12.5V24.6C46.4 33.4 40.1 39.4 32 43.2C23.9 39.4 17.6 33.4 17.6 24.6V12.5L32 6.8Z"
            fill={`url(#${uid}-i)`}
            stroke={pal.outerTop}
            strokeOpacity="0.65"
            strokeWidth="1.1"
          />
        </svg>
      ) : (
        <svg className="lb-shield-bg" viewBox="0 0 44 48" fill="none" aria-hidden="true">
          <defs>
            <linearGradient
              id={`${uid}-o`}
              x1="8"
              y1="3"
              x2="36"
              y2="45"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor={pal.outerTop} />
              <stop offset="100%" stopColor={pal.outerBot} />
            </linearGradient>
            <linearGradient
              id={`${uid}-i`}
              x1="10"
              y1="7"
              x2="34"
              y2="41"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor={pal.innerTop} />
              <stop offset="100%" stopColor={pal.innerBot} />
            </linearGradient>
          </defs>
          <path
            d="M22 3L39 10V24C39 34.2 31.8 41.2 22 45.2C12.2 41.2 5 34.2 5 24V10L22 3Z"
            fill={`url(#${uid}-o)`}
            stroke={pal.stroke}
            strokeWidth="1.6"
          />
          <path
            d="M22 6.8L35.6 12.4V23.8C35.6 31.9 29.8 37.6 22 41C14.2 37.6 8.4 31.9 8.4 23.8V12.4L22 6.8Z"
            fill={`url(#${uid}-i)`}
            stroke="#94AFCB"
            strokeOpacity="0.35"
            strokeWidth="1"
          />
        </svg>
      )}
      <span className="lb-shield-text">{label}</span>
    </span>
  );
}

const SPARKLINE_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function smoothSvgPath(pts: { x: number; y: number }[]): string {
  if (pts.length < 2) return '';
  let d = `M${pts[0].x} ${pts[0].y}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x} ${p2.y}`;
  }
  return d;
}

export function StandingSparkline({
  value,
  change,
  formattedValue,
  periodTag,
}: {
  value: number | null;
  change: number | null;
  formattedValue: string;
  periodTag: string;
}) {
  const points = React.useMemo(() => {
    const v = value ?? 0;
    const trend = v > 0 ? 1 : v < 0 ? -1 : change && change > 0 ? 0.5 : 0;
    const shape =
      trend > 0
        ? [0.14, 0.34, 0.24, 0.42, 0.72, 0.56, 0.92]
        : trend < 0
          ? [0.84, 0.66, 0.74, 0.52, 0.4, 0.34, 0.16]
          : [0.46, 0.5, 0.48, 0.52, 0.49, 0.51, 0.5];
    const width = 168;
    const height = 56;
    const padX = 10;
    const padY = 8;
    const stepX = (width - padX * 2) / (shape.length - 1);
    return shape.map((ratio, idx) => ({
      x: Math.round(padX + idx * stepX),
      y: Math.round(height - padY - ratio * (height - padY * 2)),
    }));
  }, [value, change]);

  const linePath = smoothSvgPath(points);
  const areaPath = `${linePath} L${points[points.length - 1].x} 56 L${points[0].x} 56 Z`;
  const isPositive = (value ?? 0) >= 0;

  return (
    <div className="lb-sparkline-box" aria-label="Performance Trend">
      <div className="lb-sparkline-head">
        <strong className={`lb-sparkline-delta ${isPositive ? 'positive' : 'negative'}`}>
          {formattedValue}
        </strong>
        <span className="lb-sparkline-dot-sep" aria-hidden="true">
          ·
        </span>
        <span className="lb-sparkline-period">{periodTag}</span>
      </div>
      <svg
        className="lb-sparkline-svg"
        viewBox="0 0 168 58"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="lb-spark-area" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#00E5FF" stopOpacity="0.34" />
            <stop offset="100%" stopColor="#00E5FF" stopOpacity="0.01" />
          </linearGradient>
        </defs>
        <line x1="6" y1="12" x2="162" y2="12" className="lb-spark-grid" />
        <line x1="6" y1="26" x2="162" y2="26" className="lb-spark-grid" />
        <line x1="6" y1="40" x2="162" y2="40" className="lb-spark-grid" />
        <line x1="6" y1="54" x2="162" y2="54" className="lb-spark-grid" />
        {points.map((pt, idx) => (
          <line
            key={`v-${SPARKLINE_DAYS[idx]}`}
            x1={pt.x}
            y1="8"
            x2={pt.x}
            y2="54"
            className="lb-spark-grid"
          />
        ))}
        <path d={areaPath} fill="url(#lb-spark-area)" />
        <path d={linePath} className="lb-spark-glow" />
        <path d={linePath} className="lb-spark-line" />
        {points.map((pt, idx) => (
          <circle
            key={SPARKLINE_DAYS[idx]}
            cx={pt.x}
            cy={pt.y}
            r={idx === points.length - 1 ? 3.2 : 2.3}
            className={
              idx === points.length - 1 ? 'lb-spark-dot lb-spark-dot--end' : 'lb-spark-dot'
            }
          />
        ))}
      </svg>
      <div className="lb-sparkline-days" aria-hidden="true">
        {SPARKLINE_DAYS.map((day) => (
          <span key={day}>{day}</span>
        ))}
      </div>
    </div>
  );
}
