# 2026-12-17 - CSS Beat's Lobby Title Cases Stop Timing Out, And Main Runs CSS Beat Daily

## Before

CSS Beat general shard 9 failed in WebKit on pull requests that never touched
the lobby: "tournament titles share one size and centered chips without pills
or clipping" hit the 30 second test limit on both tries (PR #13588 at 390px,
branch swarm1217/intended-wait at 616px). The compact lobby rows and game lobby
card fixtures bundled all 274 tournament pictures into the page script as
data URLs, so each test rebuilt and injected a 12.8 to 13.9 MB script, up to
four times per case. WebKit parsing that on a busy runner used up the budget.

Main never ran CSS Beat at all: the beats, the Diamond playfield and the
required gate were admitted only on pull requests and the merge queue, so the
break was invisible on main and showed up only as red shards on other people's
pull requests.

## After

- `tests/e2e/support/fixtureBundle.ts` builds each fixture once per worker and
  emits the pictures as files that a Playwright route serves from
  `https://fixture-art.invalid`. The lobby rows script is 3.2 MB and the game
  lobby card script 3.6 MB, both under a fixed 4.5 MB budget.
- The daily "is main actually green" run (35 6 \* \* \*, 12:35 AM Chicago) now
  runs CSS Beat, the Diamond playfield and the required gate against main,
  every case, so a break on main shows up on main.

## Guards

- `tests/lobby-fixtures-ship-their-art-as-files.law.test.ts`: both scripts stay
  under budget, inline no base64 picture, build once per worker, and the case
  files build through `fixtureBundle`.
- `tests/the-css-beat-runs-on-main-daily.law.test.ts`: the daily run admits all
  three jobs, the WebKit reload probe qualifies main when there is no base, and
  a run with no base and head selects every case instead of failing.
