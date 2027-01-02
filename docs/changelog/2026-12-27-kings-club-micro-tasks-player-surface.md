# 2026-12-27 - Kings Club Micro Tasks player surface

Kings Club Micro Tasks now consume the World Hub player extras. The client does not keep a second catalog or payout engine. Unsigned calls to those extras return 401. If a read fails, the page shows an empty or retry state and never fills in sample rows.

| Item                         | What the player sees                                                                                        | Source                                                                        |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Weekly top earners           | Usernames and Diamonds earned from tasks, with Hide My Name                                                 | `GET /api/offerwall/leaderboard`, `POST /api/offerwall/leaderboard-privacy`   |
| Fast open                    | Last screened feed paints at once; a live read drops any offer the server no longer returns                 | Existing `/api/offerwall/feed`, plus a per-player cache and app-shell preload |
| Spend Diamonds               | Chips, Kings Club perks and prize tournament entries at the server price. VIP is refused                    | `GET /api/offerwall/spend-options`, `POST /api/offerwall/spend`               |
| Task reminders               | World Hub sends the reminder. Stop Task Reminders is under the ? key with the survey settings. No SMS here  | `GET/POST /api/offerwall/comeback`                                            |
| Featured offer of the day    | Under the Player Survey while that survey is still open. A bonus shows only when the server sends it        | Feed `featuredDaily`                                                          |
| Diamonds to chips milestones | Whatever levels `GET /api/offerwall/chip-milestones` returns. This client does not invent a conversion rate | `POST /api/offerwall/chip-milestones` `{ milestoneId, requestId }`            |
| Problem with this offer      | A quiet line under every card and in the opened task: pick what went wrong, add words, send                 | `POST /api/offerwall/offer-problem` `{ provider, offerId, reason, note }`     |

Payment rules stay: $1 = 100 Diamonds, holds and caps stay, nothing credits before a partner confirms, and the Player Survey still pays 1,000 Diamonds.

The Help Center FAQ copy no longer rides in first paint. `seo.ts` stays on the entry chunk; `/help` and the prerender attach the FAQPage schema from `helpContent.ts` after that.

The player-surface law imports `clearUserCaches` and runs sign-out: every `sp_mt_feed_` key is removed, and the feed-cache module stays a dynamic import so it does not enter first paint. Chip milestone claims stay on POST `/api/offerwall/chip-milestones`.

Weekly top-earner rows render through `playerDisplayName`. World Hub still returns username only; the Club Arena screen shows the arena alias when the row carries one.

The featured offer and the Player Survey above it show only on the page as it opens and only on a day that has one; a pressed filter keeps the order main has.

January 1, 2027, rebuilt on today's main: a double tap on Spend or Claim sent two purchases, each with its own request id. One purchase runs at a time now (`tests/components/microTasksSpendOnce.test.tsx`). A perk or a tournament entry is bought on its own page and charges nothing here, yet the panel said "Your Diamonds Were Spent". It now shows the server's words and a link to that page.

January 1, 2027, seen on a page for the first time and redrawn in #SmarterDesign:

- The tasks come first. The three lists pushed the first task about 1,000 px down a phone; they are now under the tasks, each in its own case.
- The page read field names World Hub does not send. The board read `rows` where the route answers `entries`, so it was always empty, and a hidden name came back unhidden. Every spending row printed its id (`chips_100`) because the name is `label`. Every milestone had a Claim key, locked ones too. All three now read what the routes answer, and the tests hold those shapes.
- World Hub refuses a report with no reason (since December 31), and the form sent none, so no report could be filed. It now offers World Hub's five reasons. It no longer prints the player's account id and a raw time on the page.
- The comeback card could never appear: the route answers the player's choice and nothing else. The card is gone; the choice stays.
- Only chips are bought here, so only chips say Spend. Perks and the tournament entry say See It and link to their own page.
