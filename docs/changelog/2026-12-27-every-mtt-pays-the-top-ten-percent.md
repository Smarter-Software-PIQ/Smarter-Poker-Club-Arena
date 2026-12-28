# Every MTT pays the top ten percent of the field

Owner, 2026-12-27 17:34 Chicago: "ONLY 10% OF THE FIELD IN ANY MTT GET PAID", for every scheduled tournament and
any of today's that had not started. Replaces the 15% of October 29.

- The database guard writes 10 on every MTT, whatever creates it, so no engine release is needed.
- Every MTT starting at or after the order takes 10, and its shown ladder is rebuilt. Events already running keep 15.
- The field is every entry, rebuys included (owner, December 26), rounded down: 1,390 entries pay 139 places.
- `fn_create_tournament` no longer refuses an MTT from a page that still sends 15.
- Satellites, Sit & Gos and Spins are unchanged. A saved copy of an MTT made at 15% restores at 10%.

Migration `20261227233943`. Law: `tests/every-mtt-pays-the-top-ten-percent.law.test.ts`.
