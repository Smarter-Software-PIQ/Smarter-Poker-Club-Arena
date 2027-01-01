# omahaCommitZoneThreeBetPriceRelief: why it is not on

No switch row and no evaluation is recorded in this file. Evidence NOT MET. It was written on 2026-12-23, when every option that is not on had to state why; it does not authorize switching the option on.

## What It Does

2026-11-14 default OFF: six-card Omaha high in the V25 PLO commitment zone facing a re-raise takes the facing-3-bet price relief max(0, 0.5 - odds) \* 1.6 (cut here; the full note is in server/src/engine/HorseDataLedger.ts)

## Replay

- Replay: NOT RUN (this file records why the option is not on; no replay of it on real audited decisions is recorded)

## Off Status

- Off status: needs a test. It acts only in PLO6 tournaments before the flop (never cash), which no replay can judge before the tournament context is on the decision record; the option registry holds it off-only until then (HorseOptionSwitch.ts).
