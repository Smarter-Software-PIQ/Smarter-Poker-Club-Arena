# tests/notification-switches-snooze-phone-ops.law.test.ts

A notification switch means the same in the client and the database (fn*notification_pref_off): false is off, a future ISO instant is a snooze that ends by itself (at most 30 days), `phone:<key>` turns only the phone push off, and an owner operations alert has its own `ops*<kind>` switch so it never shares the System switch (Dan, 2026-12-17).
