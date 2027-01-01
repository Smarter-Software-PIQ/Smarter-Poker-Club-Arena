# The spin page shows what each Diamond wins (2027-01-01)

The page half of ruling 27 (`docs/DIAMOND-RULINGS.md`). Before a spin the page says what its chip prizes pay: regular
chips, promo chips, or the share of each. The result and every bonus game say how many chips of each kind were paid.

- Every figure is the server's. A mixed spin is given a share only when the server says `splits_by_share`; until it has
  answered nothing is promised, and a server from before the ruling has its own one kind named. So the page is true
  whichever half is released first.
- "Spins Funded Mostly By Purchased Diamonds" is gone from the page and from the staff's promo rules.
- On a desktop the line under a prize was set larger than the prize. It is a line again.

`tests/e2e/css/diamond-spins-split.spec.ts` plays all purchased, mixed and all reward on phone and desktop.
