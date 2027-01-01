# The pull request status tool reads commit statuses

`scripts/ci/pr-status.mjs` reported #15787 and #15781 as RED, "Migration merge
window - not observed", while GitHub called both clean.

That required context is a plain commit status. The tool looked only among check
runs, so it could never see it, on any pull request. It now reads the commit's
status list as well, every page, and the newest status of a context decides. A
status answers only a context that the ruleset binds to no App. A page that
cannot be read is UNKNOWN, never RED and never GREEN. The aggregate
`/commits/:sha/status` answer is still never used.

A pull request whose required checks were skipped still reads NOT_RUN, as before.

Pinned by `tests/a-check-status-probe-cannot-say-pending-when-it-cannot-tell.law.test.ts`.
