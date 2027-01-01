# A free VIP month that ends shows the $1 card, once

Migration `a_free_month_that_ends_shows_the_one_dollar_card_once`. Built on `20261223151240`.

The members still on a free month from before the free week were told nothing when it ended:
`fn_vip_week_offer_due` answered `no_week`, because somebody who has held VIP has no free week.

`fn_vip_free_month_end` answers when a free month ended, for months ending on or after December 24, 2026,
and NULL for anybody with a paid VIP record of any kind. `fn_vip_week_offer_due` then answers `month_ended`
on the first visit, by the rules of the week's own `ended`: never over a pass, an open card, a seat or a
Lightning pool. There is no reminder. The lobby and the World Hub draw it with the card they already have.

Install after the World Hub route that knows `month_ended` is live.

Proof: `tests/unit/vipWeekOffer.pg.test.ts`.
