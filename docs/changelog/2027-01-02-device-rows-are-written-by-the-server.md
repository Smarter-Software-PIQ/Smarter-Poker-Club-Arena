# Device rows are written by the server

Permission corrected. `user_sessions` and `user_devices` are written by the server, and browsers only read their own rows.

Settings, Devices still lets a player remove a device from his list. The row is now marked `removed_at` and hidden from him, and it stays for staff. A device used again comes back to the list. Account closing and the retention sweep run as the server and are unchanged. No row was changed by the migration.
