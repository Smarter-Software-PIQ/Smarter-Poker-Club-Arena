# tests/notification-bell-grouping-and-display.law.test.ts

`resolveNotificationDisplayTitle` displays `Tournament Did Not Start` in the Club Arena bell dropdown for `TournamentNeverStarted` owner alerts without breaking the DB/World Hub `Tables Have Stopped Dealing` push route, and `groupConsecutivePromoNotifications` collapses consecutive `Promo Chips Received` notifications from the same source (such as repeated Diamond Spins wins) into one summary row while preserving every underlying id for mark-as-read actions.
