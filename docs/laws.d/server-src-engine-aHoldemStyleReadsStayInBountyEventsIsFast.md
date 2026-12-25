# server/src/engine/aHoldemStyleReadsStayInBountyEventsIsFast.law.test.ts

Keeping the style read in a bounty event (holdemStyleReadsStayInBountyEvents) adds one seat scan per gated style consumer and runs the reads every regular event already runs. On bounty-event decisions where a read is kept, the engine's own decide with the option on costs less than 1.5 times the decide with it off, telemetry off and on, measured with src/testing/relativeCost.ts (paired rounds, never a raw wall-clock bound).
