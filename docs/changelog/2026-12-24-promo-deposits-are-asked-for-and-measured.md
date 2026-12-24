# Promo deposits are asked for, reloaded, targeted and measured

Dan, 2026-12-24: finish, wire, test and harden everything on the Promotions page. Migration `20261224201802`. It launches nothing, pays nobody and notifies nobody.

What broke, and what stops it now:

- **The bonus vanished when the week's budget ran low.** The verdict answered "hidden". It now answers "gone" with the time the budget restarts. The owner is told at 80%, and again when a full bonus no longer fits, once each a week.
- **A player learned about phone verification after depositing.** The card now says it first (`needs_phone`).
- **Text Now left no trace.** The press is recorded and the host is told once a day per player. Whether the player deposited is read from the deposit, never typed in. No phone number is shown.
- **A bonus hidden by a switched-off host told nobody.** When a player who would have seen it opens the page, that host is reminded: every 7 days at most, 3 times at most, never again once they have turned it on.
- **A claim sent two notices.** The play-through notice now names the promo and is the only one.
- **The host's switch belonged to one campaign.** It now covers every deposit bonus in the club.

New:

- **Weekly reload bonus**, on the same code path as the first deposit bonus. It pays on new money: chips taken out in any club since 7 days before the deposit come off it, and an earlier deposit never makes up for them.
- **Audience**: every player, or players not dealt a hand anywhere for 7 or 14 days. A new account is not quiet. An offer already shown stays for 7 days.
- **Held-out group**: 0 to 50% of players are never shown the offer, so its results have something to be compared with.
- **Results** and **recent payouts** (no names, and nothing until 3 players have been paid).

Proof: `scripts/ci/test-promo-engine.py` acts out every rule and refusal on PostgreSQL, then races eight real sessions at a claim, a double claim, a request and a page view. Laws: `a-promo-pays-what-it-shows`, `a-deposit-bonus-waits-for-its-host`, `a-deposit-is-asked-for-and-measured`.

Not changed: other promo chip notices still say winnings unlock at 2x of the chips received. The rule since `20261224141921` is 4x of all promo chips first, then 2x of the winnings.
