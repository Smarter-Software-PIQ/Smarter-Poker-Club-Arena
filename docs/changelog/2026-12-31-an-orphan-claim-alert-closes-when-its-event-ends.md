# An Orphan Claim Alert Closes When Its Event Ends

## What Was Wrong

When a running tournament has no engine holding it and the engine fails five times in a row to claim it, the engine raises a critical alert (`GameServer.tournament_orphan_claim_exhausted`). Nothing ever closed that alert. The automatic alert closer (`fn_resolve_settled_financial_alerts`) closes other tournament alarms once the tournament is finished or dealing again, but this alert was not on its list.

On December 31, 2026 at 2:07 AM Chicago, one of these alerts was still open and critical for the Nightly 35K (NLH). It had been raised on December 30 at 9:25 PM Chicago. The tournament had already completed at 1:55 AM Chicago.

## What Changed

Migration `20261231082549` adds the alert to the closer's tournament class (CLASS 5), in both the preview and the update. The alert now closes when:

- its tournament is COMPLETED or CANCELLED, or
- its tournament is held by a live engine lease (a heartbeat inside the standard stale window) and one of its tables has committed a hand after the alert was raised.

A lease alone does not close it, and hands alone do not close it. The matching incident row closes with the alert, as it does for every other alert.

No chips, seats, rosters, leases or tournament rows are written.

## How It Is Kept

`tests/an-orphan-claim-alert-closes-when-its-event-ends.law.test.ts` pins the migration and refuses any later full rewrite of the closer that drops this alert. The migration proves each case inside its own transaction before it commits, then undoes the proof rows.
