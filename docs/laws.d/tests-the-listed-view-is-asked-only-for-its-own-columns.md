# tests/the-listed-view-is-asked-only-for-its-own-columns.law.test.ts

No client read of `ca_listed_profiles` names a profile column the view does not carry (`player_number` and the like): one unknown column refuses the whole read, which left the tournament result card without a name or portrait (2026-12-30).
