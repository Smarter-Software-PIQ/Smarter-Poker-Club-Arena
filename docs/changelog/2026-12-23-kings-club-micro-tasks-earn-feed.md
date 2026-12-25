# Kings Club Micro Tasks read the Earn Diamonds feed

The Kings Club promotions page showed **0 Micro Tasks** because that section
only counted club promo-engine `micro_task` campaigns. The unified Earn
Diamonds offers live on the World Hub at `GET /api/offerwall/feed`, which
authenticates the signed-in player from the Supabase JWT.

The page now calls that feed with the same Bearer token Club Arena already
uses for World Hub API routes, lists each offer as a full-width tournament-
style card (image, title, Diamonds, estimated time, category), pins the
featured Smarter.Poker Player Survey first, and puts the real offer count on
the Micro Tasks badge. Completed and feed-blocked rows stay hidden. Starting
an offer stays on smarter.poker: an internal path such as `/hub/player-survey`,
`/api/offerwall/out` for an app-store install, or `/hub/smarter-rewards` so
Earn Diamonds can run a partner offer without leaving Smarter.Poker.
