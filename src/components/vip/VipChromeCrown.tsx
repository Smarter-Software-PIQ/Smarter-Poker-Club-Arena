/**
 * The VIP crown (Dan, 2026-12-17): "crown is fine, you just need a more dynamic
 * icon... that one is very generic", and "we don't use yellow anywhere on
 * smarter.poker". A chrome crown, not a line icon and never gold: chrome
 * bands in a linear gradient, a dark outline, a highlight along the top edge,
 * three blue LED jewels on the band and a soft blue glow, seated on a round
 * gunmetal bevel disc. Pure SVG and CSS, no image. The World Hub draws the
 * same crown (src/components/ui/VipChromeCrown.jsx there).
 */
import { useId } from 'react';
import styles from './VipChromeCrown.module.css';

/** The crown's body: three points on a curved base. */
export const VIP_CROWN_BODY_PATH = 'M3 9.5 L9.6 15.2 L16 3.8 L22.4 15.2 L29 9.5 L26.4 20.6 H5.6 Z';
/** The band the jewels sit on. */
export const VIP_CROWN_BAND_PATH =
  'M5.4 21.6 H26.6 V24.6 Q26.6 26.2 25 26.2 H7 Q5.4 26.2 5.4 24.6 Z';

export function VipChromeCrown({ size = 40 }: { size?: number }) {
  const id = useId().replace(/:/g, '');
  const chrome = `vip-chrome-${id}`;
  const jewel = `vip-jewel-${id}`;
  const tip = `vip-tip-${id}`;
  return (
    <span className={styles.disc} style={{ width: size, height: size }} aria-hidden="true">
      <svg className={styles.crown} viewBox="0 0 32 30" width={size * 0.7} height={size * 0.66}>
        <defs>
          <linearGradient id={chrome} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#f4f7fb" />
            <stop offset="0.34" stopColor="#9aa3ad" />
            <stop offset="0.56" stopColor="#e6eaef" />
            <stop offset="1" stopColor="#5d6670" />
          </linearGradient>
          <radialGradient id={jewel} cx="0.38" cy="0.34" r="0.7">
            <stop offset="0" stopColor="#e6f4ff" />
            <stop offset="0.45" stopColor="#3aa0ff" />
            <stop offset="1" stopColor="#0b4fa8" />
          </radialGradient>
          <radialGradient id={tip} cx="0.35" cy="0.3" r="0.75">
            <stop offset="0" stopColor="#ffffff" />
            <stop offset="0.6" stopColor="#c9d0d8" />
            <stop offset="1" stopColor="#5d6670" />
          </radialGradient>
        </defs>
        <path
          d={VIP_CROWN_BODY_PATH}
          fill={`url(#${chrome})`}
          stroke="#141a21"
          strokeWidth="1"
          strokeLinejoin="round"
        />
        <path
          d="M3.6 9.9 L9.6 15.2 L16 4.6 L22.4 15.2 L28.4 9.9"
          fill="none"
          stroke="rgba(255,255,255,0.85)"
          strokeWidth="0.7"
          strokeLinejoin="round"
        />
        <path d={VIP_CROWN_BAND_PATH} fill={`url(#${chrome})`} stroke="#141a21" strokeWidth="1" />
        <circle cx="3" cy="8.6" r="2" fill={`url(#${tip})`} stroke="#141a21" strokeWidth="0.8" />
        <circle cx="16" cy="3" r="2.2" fill={`url(#${tip})`} stroke="#141a21" strokeWidth="0.8" />
        <circle cx="29" cy="8.6" r="2" fill={`url(#${tip})`} stroke="#141a21" strokeWidth="0.8" />
        <circle cx="10.4" cy="23.9" r="1.5" fill={`url(#${jewel})`} />
        <circle cx="16" cy="23.9" r="1.75" fill={`url(#${jewel})`} />
        <circle cx="21.6" cy="23.9" r="1.5" fill={`url(#${jewel})`} />
      </svg>
    </span>
  );
}
