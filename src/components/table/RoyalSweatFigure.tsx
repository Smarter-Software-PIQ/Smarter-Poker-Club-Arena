import React from 'react';

/**
 * The royal of the river sweat: one drawing for Jack, Queen and King, seen from
 * behind, in the deck's own inks and line. It says "royal" and nothing more; the
 * standard card, with its rank, suit and face, arrives when the card opens
 * (Dan 2027-01-01). It never takes a card, so it cannot give one away, and it
 * carries no suit mark that could be read as a pip.
 */
export const RoyalSweatFigure = React.memo(function RoyalSweatFigure() {
  const clip = React.useId();
  return (
    <svg
      className="river-peel__court"
      viewBox="0 0 100 140"
      preserveAspectRatio="none"
      focusable="false"
      stroke="#0b0b0b"
      strokeLinejoin="round"
    >
      <clipPath id={clip}>
        <path d="M6.2 132.6V91C12 87 17 84.5 23 83H45C58 86 72 95 79 106Q84 114 84 132.6Z" />
      </clipPath>
      <g clipPath={`url(#${clip})`}>
        <path
          d="M6.2 132.6V91C12 87 17 84.5 23 83H45C58 86 72 95 79 106Q84 114 84 132.6Z"
          fill="#b20000"
          strokeWidth="0.85"
        />
        <path d="M35 74L22.5 163.1" fill="none" strokeWidth="0.85" />
        <path d="M35 74L33.4 164.0" fill="none" strokeWidth="0.85" />
        <path d="M35 74L44.4 163.5" fill="none" strokeWidth="0.85" />
        <path d="M35 74L55.2 161.7L65.8 158.6Z" fill="#23478a" strokeWidth="0.85" />
        <path d="M35 74L55.2 161.7" fill="none" strokeWidth="0.85" />
        <path d="M35 74L65.8 158.6L75.9 154.2Z" fill="#0b0b0b" strokeWidth="0.85" />
        <path d="M35 74L65.8 158.6" fill="none" strokeWidth="0.85" />
        <path d="M35 74L75.9 154.2" fill="none" strokeWidth="0.85" />
        <path d="M35 74L85.3 148.6" fill="none" strokeWidth="0.85" />
        <path d="M35 74L94.0 141.9" fill="none" strokeWidth="0.85" />
        <path d="M35 74L101.9 134.2L108.7 125.6Z" fill="#0b0b0b" strokeWidth="0.85" />
        <path d="M35 74L101.9 134.2" fill="none" strokeWidth="0.85" />
        <path d="M35 74L108.7 125.6L114.5 116.3Z" fill="#23478a" strokeWidth="0.85" />
        <path d="M35 74L108.7 125.6" fill="none" strokeWidth="0.85" />
        <path d="M35 74L114.5 116.3" fill="none" strokeWidth="0.85" />
        <path d="M35 74L119.0 106.3" fill="none" strokeWidth="0.85" />
        <path d="M35 74L122.3 95.8" fill="none" strokeWidth="0.85" />
        <path d="M35 74L124.3 85.0" fill="none" strokeWidth="0.85" />
        <path d="M35 74L125.0 74.0" fill="none" strokeWidth="0.85" />
        <path d="M33.6 80.4L29.6 128.4L20.4 127.6L24.4 79.6Z" fill="#fff" strokeWidth="0.85" />
        <path d="M32.4 80.3L28.4 128.3L21.6 127.7L25.6 79.7Z" fill="#e8921c" strokeWidth="0.85" />
        <path d="M29.0 80.0L25.0 128.0" fill="none" strokeWidth="0.85" />
        <path
          d="M32.4 80.3Q30.4 83.9 28.6 85.3Q27.0 83.6 25.6 79.7"
          fill="none"
          strokeWidth="0.85"
        />
        <path
          d="M31.9 85.6Q29.9 89.2 28.1 90.7Q26.6 88.9 25.2 85.1"
          fill="none"
          strokeWidth="0.85"
        />
        <path
          d="M31.5 90.9Q29.5 94.5 27.7 96.0Q26.1 94.3 24.7 90.4"
          fill="none"
          strokeWidth="0.85"
        />
        <path
          d="M31.1 96.3Q29.0 99.9 27.2 101.3Q25.7 99.6 24.3 95.7"
          fill="none"
          strokeWidth="0.85"
        />
        <path
          d="M30.6 101.6Q28.6 105.2 26.8 106.7Q25.2 104.9 23.8 101.1"
          fill="none"
          strokeWidth="0.85"
        />
        <path
          d="M30.2 106.9Q28.2 110.5 26.3 112.0Q24.8 110.3 23.4 106.4"
          fill="none"
          strokeWidth="0.85"
        />
        <path
          d="M29.7 112.3Q27.7 115.9 25.9 117.3Q24.3 115.6 22.9 111.7"
          fill="none"
          strokeWidth="0.85"
        />
        <path
          d="M29.3 117.6Q27.3 121.2 25.4 122.7Q23.9 120.9 22.5 117.1"
          fill="none"
          strokeWidth="0.85"
        />
        <path
          d="M28.8 122.9Q26.8 126.5 25.0 128.0Q23.4 126.3 22.1 122.4"
          fill="none"
          strokeWidth="0.85"
        />
        <path d="M49.9 77.6L80.9 127.6L73.1 132.4L42.1 82.4Z" fill="#fff" strokeWidth="0.85" />
        <path d="M48.9 78.2L79.9 128.2L74.1 131.8L43.1 81.8Z" fill="#e8921c" strokeWidth="0.85" />
        <path d="M46.0 80.0L77.0 130.0" fill="none" strokeWidth="0.85" />
        <path
          d="M48.9 78.2Q49.4 82.3 48.8 84.5Q46.5 84.1 43.1 81.8"
          fill="none"
          strokeWidth="0.85"
        />
        <path
          d="M51.7 82.8Q52.2 86.8 51.6 89.1Q49.3 88.6 45.9 86.3"
          fill="none"
          strokeWidth="0.85"
        />
        <path
          d="M54.5 87.3Q55.1 91.4 54.5 93.6Q52.2 93.2 48.7 90.9"
          fill="none"
          strokeWidth="0.85"
        />
        <path
          d="M57.3 91.8Q57.9 95.9 57.3 98.2Q55.0 97.7 51.6 95.4"
          fill="none"
          strokeWidth="0.85"
        />
        <path
          d="M60.2 96.4Q60.7 100.5 60.1 102.7Q57.8 102.3 54.4 100.0"
          fill="none"
          strokeWidth="0.85"
        />
        <path
          d="M63.0 100.9Q63.5 105.0 62.9 107.3Q60.6 106.8 57.2 104.5"
          fill="none"
          strokeWidth="0.85"
        />
        <path
          d="M65.8 105.5Q66.3 109.6 65.7 111.8Q63.4 111.4 60.0 109.1"
          fill="none"
          strokeWidth="0.85"
        />
        <path
          d="M68.6 110.0Q69.1 114.1 68.5 116.4Q66.3 115.9 62.8 113.6"
          fill="none"
          strokeWidth="0.85"
        />
        <path
          d="M71.4 114.6Q72.0 118.6 71.4 120.9Q69.1 120.4 65.7 118.2"
          fill="none"
          strokeWidth="0.85"
        />
        <path
          d="M74.3 119.1Q74.8 123.2 74.2 125.5Q71.9 125.0 68.5 122.7"
          fill="none"
          strokeWidth="0.85"
        />
        <path
          d="M77.1 123.7Q77.6 127.7 77.0 130.0Q74.7 129.5 71.3 127.2"
          fill="none"
          strokeWidth="0.85"
        />
        <path d="M6.2 80H16.5V133H6.2Z" fill="#23478a" strokeWidth="0.85" />
        <path d="M15 80V133" fill="none" stroke="#fff" strokeWidth="1" />
        <path d="M16.5 80V133" fill="none" strokeWidth="0.85" />
        <circle cx="10.40" cy="95.00" r="2.1" fill="#e8921c" strokeWidth="0.6" />
        <circle cx="10.40" cy="95.00" r="0.7" fill="#b20000" strokeWidth="0.4" />
        <circle cx="10.40" cy="102.00" r="2.1" fill="#e8921c" strokeWidth="0.6" />
        <circle cx="10.40" cy="102.00" r="0.7" fill="#b20000" strokeWidth="0.4" />
        <circle cx="10.40" cy="109.00" r="2.1" fill="#e8921c" strokeWidth="0.6" />
        <circle cx="10.40" cy="109.00" r="0.7" fill="#b20000" strokeWidth="0.4" />
        <circle cx="10.40" cy="116.00" r="2.1" fill="#e8921c" strokeWidth="0.6" />
        <circle cx="10.40" cy="116.00" r="0.7" fill="#b20000" strokeWidth="0.4" />
        <circle cx="10.40" cy="123.00" r="2.1" fill="#e8921c" strokeWidth="0.6" />
        <circle cx="10.40" cy="123.00" r="0.7" fill="#b20000" strokeWidth="0.4" />
        <path d="M5 124.6H90V134H5Z" fill="#e8921c" strokeWidth="0.85" />
        <path d="M5 126H90" fill="none" strokeWidth="0.5" />
        <circle cx="10.00" cy="129.60" r="1.5" fill="#23478a" strokeWidth="0.6" />
        <circle cx="16.00" cy="129.60" r="1.5" fill="#23478a" strokeWidth="0.6" />
        <circle cx="22.00" cy="129.60" r="1.5" fill="#23478a" strokeWidth="0.6" />
        <circle cx="28.00" cy="129.60" r="1.5" fill="#23478a" strokeWidth="0.6" />
        <circle cx="34.00" cy="129.60" r="1.5" fill="#23478a" strokeWidth="0.6" />
        <circle cx="40.00" cy="129.60" r="1.5" fill="#23478a" strokeWidth="0.6" />
        <circle cx="46.00" cy="129.60" r="1.5" fill="#23478a" strokeWidth="0.6" />
        <circle cx="52.00" cy="129.60" r="1.5" fill="#23478a" strokeWidth="0.6" />
        <circle cx="58.00" cy="129.60" r="1.5" fill="#23478a" strokeWidth="0.6" />
        <circle cx="64.00" cy="129.60" r="1.5" fill="#23478a" strokeWidth="0.6" />
        <circle cx="70.00" cy="129.60" r="1.5" fill="#23478a" strokeWidth="0.6" />
        <circle cx="76.00" cy="129.60" r="1.5" fill="#23478a" strokeWidth="0.6" />
        <circle cx="82.00" cy="129.60" r="1.5" fill="#23478a" strokeWidth="0.6" />
      </g>
      <path
        d="M6.2 132.6V91C12 87 17 84.5 23 83H45C58 86 72 95 79 106Q84 114 84 132.6Z"
        fill="none"
        strokeWidth="1.1"
      />
      <path
        d="M10 91C9 84 10 79 13 75H55C58 79 59 84 57 89C44 82 26 82 10 91Z"
        fill="#23478a"
        strokeWidth="1"
      />
      <path d="M11.6 86.8C25 79.5 44 79.5 57.6 85.6" fill="none" stroke="#fff" strokeWidth="1.1" />
      <path
        d="M12.5 44C10.5 54 10.5 65 12 73H54C55.5 65 55.5 54 53.5 44Z"
        fill="#e8921c"
        strokeWidth="1"
      />
      <path d="M15.9 44Q13.8 60 14.7 73" fill="none" strokeWidth="0.8" />
      <path d="M19.3 44Q17.7 60 18.3 73" fill="none" strokeWidth="0.8" />
      <path d="M22.8 44Q21.5 60 22.0 73" fill="none" strokeWidth="0.8" />
      <path d="M26.2 44Q25.3 60 25.7 73" fill="none" strokeWidth="0.8" />
      <path d="M29.6 44Q29.2 60 29.3 73" fill="none" strokeWidth="0.8" />
      <path d="M33.0 44Q33.0 60 33.0 73" fill="none" strokeWidth="0.8" />
      <path d="M36.4 44Q36.8 60 36.7 73" fill="none" strokeWidth="0.8" />
      <path d="M39.8 44Q40.7 60 40.3 73" fill="none" strokeWidth="0.8" />
      <path d="M43.2 44Q44.5 60 44.0 73" fill="none" strokeWidth="0.8" />
      <path d="M46.7 44Q48.3 60 47.7 73" fill="none" strokeWidth="0.8" />
      <path d="M50.1 44Q52.2 60 51.3 73" fill="none" strokeWidth="0.8" />
      <circle cx="14.00" cy="74.00" r="5" fill="#e8921c" strokeWidth="1" />
      <path
        d="M12.22 69.43L11.10 70.21L10.25 71.24L9.75 72.44L9.60 73.70L9.81 74.91L10.34 75.98L11.12 76.84L12.09 77.42L13.15 77.70L14.21 77.67L15.18 77.35L16.00 76.79L16.60 76.04L16.95 75.19L17.05 74.31L16.89 73.47L16.52 72.74L15.98 72.17L15.32 71.79L14.62 71.63L13.94 71.67L13.33 71.90L12.84 72.27L12.50 72.74L12.32 73.26L12.30 73.77L12.43 74.24L12.67 74.62L12.98 74.88L13.34 75.03L13.69 75.06L13.99 74.98L14.23 74.82L14.39 74.62L14.46 74.41L14.44 74.21L14.36 74.06L14.24 73.97L14.11 73.95"
        fill="none"
        strokeWidth="0.8"
      />
      <circle cx="23.00" cy="74.00" r="4.6" fill="#e8921c" strokeWidth="1" />
      <path
        d="M21.37 69.80L20.33 70.51L19.55 71.46L19.09 72.56L18.95 73.72L19.15 74.84L19.63 75.83L20.35 76.61L21.24 77.15L22.22 77.40L23.19 77.38L24.09 77.08L24.84 76.56L25.39 75.88L25.72 75.10L25.80 74.28L25.66 73.51L25.32 72.84L24.82 72.31L24.22 71.97L23.57 71.82L22.95 71.86L22.39 72.07L21.93 72.41L21.62 72.84L21.45 73.32L21.44 73.79L21.55 74.22L21.77 74.57L22.07 74.81L22.39 74.95L22.71 74.97L22.99 74.90L23.22 74.76L23.36 74.57L23.42 74.38L23.41 74.19L23.33 74.05L23.22 73.97L23.10 73.96"
        fill="none"
        strokeWidth="0.8"
      />
      <circle cx="33.00" cy="74.00" r="4.8" fill="#e8921c" strokeWidth="1" />
      <path
        d="M34.70 69.62L35.79 70.36L36.60 71.35L37.08 72.50L37.22 73.71L37.02 74.87L36.52 75.90L35.76 76.73L34.83 77.29L33.82 77.55L32.80 77.52L31.86 77.22L31.08 76.68L30.50 75.96L30.16 75.14L30.07 74.29L30.22 73.49L30.58 72.79L31.10 72.24L31.73 71.88L32.40 71.73L33.06 71.77L33.64 71.98L34.11 72.34L34.44 72.79L34.61 73.29L34.63 73.78L34.51 74.23L34.28 74.59L33.98 74.85L33.64 74.99L33.30 75.01L33.01 74.94L32.78 74.79L32.63 74.60L32.56 74.39L32.58 74.20L32.65 74.06L32.77 73.97L32.89 73.95"
        fill="none"
        strokeWidth="0.8"
      />
      <circle cx="43.00" cy="74.00" r="4.6" fill="#e8921c" strokeWidth="1" />
      <path
        d="M44.63 69.80L45.67 70.51L46.45 71.46L46.91 72.56L47.05 73.72L46.85 74.84L46.37 75.83L45.65 76.61L44.76 77.15L43.78 77.40L42.81 77.38L41.91 77.08L41.16 76.56L40.61 75.88L40.28 75.10L40.20 74.28L40.34 73.51L40.68 72.84L41.18 72.31L41.78 71.97L42.43 71.82L43.05 71.86L43.61 72.07L44.07 72.41L44.38 72.84L44.55 73.32L44.56 73.79L44.45 74.22L44.23 74.57L43.93 74.81L43.61 74.95L43.29 74.97L43.01 74.90L42.78 74.76L42.64 74.57L42.58 74.38L42.59 74.19L42.67 74.05L42.78 73.97L42.90 73.96"
        fill="none"
        strokeWidth="0.8"
      />
      <circle cx="52.00" cy="74.00" r="5" fill="#e8921c" strokeWidth="1" />
      <path
        d="M53.78 69.43L54.90 70.21L55.75 71.24L56.25 72.44L56.40 73.70L56.19 74.91L55.66 75.98L54.88 76.84L53.91 77.42L52.85 77.70L51.79 77.67L50.82 77.35L50.00 76.79L49.40 76.04L49.05 75.19L48.95 74.31L49.11 73.47L49.48 72.74L50.02 72.17L50.68 71.79L51.38 71.63L52.06 71.67L52.67 71.90L53.16 72.27L53.50 72.74L53.68 73.26L53.70 73.77L53.57 74.24L53.33 74.62L53.02 74.88L52.66 75.03L52.31 75.06L52.01 74.98L51.77 74.82L51.61 74.62L51.54 74.41L51.56 74.21L51.64 74.06L51.76 73.97L51.89 73.95"
        fill="none"
        strokeWidth="0.8"
      />
      <path
        d="M12 38C10 32 13 27 20 26.5C24 23.5 29 23 33 25.2C37 23 42 23.5 46 26.5C53 27 56 32 54 38Z"
        fill="#b20000"
        strokeWidth="1"
      />
      <path d="M20 26.5C19.4 30 20.4 34 22.5 38" fill="none" strokeWidth="0.85" />
      <path d="M33 25V38" fill="none" strokeWidth="0.85" />
      <path d="M46 26.5C46.6 30 45.6 34 43.5 38" fill="none" strokeWidth="0.85" />
      <path d="M26.5 24C25.7 29 26.2 34 27.5 38" fill="none" strokeWidth="0.85" />
      <path d="M39.5 24C40.3 29 39.8 34 38.5 38" fill="none" strokeWidth="0.85" />
      <circle cx="33.00" cy="23.00" r="2.4" fill="#e8921c" strokeWidth="0.8" />
      <path
        d="M10.6 37.5Q33 32.5 55.4 37.5L54.6 48Q33 43 11.4 48Z"
        fill="#e8921c"
        strokeWidth="1"
      />
      <path d="M10.9 40Q33 35 55.1 40M11.2 45.6Q33 40.6 54.8 45.6" fill="none" strokeWidth="0.6" />
      <circle cx="15.50" cy="41.72" r="1.75" fill="#b20000" strokeWidth="0.6" />
      <circle cx="22.50" cy="40.79" r="1.75" fill="#23478a" strokeWidth="0.6" />
      <circle cx="29.50" cy="40.27" r="1.75" fill="#b20000" strokeWidth="0.6" />
      <circle cx="36.50" cy="40.27" r="1.75" fill="#23478a" strokeWidth="0.6" />
      <circle cx="43.50" cy="40.79" r="1.75" fill="#b20000" strokeWidth="0.6" />
      <circle cx="50.50" cy="41.72" r="1.75" fill="#23478a" strokeWidth="0.6" />
    </svg>
  );
});
