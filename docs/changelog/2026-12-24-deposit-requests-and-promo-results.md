# Deposit requests, promo results and recent payouts on the Promotions page

- **Deposit Requests** (owner, or an agent for their own players): who pressed Text Now, when, how often, and whether they deposited or claimed. Text Now opens the player's own messages app, so a host never knew who had asked.
- **Promo Results** (owner): shown, opened, asked, paid and deposited for each promo, beside the players held out of it. The page counted taps only.
- **Promo Engine:** who sees a promo (everyone, or players quiet for 7 or 14 days), a percent held out to compare, and a notice when the week's budget is used up. Weekly Reload Bonus and We Miss You are two new templates. Nothing is launched.
- **Recently Paid:** the last payouts without names, once three players have been paid.
- Club Offers use the page's chrome icons. The trophy and star were gold.

Doors: migration `20261224201802`. Tests: `tests/components/PromoHostPanels.test.tsx`; law `tests/the-promotions-page-keeps-its-sides.law.test.ts`.
