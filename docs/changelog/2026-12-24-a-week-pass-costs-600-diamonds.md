# A Week Pass Costs 600 Diamonds

Owner-approved 2026-12-22 (the VIP plan, "Diamond passes"). Migration `20261224143114`, over
`20261223063806`.

| Pass                   | Diamonds | Lasts    |
| ---------------------- | -------- | -------- |
| Daily All-Access Pass  | 150      | 24 hours |
| Weekly All-Access Pass | 600      | 7 days   |

One more row in `fn_premium_pass_catalog()`, sold by the same `fn_purchase_premium_pass`: same
receipt, same debit through `deduct_diamonds`, same refusals. There is still one place a pass
price is written.

A week pass writes the access row as `daily_unlock_all`, the key `fn_vip_entitlement` and every
World Hub gate already read, ending seven days later. So nothing that checks a pass had to
change, and a gate cannot know one pass and miss the other. The receipt, the debit's metadata
and the ledger line say `weekly_unlock_all`.

It is a pass, not membership: features only. One month's metered allowance covers the seven
days. A second all-access pass is refused while one runs, and nothing is charged.

`tests/unit/weekPass.pg.test.ts` installs the real migrations on a private PostgreSQL server,
reads the 600 debit back, retries it, refuses it four ways, asks the real entitlement function
on the last minute and at seven days, and buys from two connections at once.

World Hub has no button for it yet. Until it does, nobody is offered the week.
