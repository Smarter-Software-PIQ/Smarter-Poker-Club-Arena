# Four Waiting Database Fixes Land (2026-12-31)

Four finished database fixes sat in open pull requests (#11252, #12567, #13031) for two to six weeks. Each was checked against production today: the function it replaces is still the one it was written against, and the fault is still there.

## 1. A Free Buy cutoff holds up every cash table

**What happened.** Each night the Prime Time Free Buy closes entries, `fn_ca_fund_free_buy_at_cutoff_locked` takes the Midway union's one wallet row and then records a promo grant for every entry: 386 to 519 grants on each of the last five nights. Every raked cash hand in the union writes that same row, so cash hands wait behind the grants. On November 18 a 547-entry event held it for 45 seconds at a time and 2,676 cash postings timed out.

**Why it broke.** The debit was written first because it is the refusal. Nobody counted the work the ledger insert's trigger does after it.

**The fix.** The same statements in another order: grants first, wallet last, in short attempts that cannot be picked as a deadlock victim. Same amount, same key, same refusal. Nobody is paid more, less or at another time.

## 2. A cash session borrowed its starting stake from another game

**What happened.** `fn_cash_session_open` kept the starting stake of the last session at the same club, variant and stakes. Classic and Lightning at one stake are two games, so leaving Classic carried its stake into Lightning.

**Why it broke.** The rejoin rule became per game on November 18. This reader of the same idea was not in that change.

**The fix.** The starting stake follows the game: the cluster, or the table when it has none. `fn_cash_session_close` also takes one lock per player and game, so two cash-outs at once cannot write two rejoin rows.

## 3. The buy-in window never said when a rejoin floor ends

**What happened.** The app has drawn "Expires In N Min" since December 2 (#12556). It reads `floor_expires_at`, which `fn_cash_effective_buyin` never returned, so no player has seen it.

**Why it broke.** The client half merged and the database half stayed in an open pull request. The client treats a missing field as "no countdown", so nothing failed.

**The fix.** The function returns `floor_expires_at` and `floor_remaining_seconds`. Every existing field is unchanged.

## 4. The promo runway counted one-time returns as weekly income

**What happened.** `fn_sp_midway_free_buy_watch` treated every chip coming back to the union promo wallet as recurring income. In the last 30 days that includes one 2,500 reversal and 192 principal returns worth 3,602.38, so the wallet looked as if it would last longer than it will.

**The fix.** A reversal of a one-time payment, and a return whose original grant was one-time, are reported on their own lines and left out of the forecast. A report only: no chips move.

## What stops each one returning

`tests/waiting-database-fixes-stay-landed.law.test.ts` reads the newest definition of each function and fails if a later migration puts the wallet debit back before the grants, matches a session by stakes instead of by game, drops the fields the buy-in window reads, or folds returns back into income. The native PostgreSQL proofs (`test-promo-ticket-play-through.py`, `test-rathole-floor-per-game-postgres.py`) reproduce faults 1 to 3 first and then pass.

## A slow tool, fixed on the way

`scripts/new-migration.mjs` started one git process for each of 1,560 fetched branches and had not finished after six minutes. It now asks one process about all of them and takes under ten seconds. It also raises the output limit: listing 8,400 files was within a few percent of the 1 MB at which the read would have failed silently and reported nothing taken.

## Left out on purpose

#12567 also rewrote the promo hand locks and dropped two indexes. The indexes are already gone. The lock rewrite is not needed: none of the 602 recorded hand refusals names that lock, and its body predates the returned-chips fix of December 23.
