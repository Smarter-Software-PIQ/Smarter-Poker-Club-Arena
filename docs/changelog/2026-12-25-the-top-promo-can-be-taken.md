# The Top Promo Can Be Taken (2026-12-25)

Two gaps found auditing the Promotions page the day it was reordered.

1. The deposit bonus led the page whatever the server said about it. A player
   who cashed out unplayed, whose phone already claimed it, or whose week was
   spent would see a closed card as the top promo. `campaignLeads` now decides:
   only a bonus that can be taken, is being paid, or is the host's to switch on
   leads. The others keep their reason under More Ways To Earn. No player was in
   that state when it was found (322 Kings Club players could deposit, 1 had
   claimed).
2. The client took any offer flagged `featured` for our own survey. The World
   Hub engine flags its best paying partner tasks too (5 on 2026-12-25), and only
   the server leaving that flag out kept a partner task from being named, pinned
   and opened as "Smarter.Poker Player Survey". The client now uses the server's
   rule: who runs the offer, not the flag.

Pinned by `tests/the-promotions-page-opens-in-dans-order.law.test.tsx`.
