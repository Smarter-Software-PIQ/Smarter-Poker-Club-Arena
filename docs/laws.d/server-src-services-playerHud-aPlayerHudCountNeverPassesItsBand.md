# server/src/services/playerHud/aPlayerHudCountNeverPassesItsBand.law.test.ts

No count a client receives from a HUD route passes its band: every `hands` is at most 500 and every statistic `n` at most 200, for any profile size, on /hud/table, /hud/player and /hud/me, for every seat and for the viewer himself, by one formula with no per-seat input (PlayerHudSampleBands.ts); rates, tones and confidence still come from the full sample, and the client mirrors both constants.
