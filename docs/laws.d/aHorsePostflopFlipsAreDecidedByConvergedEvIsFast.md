# server/src/engine/aHorsePostflopFlipsAreDecidedByConvergedEvIsFast.law.test.ts

`horsePostflopFlipsAreDecidedByConvergedEv` is bounded in cost where it applies: on NLH and PLO4 checked-to and facing-bet postflop decisions through HorseLogic.decide, the option on costs at most 4 times the option off, telemetry off and on, measured in paired rounds by src/testing/relativeCost.ts (never raw wall-clock).
