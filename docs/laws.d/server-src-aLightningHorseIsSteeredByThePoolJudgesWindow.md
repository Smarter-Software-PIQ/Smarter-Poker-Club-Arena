# server/src/lightning/aLightningHorseIsSteeredByThePoolJudgesWindow.law.test.ts

Whenever the Lightning pool VPIP judge runs a pool, a Horse's VPIP-floor input carries the judge's own floor and window (resolveLightningPoolVpipPolicy, the reader the judge itself uses: 25% over a rolling 30 eligible hands), never the table's ten-hand window, so a Horse is steered by the contract it is evicted by. Fixed 2026-12-18: the input was written before the judge existed (#11766) and kept the table window after it arrived; ~90% of pool departures were VPIP evictions.
