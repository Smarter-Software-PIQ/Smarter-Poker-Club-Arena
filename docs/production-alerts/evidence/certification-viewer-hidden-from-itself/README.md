# certification-viewer-hidden-from-itself

Row 466407 (Post-Deploy E2E run 52905285445).

- Failing step: "Verify agent bank and private-data boundaries with the isolated identity", `qualify-agent-boundary.mjs:122`, `assert.ok(roster.some(r=>r.user_id===account.id))`.
- The same step failed in runs 52821736199, 52829738967, 52850658130, 52889164144 and 52897283296. It did not fail in 52770681776 (December 30, 15:41Z).
- `20261230174418_arena_player_result_readers` is in production's migration history. The live `ca_club_roster_rows` holds `AND (v_sees_certification OR NOT ...) AND public.fn_ca_listed_player(cm.user_id)`.
- Live `smarter_private.fn_ca_listed_player(uuid)` has md5 `c4603c1e44f2de09c07bdc9430bf91e5` and no exception for a certification viewer.
- The new body's md5, `47f841baa1c89253088ff53664fa74bc`, was computed read only on production with `replace()`.

The other failing step in that run, shard 3, is a separate cause fixed by #15346.
