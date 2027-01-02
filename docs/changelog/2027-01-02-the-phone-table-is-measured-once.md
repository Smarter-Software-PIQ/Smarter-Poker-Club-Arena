# The phone table is measured once (2027-01-02)

## What happened

"Table Display Fell Behind The Engine" grew from 31 to 61 Android players a day
between December 23 and January 1 as more players arrived. In the last 72 hours:
154 players, 113 of them on Android, 1,701 of 1,774 reports, all real people, 9
in 10 at a nine-seat table, most on phones with 8 cores and 4 GB. The browser
named the frame in 1,615 of the Android reports; in 997 the longest script was
`useProtectedCardLayout`'s pass, median 1.9 seconds.

The December 22 fix ran fewer passes and the December 25 fix did less
arithmetic in one. Neither moved the daily numbers, because neither was where a
phone's time went.

## Why

- **One CSS rule woke every `:has()` on the page.** SeatSlot.css moved the
  Sitting Out badge off an enlarged portrait with
  `.seat__avatar-wrap:has(> .seat__avatar[style*='--sp-mobile-art-scale'])`.
  Once any `:has()` looks at the `style` attribute, the browser must re-read the
  `:has()` rules above an element, up to the page root, after every inline style
  write anywhere. A pass writes hundreds and reads the table back in between.
- **A portrait's style was read once per row of its picture**: 5,800 of the
  6,900 style reads for a single bet.
- **Portraits and name plates were painted one at a time**: write one, measure
  it, write the next. Each measurement laid the table out again.
- **A table behind another tab** was still walked twice for every action on it.
  Brought back, it drew its bets beside their places for about a second: the tab
  starts the cards' entrances again, and the pass waited for them to land.

## Fix

The badge is reached as the portrait's sibling. A portrait's style and box are
read once and every row projected from them. All portraits are read, then all
written, then all measured. The table's own scale is read once a pass. A hidden
table reads nothing, and is placed in the very frame that shows it, as if its
cards had landed; their entrances still play in full. A pass over two frames long (it was 100 ms) marks a phone
as too slow for one pass per small event; otherwise phones spent the time saved
on more passes.

One hand on a nine-seat phone table, the built scene, CPU slowed six times:

| Action     | Longest pass, before | after  | All passes, before | after  |
| ---------- | -------------------- | ------ | ------------------ | ------ |
| First deal | 458 ms               | 330 ms | 1,137 ms           | 792 ms |
| Raise      | 201 ms               | 99 ms  | 506 ms             | 291 ms |
| Two folds  | 172 ms               | 72 ms  | 491 ms             | 238 ms |
| Call       | 217 ms               | 99 ms  | 492 ms             | 271 ms |
| Flop       | 142 ms               | 66 ms  | 699 ms             | 483 ms |
| All-in     | 240 ms               | 114 ms | 399 ms             | 259 ms |
| Showdown   | 296 ms               | 224 ms | 945 ms             | 580 ms |
| Next hand  | 268 ms               | 142 ms | 660 ms             | 361 ms |

Style reads per pass fell from 3,816 to 477. The bench is a slowed Mac, not a
phone; a pass is about half what it was, not free. The live reports are the
proof: `EngineStateClient.inbox_skipped_to_present` by build and player.

Nothing moved on a phone or tablet: 12 scenes (six and nine seats, two to six
cards, cash, tournament, watching) and 3 of them slowed six times, 12 moments of
a hand each, every element measured in both versions. The only difference, a bet
on the hero's call in one scene, is one the old code also has with itself from
run to run. On a 1280 by 800 desktop, six seats are identical; nine seats differ
between two runs of the old code too (an unplaced ring the live page does not
draw), and two of the new code's runs equal the old code's exactly.

## What is left

The first deal (330 ms) and the showdown (224 ms) fell least. The deal is not
mostly placement: portraits are decoded into outlines, the one size that fits
every chair is searched for once, and the page mounts in the same second. At the
showdown four tenths of a pass is finding a lane for each shown hand
(`placeRows`), which this change does not touch. Both happen once a hand or less.

## What stops it coming back

- `tests/a-style-write-never-wakes-has.law.test.ts`: no stylesheet may look at a
  `style` or `class` attribute inside `:has()`.
- `tests/e2e/support/tableLayoutWorkCases.ts`: counts the passes, forced layouts
  and style reads of a call, a raise and an all-in. It fails on the old code
  (3,816 style reads against a limit of 700). It counts work, not time. The same
  file holds that a tab brought back is right in its first painted frame, and that
  a player leaving, a player joining and shown hands each place the table again.
- `tests/unit/protectedCardLayoutRevision.test.tsx`: a hidden table reads nothing.
