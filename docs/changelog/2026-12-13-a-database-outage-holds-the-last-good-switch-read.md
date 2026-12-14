# A database outage holds the last good switch read (2026-12-13)

PLO-OWNER lead-20, worker cfgfail20.

**What happened.** On 2026-12-13 about 4:31 to 4:33:33 AM Chicago the engine could not reach the database for about
2.5 minutes. After two failed 30 second reads of the switch table every decision worker was told "unreadable" and
dropped every Horse option to its release default: 105 options on all 8 workers (49 fixes that were ON went off).
Three Horse-only hands were touched and no person was seated. At a busy hour the same blip would have changed how
every Horse plays against people, including switching options back on that were turned off for losing.

**What changed.** When the switch table cannot be read, or deliveries stop and the last answer goes stale, each
worker keeps the last configuration the database answered. The alarm fires at every check with a new receipt,
`option_switch_config_held_last_good_seen` (and its age, `..._le5min_seen`, `..._le15min_seen`, `..._le30min_seen`).
After 30 minutes without a readable configuration (`SWITCH_HOLD_LAST_GOOD_MS`) every option returns to its default
and `option_switch_config_hold_expired_seen` fires at every check. A malformed configuration is still refused at
once and is never held. A worker that has never had a good read still runs at the defaults. The seven style options
follow the same rule. The split-trial reading is unchanged.

**Nothing changes while the database is readable.** No option, default, migration or switch row is added or changed.

**Tools.** `node scripts/ops/horse-option-switch.mjs status` prints a `configuration hold:` line; `verify-pickup`
fails with `PICKUP_CONFIG_HELD_LAST_GOOD` or `PICKUP_CONFIG_HOLD_EXPIRED` when a hold happened since its baseline.

Operator notes: `docs/ops/horse-option-switch-outage-hold.md`. Root cause:
`docs/horse-root-causes.d/a-database-outage-dropped-every-switched-option-to-its-default.md`.
