# tests/a-player-who-cannot-enter-is-heard.law.test.tsx

2026-12-24: A tournament Sign Up card that is open with its Confirm button out of view, or that the same player closes and reopens for the same event within 15 seconds, is reported through the first-party client error sink, counted by player in the monitoring collector and raised by the alert PlayersCouldNotEnterTournament. A confirmed card, a maintenance break and a short balance are not reported. A failed count is never printed as zero.
