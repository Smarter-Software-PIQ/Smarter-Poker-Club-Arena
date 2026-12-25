# tests/the-vip-week-offer-waits-for-a-quiet-lobby.law.test.tsx

The VIP card at the end of the free week opens over the two lobbies only, when nothing else is open: never at a table, in Lightning, over a tournament or over another dialog, and never in the store app. The World Hub's `/api/store/vip-week-offer` decides and records it, so the two apps share one showing and this one keeps nothing in the browser. Fails when any of that changes, when it reaches the first load, or when its words differ from the World Hub's (the shared fixture `tests/fixtures/vip-week-offer-words.json`).
