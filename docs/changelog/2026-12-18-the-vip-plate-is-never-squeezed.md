# The Sign Up For VIP plate is never squeezed (2026-12-18)

**What broke.** Live after #13639, the Poker Arena drawer cut the Sign Up For VIP plate short: its second line ran
past the plate's bottom rim and the "Just $1" price pill was clipped away entirely.

**Why.** The drawer (`.drawer`, HamburgerMenu.module.css) is a scrolling flex column. The plate kept the default
`flex-shrink: 1`, so the column pressed it down to its 64px `min-height` instead of scrolling, and the plate's
`overflow: hidden` cut off the rest. The same mechanism had already squeezed the drawer's utility rail once; that
fix was local to the rail, so the next new row hit it again. Unit tests run in jsdom (no layout) and the plate was
rendered for review outside the drawer, so neither saw it.

**Fix.** `.drawer > * { flex-shrink: 0 }`: no row of the drawer can be squeezed, whatever is added next; the plate
also declares `flex: 0 0 auto` so it keeps its height in any flex column.

**Guard.** `tests/no-drawer-row-is-squeezed.law.test.ts` (registered in `docs/laws.d/`).
