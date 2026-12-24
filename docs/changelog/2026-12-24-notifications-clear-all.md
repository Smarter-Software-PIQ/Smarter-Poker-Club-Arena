# Notifications: Clear All, and no limit on deleting

Dan, 2026-12-24: "add a clear all, and don't put restrictions on how many
notifications a user can delete".

**What happened.** On 2026-12-23 a player who had signed up that day cleared
her list one row at a time and was refused 13 times: World Hub's
`/api/notifications/delete` allowed 30 deletes a minute, and the page offered
no way to clear everything.

**What changed.** The Notifications page has a Clear All key. It asks once,
then sends one request (`{ all: true, through }`) that removes every listed
notification, including older ones that are not loaded. `through` is the newest
row on screen, so a signal that lands meanwhile is kept. The bell and the other
tabs are told directly, because Realtime cannot announce a delete.

**Order.** World Hub carries the route change (marker
`NOTIFICATION-DELETE-UNCAPPED-1`) and must be live before this client is.

Pinned by `tests/unit/notificationsClearAll.test.tsx`.
