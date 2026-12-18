/**
 * The VIP crown (Dan, 2026-12-17): "crown is fine, you just need a more dynamic
 * icon... that one is very generic", and "we don't use yellow anywhere on
 * smarter.poker". Drawn here, not taken from an icon set: banded chrome body,
 * a top-edge highlight, three blue LED jewels and a soft blue glow, on a round
 * gunmetal bevel disc. No gold or yellow. The SVG is the World Hub's
 * src/components/ui/VipChromeCrown.jsx, copied so both menus draw one crown.
 */
import { useId } from 'react';
import styles from './VipChromeCrown.module.css';

export const VIP_CROWN_PATH =
  'M5.2 22.4 L3 9.2 L9.2 14.2 L11.6 6.6 L14.2 13.2 L16 3.8 L17.8 13.2 L20.4 6.6 L22.8 14.2 L29 9.2 L26.8 22.4 Z';

const ORBS: readonly (readonly [number, number, number])[] = [
  [3, 9.2, 1.7],
  [11.6, 6.6, 1.55],
  [16, 3.8, 1.95],
  [20.4, 6.6, 1.55],
  [29, 9.2, 1.7],
];

/** `size` is the disc; the crown fills most of it. */
export function VipChromeCrown({ size = 46 }: { size?: number }) {
  const raw = useId();
  const id = `vipcrown${String(raw).replace(/[^a-zA-Z0-9]/g, '')}`;
  const u = (k: string) => `url(#${id}${k})`;
  return (
    <span className={styles.disc} style={{ width: size, height: size }} aria-hidden="true">
      <svg
        width={size * 0.78}
        height={size * 0.78}
        viewBox="0 0 32 32"
        aria-hidden="true"
        focusable="false"
      >
        <defs>
          {/* banded chrome, top to bottom */}
          <linearGradient id={`${id}c`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#ffffff" />
            <stop offset="0.3" stopColor="#d3dae2" />
            <stop offset="0.52" stopColor="#6f7a86" />
            <stop offset="0.58" stopColor="#eef2f6" />
            <stop offset="0.84" stopColor="#8d97a2" />
            <stop offset="1" stopColor="#47505a" />
          </linearGradient>
          {/* light from the upper left: lit left face, shaded right face */}
          <linearGradient id={`${id}f`} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stopColor="#ffffff" stopOpacity="0.32" />
            <stop offset="0.48" stopColor="#ffffff" stopOpacity="0" />
            <stop offset="0.52" stopColor="#000000" stopOpacity="0.08" />
            <stop offset="1" stopColor="#000000" stopOpacity="0.42" />
          </linearGradient>
          <linearGradient id={`${id}b`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#f6f9fc" />
            <stop offset="0.42" stopColor="#a3adb8" />
            <stop offset="0.55" stopColor="#58626d" />
            <stop offset="1" stopColor="#272e36" />
          </linearGradient>
          <radialGradient id={`${id}o`} cx="0.35" cy="0.3" r="0.8">
            <stop offset="0" stopColor="#ffffff" />
            <stop offset="0.5" stopColor="#b9c3ce" />
            <stop offset="1" stopColor="#4b545e" />
          </radialGradient>
          <linearGradient id={`${id}j`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#e6f4ff" />
            <stop offset="0.4" stopColor="#4fb2ff" />
            <stop offset="0.7" stopColor="#1877f2" />
            <stop offset="1" stopColor="#0a3f8c" />
          </linearGradient>
          <filter id={`${id}g`} x="-35%" y="-35%" width="170%" height="170%">
            <feGaussianBlur in="SourceAlpha" stdDeviation="1.2" result="blur" />
            <feFlood floodColor="#3aa0ff" floodOpacity="0.85" />
            <feComposite in2="blur" operator="in" result="glow" />
            <feMerge>
              <feMergeNode in="glow" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
        <g filter={u('g')}>
          <path
            d={VIP_CROWN_PATH}
            fill={u('c')}
            stroke="#0d1218"
            strokeWidth="0.85"
            strokeLinejoin="round"
          />
          <path d={VIP_CROWN_PATH} fill={u('f')} />
          {/* bright edge along the top of every point */}
          <path
            d="M4.1 10.4 L9.4 14.9 L11.7 8.2 L14.3 14 L16 5.6 L17.7 14 L20.3 8.2 L22.6 14.9 L27.9 10.4"
            fill="none"
            stroke="#ffffff"
            strokeOpacity="0.8"
            strokeWidth="0.55"
            strokeLinejoin="round"
          />
          {/* shadow where the points meet the band */}
          <path
            d="M6 20.6 Q16 18.2 26 20.6"
            fill="none"
            stroke="#1b2128"
            strokeOpacity="0.55"
            strokeWidth="0.8"
          />
          <rect
            x="4.6"
            y="21.4"
            width="22.8"
            height="5.6"
            rx="1.7"
            fill={u('b')}
            stroke="#0d1218"
            strokeWidth="0.85"
          />
          <rect x="4.6" y="21.4" width="22.8" height="5.6" rx="1.7" fill={u('f')} />
          <line
            x1="5.9"
            y1="22.3"
            x2="26.1"
            y2="22.3"
            stroke="#ffffff"
            strokeOpacity="0.75"
            strokeWidth="0.5"
          />
          {ORBS.map(([cx, cy, r]) => (
            <circle
              key={cx}
              cx={cx}
              cy={cy}
              r={r}
              fill={u('o')}
              stroke="#0d1218"
              strokeWidth="0.6"
            />
          ))}
          {/* diamond-cut centre jewel and band jewels, blue LED */}
          <path
            d="M16 12.1 L18.3 15.3 L16 18.5 L13.7 15.3 Z"
            fill={u('j')}
            stroke="#05244f"
            strokeWidth="0.5"
          />
          <path d="M16 12.1 L17.1 15.3 L16 18.5 L14.9 15.3 Z" fill="#ffffff" fillOpacity="0.28" />
          <path
            d="M16 22.6 L17.6 24.2 L16 25.8 L14.4 24.2 Z"
            fill={u('j')}
            stroke="#05244f"
            strokeWidth="0.45"
          />
          <circle cx="10.4" cy="24.2" r="1.25" fill={u('j')} stroke="#05244f" strokeWidth="0.45" />
          <circle cx="21.6" cy="24.2" r="1.25" fill={u('j')} stroke="#05244f" strokeWidth="0.45" />
          <circle cx="10" cy="23.8" r="0.4" fill="#ffffff" fillOpacity="0.9" />
          <circle cx="21.2" cy="23.8" r="0.4" fill="#ffffff" fillOpacity="0.9" />
          {/* glint on the top point */}
          <path
            d="M15.4 2.4 L15.75 3.5 L16.9 3.85 L15.75 4.2 L15.4 5.3 L15.05 4.2 L13.9 3.85 L15.05 3.5 Z"
            fill="#ffffff"
          />
        </g>
      </svg>
    </span>
  );
}
