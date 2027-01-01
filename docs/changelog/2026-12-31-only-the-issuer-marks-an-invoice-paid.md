# 2026-12-31: only the issuer marks an invoice paid, and a badge counts only open balances

Owner: "THAT COMES FROM THE ACCOUNT WHO ISSUES IT ONLY" and "THE RED
NOTIFICATION DOESN'T GO AWAY WHEN ITS READ OR MARKED AS PAID".

## What was wrong

- The Messenger attention readers called any `generated` document open. A union
  credit note stays `generated` for ever because nobody pays one, so KINGS CLUB
  kept a red 1 with nothing owed. Zero invoices and closed bills did the same.
- The Agent Portal's Pay Now let the billed agent turn the club's bill to paid
  from their own wallet. It had never been used (`credit_payments` has no rows).

## What changed

- `20261231170531`: both readers ask for an open balance; cash-out requests are
  unchanged. `fn_process_credit_invoice_payment` refuses the billed agent with
  `only_the_issuer_marks_paid`, before any write.
- The portal shows Awaiting Your Club To Mark This Paid in place of Pay Now.
- The dock's invoice card waits for the issuer, names it, and lists every stored
  number: cash and tournament results, rake, union fee, each promo part, ECO.
- Carrying a small balance follows `can_carry` alone; it is the club's choice.

The other doors are in World Hub 20261231170133
(`fn_accounting_issuer_authority`). Pinned by
`tests/an-invoice-badge-counts-only-open-balances.law.test.ts` and
`tests/invoice-card-contract.law.test.ts`.
