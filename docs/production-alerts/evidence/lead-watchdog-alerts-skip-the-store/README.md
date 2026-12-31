# lead-watchdog-alerts-skip-the-store

Run 2026-12-31, by the Production Alerts PRIMARY lane, in a cloud session. Nothing here was run on the Mac.

## The new test on the fixed tree

```
............
----------------------------------------------------------------------
Ran 12 tests in 1.830s

OK
```

## The new test on main, where the reader does not exist

```
FileNotFoundError: [Errno 2] No such file or directory: '/tmp/claude-0/-home-user/1d629ea7-dd20-5d69-a897-286f0dec5f74/scratchpad/red/operations/ops-mac/lead_watcher_watch.py'
```

## Routing, read from production

`fn_ca_owner_page_kind('local.lead-watcher-runtime','LocalScraperRuntimeFailure','warning')` returned NULL, so the row does not page the owner. Rule `local.%-runtime` / `LocalScraperRuntimeFailure` gives it the class `product_health`.
