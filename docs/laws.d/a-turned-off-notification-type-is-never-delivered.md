# tests/a-turned-off-notification-type-is-never-delivered.law.test.ts

A notification type the player turned off is never delivered: the database drops the insert (ab_notification_type_turned_off) with a type-to-key map identical to src/lib/notificationTypeMute.ts, turning it off marks that type's unread rows read, and the Notifications page and bell dropdown hide such rows instead of labelling them "Muted" (Dan, 2026-12-17).
