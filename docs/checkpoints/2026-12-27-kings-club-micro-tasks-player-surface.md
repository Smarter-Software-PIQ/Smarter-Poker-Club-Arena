# Checkpoint: Kings Club Micro Tasks player surface

- Authorization: owner order to build, wire, test, merge, publish and verify Club Arena Micro Tasks items 6, 7, 9, 10, 11, 12 and 14.
- Scope: Club Arena promotions / Micro Tasks client. World Hub owns the APIs. No new networks, no SMS, no VIP purchase with Diamonds, no catalog invention.
- Component: Club Arena client, non-engine (`engineActivationRequired: false`).
- Branch: `cursor/kings-club-micro-tasks-player-4b1f`
- Live World Hub extras on 2026-12-27: `/api/offerwall/feed` answers 401 without a token; leaderboard, spend-options, chip-milestones, comeback, offer-problem and leaderboard-privacy answer 404 `Unknown provider`. The client stays wired and shows retry until those routes ship.
- Chip milestone levels: none documented until the server returns them. No conversion rate is assumed.
