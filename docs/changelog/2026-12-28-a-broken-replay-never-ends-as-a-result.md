# 2026-12-28: a broken replay never ends as a result

Replay and tests only; no live Horse decision changes. The two replay drivers now stop with an error, and without their
"done" line, when a decision could not be replayed, when a tournament decision had no pots, or when the step that prices
prizes answered nothing on complete recorded contexts. Root cause:
`docs/horse-root-causes.d/a-broken-replay-ended-as-a-result.md`.
