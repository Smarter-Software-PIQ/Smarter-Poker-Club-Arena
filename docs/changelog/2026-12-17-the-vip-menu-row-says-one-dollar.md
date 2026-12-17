# The Sign Up For VIP menu row prints the dollar price (2026-12-17)

Shown the Club Arena row ("First Month 1 USD ...") beside the World Hub row
("$1 First Month"), Dan ruled: "THEY SHOULD BOTH SAY $1".

His 2026-10-09 rule (no dollar sign anywhere in Club Arena) stands everywhere
else. The VIP membership price is a real card charge in US dollars, not a chip
amount, so this row is the one exception, and it is kept as narrow as it can be:

- `src/components/navigation/vipSignupMenuCopy.ts` holds the row's lines and is
  the second entry of `SKIP_FILES` in `scripts/ci/check-ui-dollar.mjs`.
- `src/lib/arenaDisplay/text.ts` keeps the symbol only on an element carrying
  `data-usd-price="vip-membership"`; the row's button and description carry it.
- `tests/arena-dollar-signs.law.test.tsx` pins that the marker is used by the
  menu row and nowhere else, and that any other token earns nothing.
- `tests/the-club-arena-shows-no-dollar-sign.law.test.ts` pins the two exempt
  files and that the exempt file prints the symbol only before the VIP price.

The row now reads "$1 First Month With 25 Chips And 500 Diamonds" for an
eligible account, "$20 Per Month. Cancel Anytime." for a returning subscriber,
and names no price when the answer is unknown or inside the native app.
