# A Knockout Is On The Winner's Head At The Next Decision (2026-12-22)

PLO/NLH Strategy lane, lead-24, worker evfix25. Hand-integrity audit finding 3. Default OFF: no live decision changes with this merge.

- **Wrong:** in progressive-bounty events the head that Horse decisions read for the winner of a knockout was the old one on his next hand in 380 of 460 audited cases.
- **Why:** the heads come from the bounty ledger, and the ledger is behind the table: it settles a median 9.5 s after the hand, the winner is dealt again after 7.2 s. A fresher read could not fix it.
- **Change:** the table names the knockout when it settles the hand, and the heads with it applied are carried beside the ledger's until the ledger is read again. Decisions use them only with the option `horseKnockoutHeadIsCurrentNextHand` on.
- **Size:** on the live switches it changes no decision (0 of 401 replayed); it matters once an option that counts a bounty in the all-in price is on, about one or two decisions in twelve hours.
- **Test:** `aKnockoutIsOnTheWinnersHeadAtTheNextDecision.law.test.ts`.
- **Detail:** `docs/horse-option-authority.d/horseKnockoutHeadIsCurrentNextHand.md`, `docs/horse-root-causes.d/the-head-after-a-knockout-was-one-hand-old.md`.
