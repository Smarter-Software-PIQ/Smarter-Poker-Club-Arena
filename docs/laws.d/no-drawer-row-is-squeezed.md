# tests/no-drawer-row-is-squeezed.law.test.ts

The Poker Arena drawer is a scrolling flex column, so every direct child keeps its own height (`.drawer > * { flex-shrink: 0 }`) and the Sign Up For VIP plate declares `flex: 0 0 auto`; a squeezed row cut off the VIP plate's price pill on the live site on 2026-12-17.
