# 2026-12-17: A turned-off notification type stops arriving

Dan turned off Daily Missions and the next "Daily Missions Are Live" notice still
arrived, with a "Muted" pill and a "Muted (1)" button. His ruling: a type you
turn off is not received at all.

Root cause: the switch writes `notification_preferences.push_type_prefs`, which
only the push sender read. Nothing on the insert into `public.notifications`
checked it, so every producer kept delivering in-app rows.

Fix (`20261218015640_turned_off_notification_types_stop_arriving.sql`):

- `ab_notification_type_turned_off`, a BEFORE INSERT trigger, stores the row
  already read and marked `data.turned_off` when the recipient turned its type
  off. It is not dropped: 32 producers read their row back, and
  `fn_send_message_once` would refuse to send a MESSAGE whose notification row
  was missing. No producer checks read state.
- `fn_notification_type_pref_key` maps type to switch with the same map as
  `src/lib/notificationTypeMute.ts`; the law test keeps the two equal.
- `set_push_type_pref` marks that type's already-unread rows read when it is
  turned off, so the bell stops counting them. Nothing is deleted.

Client: the Notifications page and bell dropdown hide rows of a turned-off type
(no "Muted" pill), count unread from delivered rows only, and the manager is
renamed "Turned Off (n)" / "Turned Off Notifications", where each type can be
turned back on.

Pinned by `tests/a-turned-off-notification-type-is-never-delivered.law.test.ts`.
