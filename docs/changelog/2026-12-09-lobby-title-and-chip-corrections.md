# Lobby title and chip corrections

## Requested behavior

The December 9 owner correction sets one smaller tournament title size for names on one or two lines, removes green pills inside the displays, changes the displayed event name to **Midway Free Buy**, and centers the snowflake and Spins artwork. The earlier cash change remains part of this delivery: Classic game names match the Classic label, and Madness and Lightning names use the available glass without touching its frame.

## Source corrections and causes

- `src/components/lobby/PremiumMttRows.css` gives tournament titles one responsive size and enough heading height for two title lines, a format line, and player notes. A slightly wider measured text zone preserves that size for the longest supported fixtures. Previously, the one-line fitting threshold and fixed heading height produced inconsistent sizes and crowded secondary content.
- `TournamentHeadingRow` in `src/components/lobby/LobbyTable.tsx` allows wrapping before shrinking a tournament name. Its old title-to-guarantee observer is removed, so the guarantee keeps its own established size. The cash fitter remains independent.
- `LobbyTable.tsx` removes the private player-state chip component and the green NEW branch from the display source. The remaining flag component returns no empty wrapper for NEW-only entries. Player-state calculations still drive existing row state and actions; player notes and tags retain their own row.
- `src/utils/formatGameTitle.ts` maps the exact legacy event name **Midday Free Buy** to **Midway Free Buy** after the existing title cleanup. Table suffixes survive, and longer custom event names are not renamed. Stored tournament identifiers and schedules are unchanged.
- The original Sit & Go/Spin ring was baked into a heading image that stretched vertically for longer titles. `TournamentFormatIcon` now selects the blank tournament face and renders the original square chip crop independently, with its foreground centered. Automatic foreground height preserves the rotor's native 256 by 252 proportions. Spin format flags cannot add a competing Turbo, PKO, or Mystery badge over the rotor. All artwork comes from existing approved assets.

## Regression protection and local verification

- Six focused suites passed, **160 tests**: `lobbyMttTitle`, `aFreeRollSaysItsKindUnderItsTitle`, `lobby-noted-players-filter`, `lobbyMobileCards`, `lobbyFlagsAreRead`, and `tournamentFormatIcons`.
- The four maintained compact-lobby browser cases passed in one final run. They preserve cash title parity and click behavior and exercise **56 tournament layouts**: seven event variants, regular and dense player-note states, at 320, 393, 616, and 1024px viewport widths. Assertions check common font size, painted text clearance, two-line bounds, pill absence, the renamed event, square rings, centered native-aspect foregrounds, and the guarantee plaque.
- Actual component previews load Roboto Condensed and the approved assets. The final render covered **94 cards across 14 profiles**, with no browser or asset errors. Regular and dense tournament cards and cash cards were inspected at actual 393 and 596px card widths. The ring remains square at approximately 40.344px and 61.203px respectively, independent of heading height.
- A temporary test loader substituted the two parent source files without changing the checkout: current assertions failed on unwanted player-state pills and both Midday-to-Midway cases. The same 12 selected assertions passed against the fixed source. Final font and icon behavior is covered by the browser geometry and inspected previews.
- Full client TypeScript compilation passed with `tsc --noEmit -p tsconfig.json`. Formatting, whitespace review, and policy integrity checks passed.
- The recovered sparse checkout was completed before validation: frontend imports from `server/src` and all mandatory binding inputs were restored. The source-binding verifier checked **1,856 pins in 55 sections across 54 binding files** successfully.

These checks describe the local candidate. Protected PR checks, publication, and live revision/behavior verification are recorded separately in the delivery checkpoint and PR; this document does not claim publication from a local render.
