# Measured Horse tables: reproduce, re-read for drift, propose a refit

Read-only tools. They never change a switch, a live table or the production database. PLO lead-24 worker refit24,
2026-12-21. Root cause and guards: `docs/horse-root-causes.d/measured-tables-go-stale.md`.

## What a measured table is, and why these tools exist

A measured table (`server/src/engine/*.json`, `*.data.ts`) is what people or Horses were seen to do in a spot, over a
fit window; a Horse option prices a decision on it. Until Dec 21 every table an ON option prices on had been fitted by
hand from a lane folder (the PLO people-raise table by `l12-value/src/fitleg.py`, a lane script that no longer exists),
22 of 54 tables recorded no window, and only 4 could be re-read by a script. Nobody re-read a table after it shipped.

## The pieces

| file                                           | what it is                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `scripts/ops/horse-measured-table-fits.mjs`    | `MEASURED_TABLE_FITS`: for each of the 16 tables an ON or shadow option prices on (and every later priced table: the short-stack re-shove over-calls table since fitfix24, 2026-12-21), its repository fit script, the pull it reads, its original window (and how it is known), the unit its error is clustered by, its cells as one number each, and where a refit's per-cell error comes from |
| `scripts/ops/horse-measured-table-pull.mjs`    | the read-only pulls (one SELECT per kind, paged, resumable; a folder holds one window in one paging). No unshown card: cards only for showdown entries with `mucked = false`                                                                                                                                                                                                                     |
| `scripts/ops/horse-measured-table-drift.mjs`   | the drift read: every table, each player one unit (people tables) or each hand one unit (the Horses' own play, pooled tables)                                                                                                                                                                                                                                                                    |
| `scripts/ops/horse-measured-table-refit.mjs`   | a refit proposal on a window, written to scratch, with a diff summary; `--reproduce` refits on the original window and compares cell by cell                                                                                                                                                                                                                                                     |
| `scripts/ops/measured-table-observations.mjs`  | per-unit tallies a shown-strength fit writes with `--observations-out` (no identity), for the clustered error                                                                                                                                                                                                                                                                                    |
| `docs/horse-measured-tables.json`              | every table's record (options, whose, window, `fit`, `drift`)                                                                                                                                                                                                                                                                                                                                    |
| `docs/horse-measured-table-reproductions.json` | each fit's reproduction on its original window against the stored bytes (sha256)                                                                                                                                                                                                                                                                                                                 |

`scripts/ops/holdem-fold-price-vs-actual.mjs` (weekly, 2026-12-22) asks what the drift read cannot: what fold did the
Hold'em river and turn tables PRICE against what people did, by the bettor's position and line, each person once. The river
table's cells had not drifted beyond the drift read's limit while it priced 58% folds in one spot and got 22%.

## Commands

    # the drift read of every table (weekly; and after every engine release that changes Horse betting)
    node scripts/ops/horse-measured-table-drift.mjs --all --days 14 --end <ISO> --pulls <scratch dir> [--cells] [--json]
    # one table
    node scripts/ops/horse-measured-table-drift.mjs --table src/engine/HorseOmahaPeopleRaiseFold.data.ts --days 14
    # a refit proposal (scratch only; refuses an --out under server/)
    node scripts/ops/horse-measured-table-refit.mjs --table <table or fit id> --window <ISO>..<ISO> [--out <scratch>]
    # the reproduction of a table on its original window
    node scripts/ops/horse-measured-table-refit.mjs --table <table or fit id> --reproduce [--out <scratch>]

Pulls go through the read-only session of `horse-exploit-report.mjs` (supabase CLI, `SET TRANSACTION READ ONLY`).
Reuse a `--pulls` folder for the same window: a page already on disk is not pulled again, and a folder of another
window or paging is refused (overlapping pages would count hands twice).

Drift exit: 0 clean; 10 a cell drifted (no reading option on); 11 act (a cell drifted in a table an ON, on_shadow or
shadow option prices on); 12 incomplete (a page or a table could not be read); 14 too few to judge. Refit exit: 0 no
cell moved; 10 a cell moved beyond 2 SE (a proposal); 12 incomplete; 64 usage; 70 failed.

## Reading a drift or refit report

- DRIFTED / MOVED: `|stored - recent| > 2 SE + tolerance` (0.03 on a share). SE is clustered by player for a people
  cell, by hand for a Horse or pooled cell.
- ONE_PLAYER: one person gave over a third of the cell's answers (the one-player-share rule). That cell is his record,
  not the population's: reported, never judged. Many stored Omaha people cells are ONE_PLAYER (PLO5 cash is mostly
  one person): a refit never turns such a cell into a priced number.
- THIN: fewer than 5 players (or hands) in the window, no error, or a stored cell fitted on fewer than 10 answers.
- Count cells, not tables: at about 100 judged cells a table shows ~5 DRIFTED by chance. One drifted cell is a WATCH;
  a table with drifted cells beyond chance, or a drifted cell that sets a priced threshold, is a finding.

## How a refit becomes a change (never an in-place edit)

1. Drift read flags a table (or a Horse release changed the play it measures).
2. `horse-measured-table-refit.mjs --table X --window <newest weeks after the last change to that play>` writes the
   proposal and its diff to scratch.
3. Work out what the moved cells do to the priced decision in the option's own units (how far the threshold moves,
   how many replayed decisions change). A refit that moves no priced decision is recorded and dropped.
4. A refit that moves a priced decision ships as a NEW default-OFF option that reads the refitted table beside the old
   one (the repo's option way: generated register migration, authority doc, law, per-hand receipt; bars written and
   hashed first), graded ONCE. The live table and the live option are never edited in place.
5. If it passes, the lead switches the new option on and the old one off; the old table stays until the old option is
   retired.
6. Regenerating a table file in place (a new option's own table) means a new reproduction record
   (`--reproduce` on its window, entry in `docs/horse-measured-table-reproductions.json`): the law pins the stored
   bytes.

## Release checklist (lane)

After every engine release that changes Horse betting (any Horse option switch or Horse engine change), run the drift
read for the tables of the Horses' own play and the pooled tables (`--all` covers them; the Horse cells are the
`hero|` cells and the tables whose unit is `hand`). Their play is the Horses'; a release that changes it changes them.

## Retention: what cannot be reproduced

`hand_history` holds no hand without a person seated before 2026-12-04 (checked 2026-12-21: 0-2 such hands a day
Nov 25 - Dec 3, 61,008 on Dec 4). A table fitted on Horse-only hands before then (the Horses' own range cells, the
pooled tournament raise-defence priors) cannot be regenerated on its window; its people cells can. Pull and keep the
pages of any NEW table of the Horses' play at fit time if it must be reproducible later.
