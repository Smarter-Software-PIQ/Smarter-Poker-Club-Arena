# 2026-12-17 - The Desktop Table Is Measured Live After Every Publish

## Before

Phones got a live table layout check after each publish. Desktop did not. Every
desktop seat count was proved only against fixtures before merge (the Cobalt
matrix in `tests/e2e/table-proportions.spec.ts`), so a desktop layout break that
only real production data, real player art or the served CSS bundle could show
reached players with nothing looking.

## After

`scoped-proofs-after-publish.yml` now sends `run-desktop-table-layout-proof` for
every published client SHA, beside the hero celebration and cashier proofs.
`post-deploy-e2e.yml`'s `desktop-table-layout-proof` job:

- confirms production still serves that SHA (a newer publish's own dispatch
  measures it otherwise, a named non-verdict);
- provisions an isolated spectator, lets it read the union boards, and always
  hard-deletes it afterwards;
- runs `tests/e2e/production-desktop-table-layout.spec.ts` in Desktop Chrome
  (`playwright.desktop-table-layout.config.ts`): for each seat count 2 to 9 it
  opens the fullest table the tables catalogue and the engine both show dealing,
  and measures it at 1280x800, 1440x900, 1536x864 and 1920x1080;
- refuses a run that measured nothing (`assert-e2e-actually-ran.mjs`).

The measurement (`tests/e2e/support/desktopLiveTableLayout.ts`) uses the Cobalt
matrix's own rules: every chair on its station, full rings on the rail, the
cap's painted crown inside the stage (six-max excepted), nothing over the board,
no wager over a plate, caption, the pot or another wager, no portrait over
another plate, no plate off screen. A live frame is sampled until one is clean,
because chips sweeping into the pot are a transient, not a layout.

A seat count production is not dealing at that moment is a named non-verdict,
proved against the catalogue and the engine; the pre-merge matrix still covers
it with fixtures. Every participation request (seat, buy-in, registration,
action, wallet write) is aborted: the spectator never takes part.

## Hardening

- `tests/desktop-live-table-layout-after-every-publish.law.test.ts` pins every
  link: the dispatch, the receiver's admission, the spectator lifecycle order,
  Desktop Chrome only, the 2 to 9 seat counts and sizes, the shared Cobalt rules
  and the spectator guard.
- `tests/e2e/production-spec-guards.json` maps the spec's contract to its
  pre-merge guards, so a push touching the desktop seat layout runs them first.
- The job joins the cleanup-safety gate test and the stood-down needs.
