# Spin leaderboards load again

Every request for the Spin leaderboards in the last day hit the eight-second limit, so Most Spins and Best Net showed nothing. The database planned a seven-day board as if it covered a third of all history and read every tournament entry ever made. It now plans for the days asked for, and asks who may be listed once per player. The boards, the numbers and who is listed are unchanged.

Migration `20261231082213`. Evidence: `docs/production-alerts/evidence/spin-leaderboards-hit-the-time-limit/`.
