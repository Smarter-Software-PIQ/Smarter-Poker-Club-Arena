# tests/club-inactivity-reads-real-activity.law.test.ts

"Inactive members" is worked out from the club roster's real log-ins and presence. No screen selects `club_members.last_active` or `last_active_at`: the first is stamped once at the join and the second is never written.
