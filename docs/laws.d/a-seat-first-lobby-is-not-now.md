# tests/a-seat-first-lobby-is-not-now.law.test.ts

2026-12-31: on `/tournaments` a Spin or Sit N Go lobby still waiting to fill is filed under its own "Starts When Full" section (after Later Today, before Tomorrow, cheapest first), never under the clock's "Now" section by its stale stored start time, so scheduled events a player can enter soon are not buried under empty seat-first lobbies; the viewer's own game and a running one keep their places, no row is dropped, and two events starting on the same minute are ordered by name then id. The owner's 2026-12-26 phase order is unchanged.
