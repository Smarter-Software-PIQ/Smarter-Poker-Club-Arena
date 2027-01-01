import type { TrendPoint } from '../../utils/leaderboardTrend';
import React, { useEffect, useId, useState } from 'react';

export function TrophyCrestIcon({ className = '' }: { className?: string }) {
  const gradId = `lb-trophy-metal-${useId().replace(/:/g, '')}`;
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
        <linearGradient id={gradId} x1="5" y1="3" x2="23" y2="24" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="38%" stopColor="#C8D8E8" />
          <stop offset="100%" stopColor="#586C82" />
        </linearGradient>
      </defs>
      <path
        d="M8.5 5H19.5V10.8C19.5 13.95 17.04 16.5 14 16.5C10.96 16.5 8.5 13.95 8.5 10.8V5Z"
        fill={`url(#${gradId})`}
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
        fill={`url(#${gradId})`}
        stroke="#ECF4FC"
        strokeWidth="0.9"
      />
    </svg>
  );
}

export function PrizeTrophyIcon({ className = '' }: { className?: string }) {
  const gradId = `lb-prize-trophy-metal-${useId().replace(/:/g, '')}`;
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
        <linearGradient id={gradId} x1="3" y1="2" x2="21" y2="22" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#c8e3ff" />
          <stop offset="42%" stopColor="#4b9ef2" />
          <stop offset="100%" stopColor="#104d8a" />
        </linearGradient>
      </defs>
      <path
        d="M7 3.8H17V9.4C17 12.2 14.76 14.5 12 14.5C9.24 14.5 7 12.2 7 9.4V3.8Z"
        fill={`url(#${gradId})`}
        stroke="#b8dcff"
        strokeWidth="1.1"
      />
      <path
        d="M7 5.8H4.4C4.4 8.7 5.5 10.2 7.2 10.5M17 5.8H19.6C19.6 8.7 18.5 10.2 16.8 10.5"
        stroke="#4b9ef2"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
      <path d="M12 14.5V18" stroke="#4b9ef2" strokeWidth="2" strokeLinecap="round" />
      <path
        d="M8.4 18.4H15.6L16.6 21H7.4L8.4 18.4Z"
        fill={`url(#${gradId})`}
        stroke="#b8dcff"
        strokeWidth="0.9"
      />
    </svg>
  );
}

