import React from 'react';

// Outlines and separate polished inlays share a 24-unit grid. No document-wide
// paint IDs: multiple tables can be mounted at the same time.
const designs = {
  'auto-tournament-rebuy': ['M4 9a9 9 0 1 1 0 7M4 3v6h6', 'M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0'],
  'auto-tournament-addon': [
    'M12 9C0 9 0 3 12 3q9 0 9 3M3 6v11q0 3 8 3M3 12q0 3 7 3',
    'M17 10v10m-5-5h10',
  ],
  'table-studio': [
    'M14 5a9 9 0 1 0-4 17c4 0 1-5 4-5h3q5 0 4-6M21 2l-4 8-4 1 1-4z',
    'M6 12h1m1-4h1m-1 8h1',
  ],
  'display-name': [
    'M4 3h16q2 0 2 2v14q0 2-2 2H4q-2 0-2-2V5q0-2 2-2zM15 9h4m-4 4h3',
    'M6 16q3-6 6 0M11 9a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  ],
  'table-alias': ['M2 7q10 4 20 0l-1 7q-3 6-9 1-6 5-9-1z', 'M6 12l2 1m8 0 2-1'],
  'river-squeeze': ['M10 4h10v17H9V4zM6 6 2 7l3 13', 'M12 14l2.5-5 2.5 5zM14.5 14v2'],
  'auto-time-bank': ['M5 3h14M5 21h14M7 3v4l4 5-4 5v4m10 0v-4l-4-5 4-5V3', 'M10 7h4m-4 11 2-2 2 2'],
  'seat-change-visibility': [
    'M6 13V6q0-3 3-3h6q3 0 3 3v7M4 10q-3 0-2 4l2 4h16l2-4q1-4-2-4M6 18v3m12-3v3',
    'M9 13h6',
  ],
  'standup-bb': ['M4 18v3h16v-3M12 15V3', 'M6 9l6-6 6 6'],
  marketplace: ['M4 12v9h16v-9M2 9l3-6h14l3 6q-2 5-7 1-3 4-6 0-5 4-7-1z', 'M10 20v-5h4v5'],
  'invite-online-friend': ['M2 20q0-7 7-7t7 7M13 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0', 'M19 8v6m-3-3h6'],
  'tournament-info': [
    'M6 3h12v5a6 6 0 0 1-12 0zM6 5H2q0 6 5 6m11-6h4q0 6-5 6M12 14v5m-4 2h8',
    'M11 8h2',
  ],
  sounds: ['M3 9h4l5-5v16l-5-5H3z', 'M16 9q3 3 0 6m3-10q6 7 0 14'],
  vibrations: [
    'M9 3h6q2 0 2 2v14q0 2-2 2H9q-2 0-2-2V5q0-2 2-2zM11 18h2',
    'M4 8v8m-3-6v4m19-6v8m3-6v4',
  ],
  'profit-tracking': ['M3 4v16h18M8 15v1m5-4v4m5-6v6', 'M6 11l5-4 3 1 6-6m-5 0h5v5'],
  'copy-display-info': ['M7 7h14v14H7zM3 17V3h14', 'M14 12v5m0-8v.1'],
  'desktop-grid-layout': ['M2 4h20v16H2zM12 5v14', 'M13 12h8'],
  'desktop-table-size': ['M3 13V4h18v16h-9', 'M4 20 16 8m-6 0h6v6M3 16v5h5'],
  'desktop-text-size': ['M3 7V4h13v3M9.5 4v16M6 20h7', 'M15 12h7m-3.5 0v8'],
  'desktop-table-size-reset': ['M4 10a8 8 0 1 1 1 7M4 4v6h6', 'M10 11h6v5h-6z'],
  'desktop-fullscreen': ['M3 9V3h6m6 0h6v6m0 6v6h-6M9 21H3v-6', 'M8 12h8m-4-4v8'],
  'desktop-fix-display': [
    'M10 17H3V4h18v4M7 21h4',
    'M21 12q-1 4-4 2l1-3q-5 0-4 6l-3 4 2 1 4-4q6 0 4-6z',
  ],
  'desktop-shortcuts': [
    'M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2z',
    'M6 9h.2m3.8 0h.2m3.8 0h.2m3.8 0h.2M6 12h.2m3.8 0h.2m3.8 0h.2m3.8 0h.2M9 15h6',
  ],
  'desktop-popout-table': ['M11 5H3v16h16v-8', 'M11 13 21 3m-7 0h7v7'],
  'desktop-reset-layout': ['M4 9a9 9 0 1 1 0 7M4 3v6h6', 'M9 12h7v4H9z'],
  'desktop-install-pwa': ['M3 14v6h18v-6', 'M12 3v12m-5-5 5 5 5-5'],
  'leave-next-hand': ['M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0', 'M12 7v5l4 2'],
} as const;

export function TableActionIcon({ name }: { name: keyof typeof designs }) {
  const [outline, detail] = designs[name];
  return (
    <svg
      width="26"
      height="26"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={outline} fill="currentColor" fillOpacity=".09" />
      <path d={detail} stroke="#e3f6ff" strokeWidth="2" />
    </svg>
  );
}
