# 2026-12-28: a replayed tournament decision carries the marks the live one read

Replay and tests only; no live Horse decision changes. A replayed state read a tournament context that live would have
refused, in hands whose stage was not captured (mostly satellites before entry closes) and in hands with an empty
button seat, so an option could act in a replay where live it stands aside. The replayed state now carries the live
marks in both cases, the context live recorded with a decision is used first where it exists, and every replayed line
says which context it read. Root cause:
`docs/horse-root-causes.d/a-replayed-tournament-context-carried-no-incomplete-mark.md`.
