# 2026-12-18: One notification switch per type

Two stores answered "is this notification type on?": the bell's switch
(`notification_preferences.push_type_prefs`) and the older per-category columns
of `user_notification_preferences` (written by World Hub Settings, the World Hub
feed, Club Arena Settings and the daily-missions service; read by the
daily-missions producer and World Hub's push gate). They could disagree.

`20261218044832_one_notification_switch_per_type.sql` makes them move together
in the database:

- `set_push_type_pref` writes the legacy column. On turns it on; off turns it
  off only when every type the column covers is off (Diamonds Received and
  Bonuses share `diamond_rewards`).
- `ab_notification_legacy_prefs_follow` carries an explicit column change into
  the bell's switch (off also marks that type's unread rows read).
- No backfill: several legacy columns default to false, so a stored false is
  usually "never touched".

Verified on scratch PostgreSQL 16: bell off writes the column, a shared column
stays on until both its types are off, Settings off/on writes the bell switch
and clears unread rows, bell on restores the column; the in-file probe unwinds.
Pinned by `tests/one-notification-switch-per-type.law.test.ts`.
