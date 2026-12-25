# The All In Squeeze Is 10 Diamonds A Session

Owner-approved 2026-12-22 (the VIP plan). Migration `20261224143846`, over `20261223071430`.

The squeeze (2026-09-05) was included with VIP and could not be had any other way. A player
without VIP can now buy it for one session: 10 Diamonds, the eight hours every per-session
feature has always lasted.

- `feature_pricing` has the row `all_in_squeeze`: 0 for a member, 10 without VIP. `fn_feature_price`
  picks, `fn_purchase_feature_v2` charges. No other price is written.
- VIP, Lifetime, the free first week and a pass are answered "included" and never charged.
- `useSqueezeSession` reads the player's own purchase row. The table opens the squeeze while it
  runs, closes it at its end, and hears a purchase made while the table is up.
- `/vip` lists it with a Buy key, through the page's existing list. The settings switch says both
  ways to get it, with the server's price, and is a working switch while a session runs.

Who may squeeze has not changed otherwise: all in, one board, no bomb pot. It is drawn on the
buyer's own screen only and moves no card, so there is nothing for the engine to check.

Guards: `tests/unit/squeezePrice.pg.test.ts` buys it over the real migrations and the real debit
function and reads the ledger back: charge, retry, running session, short balance, every kind of
member. `tests/unit/squeezeSession.test.tsx` covers the screen.
