# No yellow text anywhere (2026-12-31)

Dan: "change all yellow font to another color"; earlier, "we don't use yellow anywhere on smarter.poker".

- Every yellow, gold, amber and cream text colour in the client changed by meaning: warnings red, waiting and emphasis ice blue, gains green, plain values white or silver. The badge fill and border that belong to that text changed with it.
- States that differed still differ (third place, satellite rows, club tiers, health scales, paused and waiting tables).
- The final-rebuy notice was the one approved amber exception (December 14). It is now red and the table ink guard has no exceptions.
- Why it broke: each screen typed its own yellow, and nothing read colours across the app.
- Held by `tests/no-yellow-text-anywhere.law.test.ts`. Artwork (coins, chips, confetti, post-it paper, throwables) is unchanged.
