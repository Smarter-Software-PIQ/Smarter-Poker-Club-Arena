# 2026-12-11 Notification health by type and day

Lane L5 (notification-ux) of the December 11 notification hardening swarm.

`public.fn_notification_health_by_type(p_user_id uuid)` is a read-only reader
for an operator view in the World Hub (`/admin/notification-health`, through
`/api/admin/notification-health-data`). For seven fixed America/Chicago days it
returns, per notification type per day:

- created: `public.notifications` rows (the in-app record)
- queued: `public.push_outbox` rows
- sent, digested (`digested_into:<carrier>`), skipped (any other reason),
  failed, waiting (pending or processing)
- tracked and displayed: outbox rows that minted a device receipt, and rows a
  device reported displaying (`smarter_private.push_device_receipts`). Only
  receipt events mint receipts, so displayed is always read beside tracked.

It also returns the state counts of
`smarter_private.club_invite_join_notifications` and the 50 most recent receipts
that are not `queued` (older than two minutes), with their error and SQLSTATE.

Authority is the same as `fn_push_health_snapshot`: the named actor must be the
caller (or the service-role path after the World Hub route has verified the JWT
and the admin second factor) and must hold profile role admin or god.

Measured on production before merge with the same CTEs as a plain SELECT:
115 ms over 27,948 outbox rows and 29,976 notification rows.
