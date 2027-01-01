# 2026-12-27: the Omaha commit-zone re-raise price reports its errors and stands aside when the event's kind is unknown

Two review points on the default-OFF option `omahaTournamentOwnRaiseReraisedInTheCommitZoneIsPriced` (plohead28's
review request, points J and Q). The option stays OFF; nothing changes in play today.

1. An engine error inside the price used to be swallowed (`catch { return null; }`), so the option's rollback rule
   "any engine error with this rule's name" could never fire. The fixed bar still decides such a hand, and the error is
   now reported under the rule's name and counted (`omaha_commit_zone_reraise_price_error`).
2. A tournament hand whose context was missing or incomplete was priced as an ordinary event, because a missing context
   reads `satellite: false`. The price is in chips and must know the event is not a satellite: it now stands aside
   unless the context exists, is complete (live) or captured (recorded), and states `satellite: false`.

Both only take changes away from the option. Root cause:
`docs/horse-root-causes.d/omaha-commit-zone-folded-its-own-raise-on-a-fixed-bar.md` (last two entries).
