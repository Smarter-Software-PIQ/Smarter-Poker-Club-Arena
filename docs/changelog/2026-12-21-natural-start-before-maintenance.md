# Keep the natural tournament start wait before maintenance

Post-deploy run 50829754284 passed preflight, then extended Spin selection at
15:50:18 UTC for a 15:59:44 listing despite the 15:58 last-hand announcement.
The selector now checks the current scoped engine schedule at the point it
would extend Spin or Sit & Go. The listed start and the existing readiness
budget must fit strictly before the announcement. An unreadable schedule
fails the decision. With no extension all ordinary readiness, gameplay,
reconnect and absence checks still apply. No game schedule changes.
