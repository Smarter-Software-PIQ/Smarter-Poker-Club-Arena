# The tournament bar opens one ladder (2027-01-01)

Dan: "swap out the old tournament bar with this new dynamic one that pops open with rankings and prize pools". He chose Option 3, One Ladder, over three rounds, and asked for a larger bar, thinner fonts, "4th Of 18" in one size, and the level and next blinds printed under the clock and the blinds. Cash games have no such bar.

## What changed

- `TournamentHUD` keeps every feed, clock, break, hand-for-hand and snapshot it had. Its open face is new: clock over level, blinds over next blinds, then two raised keys, **Your Rank** ("4th Of 18"; Players Left for an observer) and **Prize Pool** (Seats for a satellite). A desktop bar also has Next and Avg Stack.
- Either key opens `TournamentLadderSheet` on its own tab. The player's plate is pinned on top. Ranking lists the whole field with stacks, big blinds, what each rank pays and the money line; Payouts lists each paid place, its share, its prize and who is in that spot now. The same key, the chevron or Escape shuts it.
- It shuts by itself when the decision is the player's (`heroToAct`), and when the bar is folded, closed or off screen.
- Something that cannot wait takes the line under the blinds: waiting for other tables, Syncing Clock, Hand For Hand, Add-On Period, On The Bubble. Late registration, antes, bounties, minimum cash and the next break are in the pop-up.
- Tapping the clock or the blinds folds the bar to the 44px line, as before. The close key is on that line only, so it cannot be hit beside the two new keys.

## Where the height comes from

The first build made the bar 1.23 action buttons high and took that from the table. Real browser cases refused it: nine-seat phone portraits met the plates above them and the desktop felt fell from 402 to 393 stage px, under its 400 floor. The open bar now grows into the breathing band that already sat between the action row and itself (`--sp-tdock-grow`), so the felt, the action row and every portrait stand exactly where they did. On an iPhone with a home indicator that is the approved 84px. A desktop has no such band, so the bar keeps its height and its figures are larger instead.

## Figures

- `placeLadder.ts` prices places with `prizePoolAvailableToPlaces` and `computePrizeLadder`, the same rule as the lobby and the engine, on the pool as it stands. Nothing is projected. The bar's own Min Cash and Current Payout lines read it too.
- The pool is the lobby's: places plus bounties, printed whole.
- The roster comes from `useTournamentEntries`, read only while the pop-up is open.

## Proof

`tests/the-tournament-bar-opens-one-ladder.law.test.tsx`, `tests/the-tournament-box-is-under-the-action-bar.law.test.ts`, `tests/unit/tournamentHudPolling.test.tsx`, and the Cobalt cases in `tests/e2e/table-proportions.spec.ts`, which now open, switch and shut the pop-up on every device shape. The post-deploy live proof reads the level from the bar and Places Paid from the pop-up.
