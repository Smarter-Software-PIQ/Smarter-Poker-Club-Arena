# tests/a-turned-off-notification-type-is-never-delivered.law.test.ts

A notification type the player turned off is never received: the database stores its row already read and marked turned_off (ab_notification_type_turned_off, never a dropped row, because producers such as fn_send_message_once read their row back) with a type-to-key map identical to src/lib/notificationTypeMute.ts, turning it off marks that type's unread rows read, and the Notifications page and bell dropdown hide such rows instead of labelling them "Muted" (Dan, 2026-12-17).
