# tests/desktop-p4a-fixes-and-perf.law.test.ts

Guards Phase 4A desktop multi-table safety, live landscape/high-contrast visual cascade precedence, reduced-motion turn-clock preservation, and multi-table performance/lifecycle hygiene:

- `ActionPanel` gates its global `Enter`, direct numeric typing, and capture-phase `Escape` listeners on `isActive` so unfocused side-by-side panes never submit mis-raises or hijack input, while retaining the two-action all-in invariant (`exactly 2` `onAction('allin'` sites).
- Widescreen Landscape Oval green felt, pot offset, and High-Contrast 2px opponent card-back rims win the production CSS cascade over `TableVisualHotfix.css` without using full-surface GPU `filter` compositing.
- Every blanket `@media (prefers-reduced-motion: reduce)` rule in `globals.css`, `club-engine.css`, and `TablePage.css` exempts `[data-motion='keep']` so turn-clock countdown rings never collapse to `0.01ms`.
- `TablePage` is memoized (`React.memo`), separates tiled side-by-side grids (`isTiledGrid`) from tabbed multi-tabling (`isMultiTable`), keeps docked widescreen Hand History non-modal for hotkeys/felt/Escape, and preserves lifecycle & performance hygiene across `CardImage`, `TablePerfMonitor`, `MultiTablePage`, and `DesktopPopoutRelay`.
