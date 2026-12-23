# 2026-12-18: Snooze, phone-only and ops alert switches

Built on "a turned-off type stops arriving" (20261218015640) and "one switch
per type" (20261218044832), per Dan's "FULLY BUILD, FIX AND ENHANCE ALL OF
THESE".

`20261218051241_notification_snooze_phone_switch_and_ops_alert_switches.sql`:

- `fn_notification_pref_off(value)` is the one rule: false is off; an ISO
  instant is a snooze (off until then, then on by itself); anything else on.
- `fn_notification_row_pref_key(type, data)`: owner operations alerts
  (`data.source = 'owner-real-alert'`) get one switch per `data.kind`
  (`ops_hand_delay`, `ops_migrations`), so turning one off never silences
  sign-in security notices that share type `system`.
- `set_notification_snooze` (at most 30 days) and `set_notification_phone_pref`
  (`phone:<key>` = false keeps the bell and stops the phone push).
- `fn_notification_switch_stats()` (service role) counts, per switch, players
  off, snoozed and phone-off: which notifications players find noisy.
- `fn_notification_type_pref_key` gains 9 World Hub types it lacked
  (home-game and trivia-challenge kinds), so the map is World Hub's 151 types.

Client: the options sheet offers Snooze For 1 Hour, Snooze Until Tomorrow
Morning (8:00) and Keep In The Bell, Not On My Phone; the Turned Off manager
shows when a snooze ends and lists bell-only types with Phone On. Ops keys,
snoozes and phone switches save through the database functions directly.
World Hub's push gate reads the same rules (World Hub PR #4299).

Verified on scratch PostgreSQL 16 (A, B and C installed in order, every probe
unwinds) and with before/after harness screenshots at 393px. Pinned by
`tests/notification-switches-snooze-phone-ops.law.test.ts`.
