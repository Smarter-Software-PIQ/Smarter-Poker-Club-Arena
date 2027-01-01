# cleanup-deadlocks-with-a-join

Row 466773. Production, read only.

- Postgres log, 2026-12-31T21:50:44.136Z: `fn_join_club` waited for the transaction of `cleanup_reserved_certification_account`, on a row of `unions`. The clean-up waited for advisory lock `[5,4078938591,2096431821,1]`, held by the join.
- That key is `hashtextextended('cashier-hierarchy:a41434bb-8d0c-400a-8f0d-e8b3d65afed4', 0)`.
- `union_clubs`: `a41434bb` and `2a1132b9` are both in union `fade0000-0000-0000-0000-000000000001`. The clean-up deletes the `2a1132b9` row in a statement of its own, before the others.
- Deadlocks in the 24 hours to 22:29Z: 13. This is the only one with this function. The other 12 are on `tables` (9) and `f06_hand_dispatch` (3) and are not addressed here.
- The live function is `0a79a763ca0587592923b37d90a55b3e`. The patched text, computed there with `replace()`, is `f44d997ddd8b9a49d6938f9b77a65759`.
