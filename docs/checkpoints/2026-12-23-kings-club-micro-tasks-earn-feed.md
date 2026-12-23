# Checkpoint: Kings Club Micro Tasks Earn Diamonds feed

- Authorization: owner task to wire Kings Club promotions Micro Tasks to `/api/offerwall/feed`, ship, squash-merge, verify live.
- Scope: Club Arena client promotions page and ClubPromotions Micro Tasks section.
- Acceptance: feed called with session JWT; cards show image, title, Diamonds, time, category; featured survey first; badge count real; internal start only; completed and blocked hidden; loading, empty, signed-out handled.
- Checkout: `/workspace` branch `cursor/kings-club-micro-tasks-feed-568c`
- Policy: version 2.9, manifest `dc5f397ae48569c86bcdfd7597f51705d5f42af82e903aa4c712f5371e14d038`, read 2026-12-23T07:02:11.259Z at `d7f5688f4342b78598ab89c531af8a9afe607400`
- Component: Club Arena client, non-engine.
- Next: tests, typecheck, PR, merge, live proof.
