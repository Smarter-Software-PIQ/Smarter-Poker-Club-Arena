# Checkpoint: Kings Club Micro Tasks player surface

- Authorization: owner order to build, wire, test, merge, publish and verify Club Arena Micro Tasks items 6, 7, 9, 10, 11, 12 and 14.
- Scope: Club Arena promotions / Micro Tasks client. World Hub owns the APIs. No new networks, no SMS, no VIP purchase with Diamonds, no catalog invention.
- Component: Club Arena client, non-engine (`engineActivationRequired: false`).
- Branch: `cursor/kings-club-micro-tasks-player-4b1f`
- Live World Hub on 2026-12-27 is `4e8871c9da31b8ecae0bc4d2e3de7f8c471754d7`. Unsigned `/api/offerwall/*` extras return 401. There is no `/api/offerwall/chip-milestones/claim` route; a POST there returns the HTML app shell. Claims POST `/api/offerwall/chip-milestones` with `{ milestoneId, requestId }`.
- Chip milestone levels: none documented until the server returns them. No conversion rate is assumed.
- Entry chunk: `clearUserCaches` keeps the feed-cache prefix as a string and loads `clearMicroTasksFeedCache` with a dynamic import so sign-out does not pull the cache module into first paint.
- First paint: Help Center FAQ copy stays in `helpContent.ts`. `seo.ts` no longer imports it; `/help` and the prerender attach the FAQPage schema when that page is rendered.
