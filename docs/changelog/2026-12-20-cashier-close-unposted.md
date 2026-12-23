# Closing an unposted Cashier send

Cashier saved the identity before submitting. A database cancellation or raised exception
left no successful receipt, so the transfer screen kept offering verification indefinitely.
The wallet view retired an aged key without excluding a concurrent send.

Single sends now ask the database to close the original key on SQLSTATE 57014 or P0001.
Interrupted requests can take the same path on review after 30 minutes. Age alone cannot
close a send. The server checks the exact held journal, takes the global operation lock,
and refuses closure if there is any registered intent, transaction or chip request.
Closure records a terminal refusal and retires the journal in one transaction. Old browser
copies cannot reserve or spend the original key again. A failed or indeterminate check
leaves the original available for review. Tickets and partial batches remain separate.

Migration 20261220202948 uses that transition for five individually identified legacy
reservations. It neither submits transfers nor changes balances. The PG17 recovery harness
exercises the real payment gate, insert guard and competing locks. Mounted Cashier tests
cover both errors, stale copies, failed confirmation and reopening.
