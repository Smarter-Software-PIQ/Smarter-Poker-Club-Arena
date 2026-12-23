# tests/one-notification-switch-per-type.law.test.ts

The bell's notification switch (push_type_prefs) and the older user_notification_preferences columns move together in the database: the bell writes the column (a shared column goes off only when every type it covers is off), an explicit column change writes the bell's switch, nothing is backfilled from default-off columns, and the map equals World Hub's LEGACY_PREF_COLUMN (Dan, 2026-12-17).
