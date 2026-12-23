# The VIP card at the end of the free week, in the lobby

The World Hub shows a player the VIP card as the free week runs out. A player who only opens Club
Arena never saw it. The Arena home and a club's lobby now show the same card.

- The World Hub's `POST /api/store/vip-week-offer` decides which showing is due, at what price, and
  records it (`fn_vip_week_offer_show`, `20261223151240`). One record serves both apps.
- It opens after the lobby has been quiet for four seconds: nothing else open, nobody typing. An
  answer that arrives under another dialog waits for it to close. The database refuses while the
  player is in a seat or a Lightning pool.
- It takes a turn in the prompt lane (`src/lib/promptLane.ts`), so it never shares the screen with another
  automatic sheet.
- Not in the store app, where the store sets the price.
- Loaded by the two lobby pages when they are on screen. The first load grows by about 10 bytes.
- The words are the World Hub's, held to one fixture in both repositories.

Guard: `tests/the-vip-week-offer-waits-for-a-quiet-lobby.law.test.tsx`.
