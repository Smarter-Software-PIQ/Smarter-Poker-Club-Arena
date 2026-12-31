# One open owner claim for each wallet

Rebuilt from #13275 on today's main.

## What happened

A union owner can pull chips out of a member's or club's wallet. When the wallet
holds less than asked, the rest becomes an open claim that collects itself from
later chips. Nothing stopped a second claim on the same wallet while the first was
still open, so two presses of the same pull could take the amount twice. The
scratch database run reproduces it: 140.69 leaves a wallet that owed less.

## Why it broke

The operation id only recognises a retry of the same press. A new press has a new
id, and neither the database nor the three Cashier screens asked whether that
wallet already had a claim waiting.

## What changed

- Migration 20261231092317: a partial unique index allows one open claim per club,
  holder and wallet, and `fn_owner_wallet_claim_back` checks under its lock and
  answers `open_claim_exists`. A retry of the same press still returns the first
  receipt. Production had 29 claims and no duplicate open claim when it was read,
  so no row changes.
- The union wallet, the club cashier and the wallet cashier show the open claim,
  refuse a second one, and ask once more before a pull that will keep collecting
  from future chips.
- The protected installer accepts `CREATE UNIQUE INDEX CONCURRENTLY` in the same
  place it already accepted a plain one, so the index builds without holding the
  table. Every other rule of that step is unchanged.
- The server check test no longer kills a healthy script after two seconds on a
  busy runner.

## What stops it returning

`tests/owner-wallet-claim-single-open-per-wallet.law.test.ts` and
`tests/sql/owner-wallet-claim-single-open-per-wallet/run.sh`, which shows the
double pull before the migration and eleven invariants after it.
