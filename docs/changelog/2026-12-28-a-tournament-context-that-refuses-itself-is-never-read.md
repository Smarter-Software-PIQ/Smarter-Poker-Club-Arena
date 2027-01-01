# 2026-12-28: a tournament context that refuses itself is never read

The guards that decide whether a tournament context can be trusted asked only "schema 1 and not complete", so a record
that refused itself in other words went through. One question now serves them: a stated status decides whatever the
schema, and a stage that was not captured is refused. A live context always states both, so no live decision changes.
Two receipts already
counted show a live decision that arrives without them: `decide_tournament` less `phase6_tournament_context` is 0. Root cause:
`docs/horse-root-causes.d/a-replayed-tournament-context-carried-no-incomplete-mark.md`.
