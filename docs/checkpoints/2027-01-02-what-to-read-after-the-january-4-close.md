# What to read after the January 4 close (written January 2, 2027)

The weekly payout of Monday, January 4, 2027, 4:00 AM Chicago is the first real run with the former agent step (`20270102111433`). It is proved on a copy, never yet on a real Monday. Everything here is read only.

## January 4, 2027, after the run is released (from 4:30 AM Chicago)

- **The run finished.** `weekly_accounting_payout_pauses`, period_end `2027-01-04 08:00+00`: `phase = 'released'`.
- **Nobody's pay is in a wallet they cannot open.** This returns no row:

  ```sql
  SELECT a.club_id, a.user_id, a.agent_wallet_balance
    FROM public.agents a JOIN public.club_members m USING (club_id, user_id)
   WHERE m.role = 'player' AND a.agent_wallet_balance > 0;
  ```

- **What moved.** `chip_ledger` rows with `idempotency_key LIKE 'former-agent-wallet:week:%'`. None is right when no former agent was paid that week.
- **None was held.** No open `ca_drift_incidents` row with source `weekly-close:former_agent_wallet`. One names the person, the chips and the reason.
- **Still as it was.** `md5(pg_get_functiondef('smarter_private.weekly_payout_finalize(uuid)'::regprocedure))` was `033f6b704854dd09f2670051cd3137f9` on January 2. If it differs, a later migration changed it: `tests/a-former-agents-pay-reaches-a-wallet-they-can-open.law.test.ts` says whether the step is still there.

## Read on January 2, for that close

Week so far, 9:00 AM Chicago: 0 cash hands without an accepted proof, 0 outcomes or money flows without a game scope, 110 of 110 club statements ready, no blocked cash source of this week, the rakeback settler current, no freeze. Nothing blocked it. The full rehearsal is the watch's own, Sunday 10 PM.

## Recorded, and left alone

- **The Felt Society, 12,459.07** in `clubs.chip_pool`. A retired club bank column from when the club was Club JAQK. The notes of August 28, 2026 already have this figure, `chip_ledger` has no movement in or out of it, no player or agent is named on it, and the functions that used it are retired. Nobody's as far as the records go; if anybody's, the club's own bank.
- **1,767 rakeback rows, 280,142.41**, August 10 to September 6, 2026, still `pending`. Dan ruled on September 2, 2026 to start with the first full week (`20260902172302`).
- **The January 1 Mystery Bounty seat** was not owed: the draw was installed at 9:04 PM, after both daytime Free Buys, and nobody had been told of it.

## Why a money check can pass while people cannot reach their chips

The conservation checks ask whether every balance equals its ledger. The 65 former agents' 46,179.32 did. They do not ask whether the owner of a balance can open the wallet it is in. Ask that by role and status, over every wallet table, as the query above does for one.
