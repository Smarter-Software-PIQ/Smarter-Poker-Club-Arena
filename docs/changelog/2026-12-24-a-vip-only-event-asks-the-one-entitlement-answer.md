# A VIP-Only Event Asks The One Entitlement Answer

Owner-approved 2026-12-22 (the VIP plan, "Weekly VIP freeroll"). Migration `20261224145115`.

The VIP-only switch on a tournament existed. Its gate was three copies that read
`profiles.is_vip` themselves, let club staff in without VIP and refused a Lifetime member with an
old end date. The Horse door had no gate at all.

`fn_vip_only_event_admits(user)` is the one question now, asked by all four doors that take an
entry (self, rematch, ticket, Horse). It is `membership_value` in the entitlement: paid VIP and
Lifetime. The free first week, a pass and a club role do not open it.

## The Weekly Freeroll Is Scheduled And Switched Off

`tournament_schedules` holds "Weekly VIP Freeroll": Midway Union, Sundays 18:00 Chicago, free
entry, VIP only, no guarantee, `active = false`. The plan names no prize pool and no wallet, so
none was invented. Before it is switched on, the owner decides:

1. The prize each week, and which approved wallet pays it.
2. Whether it may be a Midway Free Buy. `fn_freerolls_are_free_buy` turns any free event in that
   union into one: a promo chip an entry, 1-chip rebuys and add-ons. A plain freeroll there needs
   that rule changed.
3. The day and time. Sunday 18:00 is a placeholder.
4. The 500 Diamond seat for a player without VIP. It is in the plan and is not built: a chip event
   has no Diamond entry.

Guard: `tests/unit/vipOnlyEvents.pg.test.ts` installs the migration over production's own doors and
knocks as seven kinds of player.
