# One slow clean-up held every migration behind it (2026-12-24)

`20261224043100` was refused twice at 07:14 and 07:17 CST with a statement timeout. Its install ran
`smarter_private.reconcile_stale_operational_alert_mirrors`, whose incident join was an OR over `di.id::text`:
no index can serve that, so every open alert was compared with every incident. Migrations install in version
order, so four later files waited behind it, including the database half of the December 24 terms
(`20261224105002`). Players who had to accept those terms were refused the whole time.

- The incident join looks each named incident up by primary key (9 ms on production rows, read-only).
- The resolved-twin step had the same shape (6.3 s). It now reads the resolutions that name an alert once, only
  for sources and names that have one open: the same 234 rows in 0.09 s, none missing, without parallel workers.
- The install no longer runs the clean-up. The hourly telemetry prune already does.

The installed function would also have failed hourly, so this is the cause and not only the blockage.
Edited in place because the file has never been installed.

Proof: `scripts/ci/test-alert-mirror-reconcile-is-indexed-postgres.py`. The previous text times out on the same rows.

The terms function was then installed directly at 08:17 CST as `20261224141724`, which ended the lockout. This change
records those exact bytes and marks `20261224105002` superseded: it expects the previous function, so the installer
would have refused it and stopped the queue again.
