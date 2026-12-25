import { useEffect, useState } from 'react';
import { NOT_YET_MEASURED } from './format';

// ── Animated counter hook ──
function useCountUpNumber(target: number, duration: number = 400) {
  const [display, setDisplay] = useState(0);
  useEffect(() => {
    let startTime: number;
    let rafId: number;
    const animate = (now: number) => {
      if (!startTime) startTime = now;
      const progress = Math.min((now - startTime) / duration, 1);
      setDisplay(Math.floor(target * progress));
      if (progress < 1) {
        rafId = requestAnimationFrame(animate);
      } else {
        setDisplay(target);
      }
    };
    rafId = requestAnimationFrame(animate);
    // requestAnimationFrame does not fire in a hidden tab, so a page opened in
    // the background read "0%" beside a correctly drawn arc until the next
    // frame. The value is the value, whatever the frame rate: settle it on a
    // timer as well (seen live 2026-09-03).
    const settle = window.setTimeout(() => setDisplay(target), duration + 50);
    return () => {
      cancelAnimationFrame(rafId);
      window.clearTimeout(settle);
    };
  }, [target, duration]);
  return display;
}

// ── Hands-won gauge ──
// Share of hands won sits around 10-20% in real poker (you fold most hands).
// This was previously labelled "Win Rate" and banded at 35/45/55, so every
// honest player rendered red on a near-empty arc. Bands are now calibrated to
// hands-won, and the arc is scaled against a 40% ceiling so typical values
// produce a readable sweep instead of a sliver.
const HANDS_WON_ARC_CEILING = 40;

/** `null` = no hand scored in this window: not 0%, and not the losing red (2026-09-20). */
export default function HandsWonGauge({ handsWonPct }: { handsWonPct: number | null }) {
  const measured = handsWonPct !== null;
  const radius = 42;
  const circumference = 2 * Math.PI * radius;
  // Math.min(100, Math.max(0, NaN)) is NaN, and NaN reaches strokeDashoffset
  // (silently dropped by the browser, so the arc renders FULL) and the label
  // (rendered as "NaN%"). A non-finite input is a bug upstream; refuse it here
  // rather than drawing a confident 100% ring.
  const value = Number.isFinite(handsWonPct) ? Math.min(100, Math.max(0, handsWonPct ?? 0)) : 0;
  const arcPercent = Math.min(100, (value / HANDS_WON_ARC_CEILING) * 100);
  const dashOffset = circumference - (arcPercent / 100) * circumference;

  const getColor = () => {
    if (!measured) return 'rgba(138, 154, 170, 0.8)';
    if (value >= 22) return '#10b981';
    if (value >= 15) return '#00d4ff';
    if (value >= 10) return '#86c9e8';
    return '#ef4444';
  };

  const countedRate = useCountUpNumber(Math.floor(value), 800);

  return (
    <div className="hero-gauge">
      <svg width="100" height="100" viewBox="0 0 100 100">
        <circle className="gauge-bg" cx="50" cy="50" r={radius} />
        <circle
          className="gauge-fill"
          cx="50"
          cy="50"
          r={radius}
          stroke={getColor()}
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          style={{ filter: `drop-shadow(0 0 6px ${getColor()}40)` }}
        />
      </svg>
      <div className="gauge-center">
        {measured ? (
          <span className="gauge-value" style={{ color: getColor() }}>
            {countedRate}%
          </span>
        ) : (
          <span className="gauge-label">{NOT_YET_MEASURED}</span>
        )}
        <span className="gauge-label">Hands Won</span>
      </div>
    </div>
  );
}
