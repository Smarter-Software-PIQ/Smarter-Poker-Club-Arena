# An add-on batch keeps what it bought (2026-12-24)

At 08:46 CST six batch calls in a row for one Satellite Into Nightly 35K reached the database's 8 second limit part
way through. Each limit undid every purchase in its call: 48 of the 90 seconds bought nothing and 4 Horses missed out.

- The database (`20261224145557`) starts no new purchase 4 seconds into a call and returns the ones it made.
- The engine asks at once for the Horses the answer did not name, instead of leaving them for a later pass.

The slow writes themselves come from randomly ordered ids and are fixed by `20261223153536`, queued for the 04:00
break on December 25. This change makes a slow moment cost seconds instead of whole batches.

Proof: `scripts/ci/test-an-add-on-batch-keeps-what-it-bought-postgres.py` and two cases in
`TheAddOnBreakServesTheWholeField.test.ts`.
