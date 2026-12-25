# Statements, wallet ledger, disputes and the Agent Dashboard (2026-12-22)

Client-only. No migration, no money path on the server changed. Each fix names
what broke, why, the change, and the test that was seen failing on the old code.

## 1. "Table Funding" named horse rows again

- **Broke:** the chip statement and the club ledger printed "Table Funding" on
  treasury-funded seats and on nothing else, so the label alone named a horse.
- **Why:** migration 20261012040542 renamed the leg to `table_funding`. The
  client only mapped `horse_funding`, so the fallback title-cased the new key
  into the retired label. The law scanned source for the phrase and could not
  see that. `TransactionLedgerView` printed the phrase outright and was not in
  the law's list.
- **Change:** both print "Club Bank Send", and the club ledger prints the same
  path a person's Club Bank send prints.
- **Tests:** `tests/a-horse-is-never-named.law.test.ts` (reads the category out
  of the migration and runs it through the reader),
  `tests/components/transaction-ledger-scope-race.test.tsx` (person and horse
  rows are the same text).

## 2. A promo grant could be announced that never happened

- **Broke:** after a grant whose response was lost, editing the member and
  amount on the Credit tab and granting replayed the first grant's id. The
  server answered with the first receipt and the page said the new grant landed.
- **Why:** the id was cleared by the Promo tab's own field handlers, but two
  tabs edit those fields; and `disbursePromo` ignored the receipt's amount.
- **Change:** the id is keyed by club, member and amount, and a receipt for
  another amount is refused.
- **Tests:** `tests/components/agent-dashboard-tells-the-truth.test.tsx`,
  `tests/unit/PromoPaymentIdentity.test.ts`.

## 3. Disputes hid the server's answer

- **Broke:** "You already have an open dispute about this" was shown as "Failed
  to submit dispute. Please try again." A three-decimal amount was filed, then
  reported as failed.
- **Why:** the dialog replaced every error with one line, and checked only that
  the amount was positive while the column holds two decimals.
- **Change:** the refusal is shown; the amount is checked to the cent first.
  The one-open-dispute rule ignoring the club is a database change, not here.
- **Test:** `tests/components/DisputeSubmitModal.accessibility.test.tsx`.

## 4. Members and money rows could go missing on the Agent Dashboard

- **Broke:** (a) members were read in one request, which the API cuts at 1,000
  rows; the largest club has 998. (b) Load More could skip transactions and
  commission rows. (c) A refresh after about 1,000 loaded rows would have been
  cut the same way and read as "all loaded".
- **Why:** no paging; and paging on `created_at` alone, although one
  tournament's commission rows share a single timestamp.
- **Change:** members come through `fetchAllRows` ordered by `user_id`; every
  money list ends its order with `id`; the refresh window stays under the cap.
  The reads keyed on member ids were already sent 100 at a time (presence 500).
- **Test:** `tests/components/agent-dashboard-tells-the-truth.test.tsx`
  (1,150 members).

## 5. The wallet ledger skipped a page after a failed Load More

- **Broke:** one failed page and the next tap skipped fifty movements. Any
  balance event dropped every loaded page. A filter that failed to load left the
  old rows under the new name.
- **Why:** a page counter that moved on the tap, and a refresh that replaced.
- **Change:** the next page starts from the rows on screen; a refresh merges and
  reads from the top only when it would otherwise leave a gap.
- **Test:** `tests/components/TransactionHistory.paging.test.tsx`.

## 6. Money rows on the Agent Dashboard were raw database text

- **Broke:** kinds such as `cashout_request_escrow`, cut-off ids, no sign, and a
  cash-out approved with neither name nor amount in the question.
- **Why:** the list never adopted the shared wording and did not read `metadata`.
- **Change:** it uses `ledgerRowTitle`, `walletRoute`, `ledgerDisplaySign` and
  `chipKindWord`; the approval names the member and amount; the CSV matches.
- **Test:** `tests/components/agent-dashboard-tells-the-truth.test.tsx`.

## 7. The daily claim stayed "Claimed Today" past midnight

- **Why:** the button only ever learned `true`, and progress was read once.
- **Change:** both answers count, only the latest read may set it, and it is
  read on each opening of Earn and on return to the tab.
- **Tests:** `tests/components/rewardsAccountSwitch.test.tsx`,
  `tests/unit/theDiamondLedgerSumsItself.test.ts`.

## 8. The wallet page read an agent's promo chips as 0

- **Why:** it summed only `club_members.promo_balance`. Checked live by the
  coordinating session: no membership holds any, 25 agents hold promo chips in
  `agents.promo_wallet_balance`.
- **Change:** both columns are added. They are separate pots, so nothing is
  counted twice.
- **Test:** `tests/unit/BalancesComeFromTheLivePool.test.ts`.

## 9. "Grant Promo To Agent" named the wrong wallet

- **Broke:** a grant lands as ordinary chips in the member's Player Wallet.
- **Change:** the heading and the confirmation say so.
- **Not changed:** the tab still shows for every owner, co-owner and admin. Who
  may grant depends on who owns the union or club, which this page does not
  read, and no role alone is always refused: an admin can be the union owner.
- **Test:** `tests/components/agent-dashboard-tells-the-truth.test.tsx`.

## 10. Export did nothing on some tabs, and new members read as churned

- **Change:** Export is held where there is nothing to write, honours the player
  search and says when it fails. A member with no hands reads "No Hands Yet"
  (it was "Churned", "999d"); a failed read says it is unavailable. The tiles
  and the rows now share one set of day limits.
- **Test:** `tests/components/agent-dashboard-tells-the-truth.test.tsx`.

## 12. Explanations moved behind the "?"

- The wallet page's panel paragraphs are the page help's tour; the statement and
  the rakeback week have their own "?"; Agent Funding's line is in the page help;
  the promo terms use `PromoChipRulesHelp`. Limits, errors and money outcomes
  stay on the page.
- **Tests:** `tests/unit/explanationsSitBehindTheQuestionMark.test.ts`,
  `tests/promo-wallet-sends-follow-promo-chip-rules.law.test.ts`, and the moved
  text pins.
