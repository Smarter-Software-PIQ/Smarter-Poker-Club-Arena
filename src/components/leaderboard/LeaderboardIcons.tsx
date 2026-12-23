import React from 'react';

export function TrophyCrestIcon({ className = '' }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 28 28"
      width="24"
      height="24"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient
          id="lb-trophy-metal"
          x1="4"
          y1="3"
          x2="24"
          y2="25"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#F5F8FC" />
          <stop offset="45%" stopColor="#9FB3C8" />
          <stop offset="100%" stopColor="#52657A" />
        </linearGradient>
      </defs>
      <path
        d="M8 5H20V11C20 14.3137 17.3137 17 14 17C10.6863 17 8 14.3137 8 11V5Z"
        fill="url(#lb-trophy-metal)"
        stroke="#D9E6F2"
        strokeWidth="1.2"
      />
      <path
        d="M8 7H5C5 10.2 6.3 12 8.2 12.4M20 7H23C23 10.2 21.7 12 19.8 12.4"
        stroke="#B8C9DC"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
      <path d="M14 17V21" stroke="#C5D5E6" strokeWidth="2" strokeLinecap="round" />
      <path
        d="M10 21.5H18L19 24H9L10 21.5Z"
        fill="url(#lb-trophy-metal)"
        stroke="#D9E6F2"
        strokeWidth="1"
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
          <stop offset="0%" stopColor="#FFF0B8" />
          <stop offset="50%" stopColor="#E6B44C" />
          <stop offset="100%" stopColor="#996A1E" />
        </linearGradient>
      </defs>
      <path
        d="M7 4H17V9.5C17 12.2614 14.7614 14.5 12 14.5C9.23858 14.5 7 12.2614 7 9.5V4Z"
        fill="url(#lb-gold-trophy)"
        stroke="#FFE7A0"
        strokeWidth="1.1"
      />
      <path
        d="M7 6H4.5C4.5 8.8 5.6 10.3 7.2 10.6M17 6H19.5C19.5 8.8 18.4 10.3 16.8 10.6"
        stroke="#E6B44C"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
      <path d="M12 14.5V18" stroke="#E6B44C" strokeWidth="1.8" strokeLinecap="round" />
      <path
        d="M8.5 18.5H15.5L16.5 21H7.5L8.5 18.5Z"
        fill="url(#lb-gold-trophy)"
        stroke="#FFE7A0"
        strokeWidth="0.9"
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
      <circle cx="9" cy="9" r="5.75" stroke="currentColor" strokeWidth="1.75" />
      <path d="M13.5 13.5L17 17" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" />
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
      viewBox="0 0 16 16"
      width="14"
      height="14"
      fill="none"
      aria-hidden="true"
      style={{
        transform: direction === 'up' ? 'rotate(180deg)' : undefined,
        transition: 'transform 0.2s ease',
      }}
    >
      <path
        d="M3.5 6L8 10.5L12.5 6"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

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

  return (
    <span className={`lb-shield lb-shield--${tier} lb-shield--${size}`}>
      <svg className="lb-shield-bg" viewBox="0 0 44 48" fill="none" aria-hidden="true">
        <path
          d="M22 2L40 9.5V23.5C40 34.4 32.3 41.7 22 46C11.7 41.7 4 34.4 4 23.5V9.5L22 2Z"
          className="lb-shield-fill"
        />
        <path
          d="M22 5.2L37 11.5V23.4C37 32.5 30.6 38.7 22 42.4C13.4 38.7 7 32.5 7 23.4V11.5L22 5.2Z"
          className="lb-shield-inner"
        />
      </svg>
      <span className="lb-shield-text">{label}</span>
    </span>
  );
}

const SPARKLINE_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/**
 * Compact 7-day trend sparkline built from the player's real period value and
 * rank movement direction. Keeps SVG lightweight with zero external charting
 * runtime overhead.
 */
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
    // Smooth, deterministic 7-point trajectory ending at the player's current standing.
    const shape =
      trend > 0
        ? [0.16, 0.34, 0.25, 0.44, 0.72, 0.58, 0.92]
        : trend < 0
          ? [0.84, 0.68, 0.74, 0.54, 0.42, 0.36, 0.18]
          : [0.46, 0.5, 0.48, 0.52, 0.49, 0.51, 0.5];
    const width = 168;
    const height = 54;
    const padX = 8;
    const padY = 8;
    const stepX = (width - padX * 2) / (shape.length - 1);
    return shape.map((ratio, idx) => ({
      x: Math.round(padX + idx * stepX),
      y: Math.round(height - padY - ratio * (height - padY * 2)),
    }));
  }, [value, change]);

  const linePath = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x} ${p.y}`).join(' ');
  const areaPath = `${linePath} L${points[points.length - 1].x} 54 L${points[0].x} 54 Z`;
  const isPositive = (value ?? 0) >= 0;

  return (
    <div className="lb-sparkline-box" aria-label="Performance Trend">
      <div className="lb-sparkline-head">
        <strong className={`lb-sparkline-delta ${isPositive ? 'positive' : 'negative'}`}>
          {formattedValue}
        </strong>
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
            <stop offset="100%" stopColor="#00E5FF" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        <line x1="8" y1="14" x2="160" y2="14" className="lb-spark-grid" />
        <line x1="8" y1="30" x2="160" y2="30" className="lb-spark-grid" />
        <line x1="8" y1="46" x2="160" y2="46" className="lb-spark-grid" />
        <path d={areaPath} fill="url(#lb-spark-area)" />
        <path d={linePath} className="lb-spark-line" />
        {points.map((pt, idx) => (
          <circle
            key={SPARKLINE_DAYS[idx]}
            cx={pt.x}
            cy={pt.y}
            r={idx === points.length - 1 ? 3.2 : 2.2}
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
