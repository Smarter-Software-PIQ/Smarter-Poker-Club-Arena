# Shared styles load before the page written over them (2026-12-23)

Follow-up to `2026-12-23-the-game-lobby-shows-every-seat-again.md`, which fixed
the lobby by giving it its own sheet and left "57 further candidate pairs".

## Cause

A stylesheet two on-demand chunks import becomes a chunk that holds only CSS.
Vite 6 (`vite:css-post`, `generateBundle`) removes that empty chunk and ADDS its
sheet to the end of each importer's list, so the browser loads the shared kit
after the page's own sheet. Every rule a page wrote over the kit at equal
specificity lost, in production only.

## Measured

From the bundler's own module graph and each page's own markup, not from import
lines: of the reversed pairs, these had rules that meet on one element and gave
the wrong result, and are now right: age gate (600px wide, written 420px), staff
two-factor prompt (padding and backdrop), diamond player rows, cashier balance
figures, notifications, hand history keys, player statistics, friends and
challenges, advertise, agent invoices, shared hand replay, festival studio.
Three small ones follow the same rule: the roster Retry key, the campaign queue
intro, and hand history's drilldown (already settled by a stronger rule).

The remaining reversed pairs are a page's sheet loading after a kit it imports
later. That is the wanted result: Unions and Create Union keep the bottom
padding that clears the navigation only because of it. Strict import order was
simulated and rejected for that reason.

## Fix

- `scripts/vite-shared-css-first.mjs`: a chunk's own sheet is listed last. The
  policy is in the chunk hash, so the append-only origin never has to serve new
  bytes at an old address.
- `SessionSummaryHost.css` repeated the card and hero selectors of the approved
  session card (#10371) with the skin it replaced (#10300), and won. Removed.

Pinned by `tests/shared-styles-load-before-the-page.law.test.ts`, which runs the
bundler, and fails if a Vite upgrade makes the rule unnecessary.

## Checked in a browser

Both production builds, about fifty routes at 393 and 1280px against stub data,
every element's box and paint compared: only notifications and the empty shared
replay changed, both to the spacing their own sheets state. The age gate, the
two-factor prompt and the session card were measured with the built sheets in
the built order. Screens that need real rows (diamond players, agent invoices,
challenges) were checked by rule, not by picture.
