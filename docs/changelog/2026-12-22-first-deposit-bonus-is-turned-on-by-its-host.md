# The first deposit bonus is off until its host turns it on, and a press texts that host

Dan, 2026-12-22: "THE 25% FIRST TIME BONUS NEEDS TO LINK TO THE CLUB OWNERS PHONE NUMBER. SO WHEN THEY
CLICK, IT AUTO CREATES THE TEXT MESSAGE. THIS SHOULD BE 'HIDDEN' UNTIL APPROVED BY THE CLUB OWNER.
AGENTS SHOULD BE ALLOWED TO 'ACTIVATE THIS AS WELL' AND ADJUST THE 'TOTAL BONUS AWARD' TO THERE
DOWNLINES AS WELL", and "WHEN YOU CLICK ANYWHERE ON ANY OF THE PROMOTIONS, IT NEEDS TO OPEN UP".

**Cause.** The offer was seeded live for every club and sent the player to the cashier, but a deposit is
a send of chips by an agent or the club bank. The player had nobody to ask and no host had agreed.

**What changed (migration `20261223045702`).**

- `smarter_private.promo_deposit_hosts`: one switch for the club (owner or co-owner) and one for each
  agent. A switch cannot be on without a mobile number.
- The one verdict hides the bonus until the club's switch is on, and from an agent's own players until
  that agent's is on too. Owners and agents always see the card, saying whether theirs is on.
- A player who has not deposited gets the host's number with the card; the card opens a text to it. A
  player with an agent texts the agent, a player without one texts the club.
- The most one player gets is the least of the offer's, the club's and the agent's figure. A host can
  lower the award, never raise it. Nothing new pays: a claim still goes through `promo_campaign_pay`.
- `public.fn_club_promo_deposit_host` is the host's door; every change is logged.
- Each owner, co-owner and agent of a club that can run the offer gets one notice.

**The page.** A press anywhere on a promo opens something: the claim, the text, the task, the host's
switch, or the card's terms. The Club Offers rows open too.

**Readings I made.** "Total bonus award" is the most bonus one player can get. An agent's players stay
hidden until the agent turns it on, even when the club's switch is on.

Proof: `tests/sql/promo-engine.sql` sections 0 and 5b (required promo job), laws
`tests/a-promo-pays-what-it-shows.law.test.ts` and `tests/a-deposit-bonus-waits-for-its-host.law.test.ts`.
