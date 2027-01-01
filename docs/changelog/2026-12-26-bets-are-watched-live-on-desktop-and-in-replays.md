# Bets are watched live on desktop, and checked in replays

Follow-up to #14602. After each publish only a phone-sized live table was asked whose bet is whose, and nothing
looked at a replay's bets.

- `desktopLiveTableLayout.ts`: at every desktop size the live check now watches the table's bets for eight seconds
  (`watchWagers`). A bet, puck or button that reads as another player's, or covers a figure or a name, and stays so for
  1.8 seconds is red. It watches instead of waiting for one clean frame, because a frame with no bet in it is always
  clean; the log line says how many looks had a bet in them.
- `misreadWagers` also asks whether a bet is under the pot pill and whether the button covers a name, allows 2px at a
  tie, and measures a player with no picture as the table does.
- `a-click-reaches-every-chip-amount.spec.ts`: a nine-player replay, the button on five seats, every step, on a
  desktop, a large phone and a small phone. The build before #14602 fails it: bets read as the next player's on a small
  phone and the button covered the dealer's bet on desktop.

Known gap: a replay with no recorded layout is drawn at the phone's own width with a full-size pot, button and
captions, so on the smallest phone the top seats run out of room. The case names it.