export function HeaderChevronWing({ side }: { side: 'left' | 'right' }) {
  return (
    <svg
      className={`lb-title-wing lb-title-wing--${side}`}
      viewBox="0 0 58 30"
      width="44"
      height="24"
      fill="none"
      aria-hidden="true"
      style={side === 'right' ? { transform: 'scaleX(-1)' } : undefined}
    >
      <path d="M0 15H34" stroke="#4CAEE0" strokeOpacity="0.48" strokeWidth="1" />
      <path d="M6 7H22L32 15L22 23H6" stroke="#5CC9F5" strokeOpacity="0.32" strokeWidth="1" />
      <path
        d="M46 3L35 15L46 27"
        stroke="#88DFFF"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M54 7L46 15L54 23"
        stroke="#C6E8FF"
        strokeOpacity="0.6"
        strokeWidth="1.15"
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

export function ShareBadgeIcon({ className = '' }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      width="13"
      height="13"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M11.5 5.2L8 1.8L4.5 5.2M8 2.2V10.4"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M3 9.5V12.5C3 13.2 3.5 13.8 4.2 13.8H11.8C12.5 13.8 13 13.2 13 12.5V9.5"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function RefreshSpinIcon({ className = '' }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      width="13"
      height="13"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M13.2 8A5.2 5.2 0 1 1 11.7 4.3M13.2 2.4V5.2H10.4"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

const SHIELD_GRADIENTS: Record<
  'hero' | 'champion' | 'silver' | 'bronze' | 'steel',
  {
    outerTop: string;
    outerBot: string;
    innerTop: string;
    innerBot: string;
    stroke: string;
    wingLight: string;
    wingDark: string;
  }
> = {
  hero: {
    outerTop: '#A8C6E4',
    outerBot: '#243C5A',
    innerTop: '#26496E',
    innerBot: '#0D1C31',
    stroke: '#E4F0FC',
    wingLight: '#D8E8F8',
    wingDark: '#557294',
  },
  champion: {
    outerTop: '#B5DCFF',
    outerBot: '#0E4885',
    innerTop: '#1D62A8',
    innerBot: '#062342',
    stroke: '#D2EAFF',
    wingLight: '#8CC8FF',
    wingDark: '#1E64AC',
  },
  silver: {
    outerTop: '#F4F9FF',
    outerBot: '#4F6277',
    innerTop: '#6A8097',
    innerBot: '#243142',
    stroke: '#FFFFFF',
    wingLight: '#E8F2FC',
    wingDark: '#6A7F96',
  },
  bronze: {
    outerTop: '#FFCEA3',
    outerBot: '#6B3412',
    innerTop: '#945024',
    innerBot: '#381B09',
    stroke: '#FFD9B4',
    wingLight: '#F4AF76',
    wingDark: '#7C3E18',
  },
  steel: {
    outerTop: '#536A84',
    outerBot: '#182436',
    innerTop: '#1D2D42',
    innerBot: '#0B1320',
    stroke: '#889FB8',
    wingLight: '#889FB8',
    wingDark: '#3A4D63',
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
        ? 'champion'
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
        <svg className="lb-shield-bg" viewBox="0 0 68 54" fill="none" aria-hidden="true">
          <defs>
            <linearGradient
              id={`${uid}-o`}
              x1="18"
              y1="3"
              x2="50"
              y2="50"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor={pal.outerTop} />
              <stop offset="100%" stopColor={pal.outerBot} />
            </linearGradient>
            <linearGradient
              id={`${uid}-i`}
              x1="22"
              y1="7"
              x2="46"
              y2="46"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor={pal.innerTop} />
              <stop offset="100%" stopColor={pal.innerBot} />
            </linearGradient>
            <linearGradient
              id={`${uid}-w`}
              x1="4"
              y1="10"
              x2="18"
              y2="40"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor={pal.wingLight} />
              <stop offset="100%" stopColor={pal.wingDark} />
            </linearGradient>
          </defs>
          {/* Filled Sculpted Metallic Laurel Wings (Left & Right) */}
          <path
            d="M16 12L4 9L8 16L2 18L8 23L3 27L10 31L7 36L17 39L14 25Z"
            className="lb-shield-wing"
            fill={`url(#${uid}-w)`}
            stroke={pal.stroke}
            strokeOpacity="0.6"
            strokeWidth="0.7"
            strokeLinejoin="round"
          />
          <path
            d="M52 12L64 9L60 16L66 18L60 23L65 27L58 31L61 36L51 39L54 25Z"
            className="lb-shield-wing"
            fill={`url(#${uid}-w)`}
            stroke={pal.stroke}
            strokeOpacity="0.6"
            strokeWidth="0.7"
            strokeLinejoin="round"
          />
          {/* Outer Beveled Heraldic Shield Crest */}
          <path
            d="M34 3L53 10.5V25.5C53 36.8 44.8 44.4 34 49.4C23.2 44.4 15 36.8 15 25.5V10.5L34 3Z"
            fill={`url(#${uid}-o)`}
            stroke={pal.stroke}
            strokeWidth="1.6"
          />
          {/* Inner Recessed Metallic Shield */}
          <path
            d="M34 7L49.2 13V25.2C49.2 34.2 42.5 40.4 34 44.4C25.5 40.4 18.8 34.2 18.8 25.2V13L34 7Z"
            fill={`url(#${uid}-i)`}
            stroke={pal.outerTop}
            strokeOpacity="0.72"
            strokeWidth="1.1"
          />
          {/* Top-Edge Specular Glint */}
          <path
            d="M20.5 13.2L34 8L47.5 13.2"
            stroke="#FFFFFF"
            strokeOpacity="0.42"
            strokeWidth="1"
            strokeLinecap="round"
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
            strokeWidth="1.5"
          />
          <path
            d="M22 6.8L35.6 12.4V23.8C35.6 31.9 29.8 37.6 22 41C14.2 37.6 8.4 31.9 8.4 23.8V12.4L22 6.8Z"
            fill={`url(#${uid}-i)`}
            stroke="#94AFCB"
            strokeOpacity="0.38"
            strokeWidth="1"
          />
          <path
            d="M9.6 12.5L22 7.5L34.4 12.5"
            stroke="#FFFFFF"
            strokeOpacity="0.28"
            strokeWidth="0.9"
            strokeLinecap="round"
          />
        </svg>
      )}
      <span className="lb-shield-text">{label}</span>
    </span>
  );
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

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

/**
 * The player's own last seven days. `points` are real running totals; without
 * them the grid stays empty and the card says so. It never draws a guess.
 * Tapping any plotted day shows that real snapshot's date and value.
 */
export function StandingSparkline({
  dates,
  points,
  formattedValue,
  note,
  formatPointValue,
}: {
  /** The seven UTC dates on the axis, oldest first. */
  dates: string[];
  points: TrendPoint[] | null;
  formattedValue: string;
  /** What stands beside the figure: the window, or why there is no line. */
  note: string;
  /** Optional formatter for tapped daily snapshot values. */
  formatPointValue?: (value: number) => string;
}) {
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const sparkGradId = `lb-spark-area-${useId().replace(/:/g, '')}`;

  // Clear any inspected snapshot when switching clubs, periods, or metrics.
  useEffect(() => {
    setSelectedDate(null);
  }, [points, dates]);

  const plotted = React.useMemo(() => {
    const width = 168;
    const padX = 10;
    const stepX = (width - padX * 2) / Math.max(1, dates.length - 1);
    const values = (points || []).map((point) => point.value);
    // Zero is always on the scale, so a small loss never looks like a collapse.
    const low = Math.min(0, ...values);
    const high = Math.max(0, ...values);
    return dates.map((date, idx) => {
      const value = points?.find((point) => point.date === date)?.value;
      const ratio = value == null ? null : high === low ? 0.5 : (value - low) / (high - low);
      return {
        date,
        value: value ?? null,
        x: Math.round(padX + idx * stepX),
        y: ratio == null ? null : Math.round(48 - ratio * 40),
      };
    });
  }, [dates, points]);

  const line = plotted.filter(
    (pt): pt is { date: string; value: number; x: number; y: number } =>
      pt.y != null && pt.value != null
  );
  const linePath = smoothSvgPath(line);
  const areaPath =
    line.length > 1 ? `${linePath} L${line[line.length - 1].x} 56 L${line[0].x} 56 Z` : '';
  const selectedPoint = selectedDate ? line.find((pt) => pt.date === selectedDate) || null : null;
  const activeValue = selectedPoint
    ? selectedPoint.value
    : (points?.[points.length - 1]?.value ?? 0);
  const displayHeadline = selectedPoint
    ? formatPointValue
      ? formatPointValue(selectedPoint.value)
      : String(selectedPoint.value)
    : formattedValue;
  const displayNote = selectedPoint ? selectedPoint.date.slice(5) : note;

  return (
    <div className="lb-sparkline-box" role="group" aria-label="Your Last Seven Days">
      <div className="lb-sparkline-head">
        <strong className={`lb-sparkline-delta ${activeValue >= 0 ? 'positive' : 'negative'}`}>
          {displayHeadline}
        </strong>
        <span className="lb-sparkline-dot-sep" aria-hidden="true">
          ·
        </span>
        <span className="lb-sparkline-period">{displayNote}</span>
      </div>
      <svg
        className="lb-sparkline-svg"
        viewBox="0 0 168 58"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={sparkGradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#00E5FF" stopOpacity="0.34" />
            <stop offset="100%" stopColor="#00E5FF" stopOpacity="0.01" />
          </linearGradient>
        </defs>
        <line x1="6" y1="12" x2="162" y2="12" className="lb-spark-grid" />
        <line x1="6" y1="26" x2="162" y2="26" className="lb-spark-grid" />
        <line x1="6" y1="40" x2="162" y2="40" className="lb-spark-grid" />
        <line x1="6" y1="54" x2="162" y2="54" className="lb-spark-grid" />
        {plotted.map((pt) => (
          <line key={`v-${pt.date}`} x1={pt.x} y1="8" x2={pt.x} y2="54" className="lb-spark-grid" />
        ))}
        {line.length > 1 && (
          <>
            <path d={areaPath} fill={`url(#${sparkGradId})`} />
            <path d={linePath} className="lb-spark-glow" />
            <path d={linePath} className="lb-spark-line" />
          </>
        )}
        {line.map((pt, idx) => {
          const isSelected = selectedPoint?.date === pt.date;
          const isEnd = idx === line.length - 1;
          return (
            <g
              key={pt.date}
              style={{ cursor: 'pointer' }}
              onClick={() => setSelectedDate((curr) => (curr === pt.date ? null : pt.date))}
            >
              <circle cx={pt.x} cy={pt.y} r={9} fill="transparent" />
              {(isEnd || isSelected) && (
                <circle cx={pt.x} cy={pt.y} r={6} className="lb-spark-halo" />
              )}
              <circle
                cx={pt.x}
                cy={pt.y}
                r={isSelected ? 3.8 : isEnd ? 3.2 : 2.3}
                className={isSelected || isEnd ? 'lb-spark-dot lb-spark-dot--end' : 'lb-spark-dot'}
              />
            </g>
          );
        })}
      </svg>
      <div className="lb-sparkline-days" aria-hidden="true">
        {dates.map((date) => {
          const hasPoint = line.some((pt) => pt.date === date);
          const isSelected = selectedPoint?.date === date;
          return (
            <span
              key={date}
              className={isSelected ? 'lb-spark-day is-active' : 'lb-spark-day'}
              style={hasPoint ? { cursor: 'pointer' } : undefined}
              onClick={
                hasPoint
                  ? () => setSelectedDate((curr) => (curr === date ? null : date))
                  : undefined
              }
            >
              {WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]}
            </span>
          );
        })}
      </div>
    </div>
  );
}
