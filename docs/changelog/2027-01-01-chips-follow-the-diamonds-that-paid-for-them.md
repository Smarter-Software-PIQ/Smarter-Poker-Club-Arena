# Chips follow the Diamonds that paid for them (2027-01-01)

A Diamond Spin paid with both kinds of Diamonds now pays both kinds of chips. 1,000 purchased and 500 reward Diamonds
win two thirds regular chips and one third promo chips. Until now the larger share decided the whole prize. This is
ruling 27 in `docs/DIAMOND-RULINGS.md`.

What was wrong, and is fixed by the same migration (`20270101034500`):

- A prize a club, union or platform bank paid carried no play-through, whatever paid for the spin.
- A game won on the wheel and paid by its round or bonus id, not its award id, was read as free.
- A lot write that failed was rolled back and still counted as purchased.
- Diamonds the arena held counted as purchased and lowered what a player could gift twice.
- A returned entry came back as reward Diamonds even when purchased ones had paid it.
- The Earn Diamonds conversion took purchased Diamonds and paid promo chips for them.
- After a card refund of a spent pack, or after a disputed pack was spent, the next reward Diamonds read as purchased.
- The leak check could not see a promo record that was short, or one on a purchased share.
- A club shop or merchandise refund came back as reward Diamonds even when purchased ones had paid.
- A club or union Diamond Costs refund gave purchased Diamonds back to a pack whose card refund had already been paid.
- A Plinko game paid in regular chips sent a "Promo Chips Received" notice.

The server goes live before the page, which follows in its own change. `payout_unrestricted` stays and is true only when
every chip is regular, so an open tab names less than a mixed spin pays. Its "Spin N Or Less" line names an entry that
purchased Diamonds cover: until 2027-01-15 that figure is halved for a mixed spin, and stops by itself on that date. One
fixed sentence of the old page cannot be reached from here: "Spins Funded Mostly By Purchased Diamonds Pay Regular
Unrestricted Chips" stays until the page is replaced, so the page should follow at once. No mixed spin had ever been
played when this was written.

A spin won before this, and told that its prizes are regular chips, keeps that promise in the games it still has.

`tests/chips-follow-the-diamonds-that-paid.law.test.ts` plays whole spins, games, claims, refunds and conversions
through production's own functions, before and after the migration, and then plays them in random order against an
independent model.

No past prize, chip, Diamond or purchase lot changes.
