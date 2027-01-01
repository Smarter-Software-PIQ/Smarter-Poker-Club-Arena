# The Lobby Shows A Rotating Smarter.Poker Ad

Dan, 2027-01-01: under Club Promotions in the game lobby there should be an internal rotating ad for
everything inside Smarter.Poker, with Trivia back in it, a tap going directly to that page, and the ad
changing on every reload or return.

- `SmarterPokerAd` sits directly under the Club Promotions row. Nine pictures take turns in order: Daily
  Trivia, the magazine, Poker Near Me, Training Games, Bankroll Manager, Personal Assistant, Breaking News,
  Social Media and Video Library. The place is kept on the device, so each one is seen before any repeats.
- It moves on when the lobby mounts (reload, or back from another page) and when the browser's Back button
  restores the lobby whole. It does not change while a player is looking at it.
- The lobby beside live tables opens the page in a new browser tab, so no table closes.
- The Trivia ad counts down to the next live game. It replaces the separate Trivia strip, which stood in the
  same place. A registered player's open round still reaches them on every page through `TriviaSeatReminder`.
- This is not the sold `lobby_strip` inventory removed on October 22, which stays retired: no resolver, no
  sponsor and no pop up.
- The pictures are Dan's own art (sent 2027-01-01 11:00 Chicago), replacing the first set he rejected. His
  sheet is `art-source/smarter-poker-ads/owner-sheet-2027-01-01.jpg` and `cut-ads.py` beside it lays the
  nine ads out from it at half the height, 8 to 1, as he asked when he saw the first size live. Nothing moves across them. The magazine ad shows the December cover and opens that issue; replace its
  picture and its entry in `src/lib/smarterPokerAds.ts` when the next issue is published.
