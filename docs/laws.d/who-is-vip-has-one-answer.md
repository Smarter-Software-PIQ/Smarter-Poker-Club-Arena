# tests/who-is-vip-has-one-answer.law.test.ts

Owner rulings 2026-12-22: one server answer to "is this player VIP, on the free first week or on a pass", and the week starts at the first seat. `public.fn_vip_entitlement()` (20261223065216) decides; the nine functions behind the VIP table features ask it and may not test `profiles.is_vip` themselves. The law also fails when the entitlement family writes anything but `vip_trials` and `vip_trial_identities`, when the week is not 168 hours, when the recorder could raise or wait, or when anything but the listed after-the-seat readers (never a trigger) records the week.
One trigger may ask the read-only function: `fn_player_notes_enforce_allowance`, on `player_notes` and no other table (2026-12-23).
