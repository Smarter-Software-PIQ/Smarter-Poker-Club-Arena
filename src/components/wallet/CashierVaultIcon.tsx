import { useId } from 'react';

/** Small, resolution-independent metal reliefs. Each instance owns its paints,
 * including when two desks are mounted during navigation. */
export function CashierVaultIcon({ kind }: { kind: 'wallet' | 'requests' | 'tickets' }) {
  const id = useId().replace(/:/g, '');
  const steel = 'url(#' + id + 's)',
    blue = 'url(#' + id + 'b)',
    leather = 'url(#' + id + 'l)';
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width="64"
      height="54"
      viewBox="0 0 100 84"
      data-vault-icon={kind}
    >
      <defs>
        <linearGradient id={id + 's'} x2=".85" y2="1">
          <stop stopColor="#617b98" />
          <stop offset=".17" stopColor="#fbffff" />
          <stop offset=".36" stopColor="#91abc5" />
          <stop offset=".51" stopColor="#e1f4ff" />
          <stop offset=".75" stopColor="#667f9d" />
          <stop offset=".91" stopColor="#e9faff" />
          <stop offset="1" stopColor="#79879a" />
        </linearGradient>
        <linearGradient id={id + 'b'} x2=".3" y2="1">
          <stop stopColor="#62c6ff" />
          <stop offset=".24" stopColor="#187eff" />
          <stop offset=".65" stopColor="#003e99" />
          <stop offset="1" stopColor="#05193b" />
        </linearGradient>
        <linearGradient id={id + 'l'} x2=".85" y2=".4">
          <stop stopColor="#08111f" />
          <stop offset=".28" stopColor="#465975" />
          <stop offset=".67" stopColor="#17243a" />
          <stop offset="1" stopColor="#060c17" />
        </linearGradient>
      </defs>
      {kind === 'wallet' ? (
        <g transform="rotate(-9 50 42)">
          <rect
            x="9"
            y="15"
            width="76"
            height="57"
            rx="8"
            fill={leather}
            stroke={steel}
            strokeWidth="3"
          />
          <rect
            x="20"
            y="9"
            width="60"
            height="37"
            rx="4"
            fill={blue}
            stroke="#b3e6ff"
            strokeWidth="1.5"
          />
          <path d="M24 16H76" stroke="#053175" strokeWidth="5" />
          <path
            d="M11 22Q13 27 21 27H83Q89 27 89 34V68Q89 75 82 75H17Q10 75 10 68Z"
            fill={leather}
            stroke={steel}
            strokeWidth="3"
          />
          <path d="M16 31H82V69H16Z" stroke="#859db7" strokeDasharray="3 3" fill="none" />
          <rect
            x="58"
            y="40"
            width="35"
            height="20"
            rx="6"
            fill={steel}
            stroke="#0a1221"
            strokeWidth="2"
          />
          <circle cx="69" cy="50" r="5" fill={blue} stroke="white" />
        </g>
      ) : kind === 'requests' ? (
        <g strokeLinejoin="round">
          <path d="M6 51 25 22H91L96 49 80 71H6Z" fill={leather} stroke={steel} strokeWidth="3" />
          <path d="M14 53 33 8H86L70 53Z" fill={steel} stroke="#f7fcff" strokeWidth="2" />
          <path d="M35 17H77L74 24H32Z" fill={blue} />
          <path
            d="M30 30H52M56 30H71M28 36H48M52 36H69M26 42H55"
            stroke="#405571"
            strokeWidth="2"
          />
          <path
            d="M6 51H27L32 58H54L60 51H79V72H6Z"
            fill={steel}
            stroke="#b1cde1"
            strokeWidth="2"
          />
          <path d="M79 51 95 29V51L79 72Z" fill={leather} stroke={steel} strokeWidth="2" />
          <path d="M31 65H54" stroke="#15365c" strokeWidth="3" />
        </g>
      ) : (
        <g transform="rotate(-13 50 42)">
          <path
            d="M10 20H91V36Q79 43 91 50V67H10V50Q22 43 10 36Z"
            fill={blue}
            stroke="#82d8ff"
            strokeWidth="3"
          />
          <path
            d="M6 16H88V32Q75 40 88 48V63H6V48Q19 40 6 32Z"
            fill={steel}
            stroke="#f1fbff"
            strokeWidth="2"
          />
          <path
            d="M16 22H79V29Q67 40 79 51V57H16V51Q27 40 16 29Z"
            fill={blue}
            stroke="#253f5f"
            strokeWidth="2"
          />
          <path d="M60 18V61" stroke="#effaff" strokeWidth="2" strokeDasharray="4 3" />
          <path
            d="M41 26 45 35 55 36 47 43 49 53 41 48 32 53 34 43 26 36 37 35Z"
            fill={steel}
            stroke="#fff"
          />
        </g>
      )}
    </svg>
  );
}
