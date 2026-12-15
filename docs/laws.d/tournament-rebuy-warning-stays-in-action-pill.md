# tests/tournament-rebuy-warning-stays-in-action-pill.law.test.tsx

The final rebuy-level warning stays inside the seated player's action pill, appears only when the hero is out of the hand and entry remains open, and preserves cards, decision timers, observer silence, and the pill menu.

Dan's approved Cobalt Dashboard design of December 14, 2026 uses amber text for this notice. The existing table ink guard permits only `.table-tab-bar__rebuy-notice { color: #ffe98a; }`; its color rules remain unchanged for every other surface.
