# A Migration Name Is Unique In Its First 55 Characters

**What broke.** #13561 merged `20261217162721_horse_option_register_holdem_tournament_opener_facing_rerais.sql`. Its generated
name, cut to 60 characters by `scripts/new-migration.mjs`, agrees in its first 55 with
`20261214041555_horse_option_register_holdem_tournament_opener_facing_rerais.sql`, which registers a different option. The
applier answers ALREADY-APPLIED when `schema_migrations` holds a file's name or that name cut to 55 characters, so it matched
the December 14 row and sent nothing (run 50171827859, 4:22 PM CST). `holdemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer`
was never registered. The Backup release check compares by version, saw `20261217162721` missing, and refused every build
that carried it (run 50199230395, 7:23 PM CST), so the 10:00 PM CST cutover had nothing to ship.

**The fix.** The file is renamed to `20261217162721_horse_option_register_every_answer_opener_facing_reraise.sql`, with its
register call naming the new name; its SQL is otherwise unchanged. On merge the dispatcher sends it, production holds neither
its version nor its name, and the option is registered (default off; registering enables nothing).

**What stops it coming back.** `scripts/new-migration.mjs` ends a name that agrees with a taken one in its first 55 characters
in its version's time of day. `tests/a-migration-name-is-unique-in-its-first-55.law.test.ts` refuses any collision since
2026-11-10 however the file was made (one older near-duplicate pair, `madness_plo5_vpip_floor_is_forty`, is grandfathered: its
later file is the recorded one and redefines the same function).
