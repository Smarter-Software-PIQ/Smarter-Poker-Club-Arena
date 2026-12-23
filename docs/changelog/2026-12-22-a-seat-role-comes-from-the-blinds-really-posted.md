# A Seat Role Comes From The Blinds Really Posted

2026-12-22, PLO lead-24 worker seatorder24. New Horse option `horseSeatRolesComeFromThePostedBlinds`, default OFF.

When nobody posts the small blind in a tournament hand, Horses read every role one seat wrong: the big blind played as the small blind and the first seat to act as the big blind. With the option on, roles come from the blinds the engine posted, through one shared source (`server/src/engine/HorseSeatRoles.ts`). Nothing changes while it is off, or in any hand with both blinds posted. Root cause and open gaps: `docs/horse-root-causes.d/a-dead-small-blind-moved-every-seat-role-by-one.md`.
