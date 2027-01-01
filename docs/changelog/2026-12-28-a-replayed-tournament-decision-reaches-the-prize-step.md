# 2026-12-28: a replayed tournament decision reaches the prize step

Replay and tests only; no live Horse decision changes. The step that weighs a tournament decision by its prizes runs only
on a state that holds the pots. The table sends them, the replayed state had none, so every tournament replay judged a
Horse without that step. The replayed state now holds the pots by the engine's own calculation, and the players the
decision record names as sitting out are marked. Root cause:
`docs/horse-root-causes.d/a-replayed-tournament-decision-had-no-pots.md`.
