# 2026-12-23: a wheel retry with nothing left to retry stops, and the wheel's mending is pinned

- **Broke:** if a paid run was closed at the server while the page was reading it back, the failure count was never cleared and "Resuming Your Game" stayed over the wheel. The same held for the next saved prize.
- **Change:** the retry ends when the run or prize it was for is gone.
- **Tests:** `tests/components/DiamondWheelAutoRecovery.test.tsx` presses each wheel step that used to end in a slide-in message (claim re-read, reading a saved run back, opening the next saved prize), loses the answer, and requires the page to finish it alone. Each fails on the page as it was before 2026-12-22. The run close, which already retried, is pinned beside them.
