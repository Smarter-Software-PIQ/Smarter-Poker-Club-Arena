# Player Management phone strip, three live keys, and a ring behind the glove (2027-01-01)

Client only; no migration, no engine change. Three owner orders of January 1, 2027.

- **Needs Attention is gone from the live keys.** At Cash, In Tournaments and
  Browsing share the row, so each is wider, every label holds one line and the
  three counts sit level. The keys are one shared component, so the Agent Desk
  matches. The tags on a card (Stuck, Just Sat, At Cashier, Empty Wallet) and
  the club owner's alert setting are unchanged. `needsAttention` and
  `COUNTS_AS_ATTENTION` had no reader left and were deleted.
- **On a phone the table strip stacks.** The scene is on top with the game's
  name under it, on the left; the four figures keep the right. At 641px and up
  the strip is exactly as it was (`src/components/club/PlayerCards.css`).
- **The two boxing glove scenes have a background.** `mtt-art/library-066.webp`
  (one glove) and `library-061.webp` (two hanging gloves) were gloves on black.
  A lit boxing ring now stands behind each, composed from this library's own
  ring scenes (`library-063` and `04`); gloves, chips and dust are the same.
  The 5 Chip Bounty picks its scene by start time, so both were done. Every
  event that draws either scene gets it.

Tests: `tests/unit/playerManagementLiveKeys.test.tsx`,
`tests/unit/agentDeskLiveParity.test.ts`, `tests/unit/rosterLiveView.test.ts`,
`tests/unit/rosterAttention.test.ts`, `tests/e2e/css/club-members-containment.spec.ts`.
