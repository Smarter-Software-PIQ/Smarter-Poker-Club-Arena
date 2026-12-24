# A retained client is not a late publish

When a merge changes no client file, `publish-club-arena.yml` keeps the live build and seals a receipt. The Production
Integrity Audit compared the served commit with main and nothing else, so it reported `CLIENT RELEASE BEHIND`: on
December 23 at 23:01 UTC for main `39a63d775`, which had correctly kept `c06a00e2c` (publisher run 51451967712).

`audit-publish-provenance.sh` now runs the publisher's own read-only check (`client-runtime-retention.mjs
focused-harness`) before it reports BEHIND. The audit's other failures that day are separate and unchanged.
