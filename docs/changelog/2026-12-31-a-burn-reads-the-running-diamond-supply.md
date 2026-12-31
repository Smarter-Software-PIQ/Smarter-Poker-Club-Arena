# Retiring Diamonds no longer adds up every Diamond ever moved (2026-12-31)

Each burn added up the whole Mint register, 958,284 rows, to fill one informational column. Fifty-five expired
Lifetime VIP lots were enough to pass the eight second limit, and the run kept nothing. A Diamond burn now reads the
running total the register keeps, as a Diamond mint already did. It also takes a lighter lock on the player or
club, so it no longer holds up a hand save. Balances, refusals and records are unchanged.

Migration `20261231120927`. Proof: `scripts/ci/test-a-burn-reads-the-running-supply-postgres.py`.
