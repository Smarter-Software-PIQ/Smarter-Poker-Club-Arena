# The Horse field fits the guarantee (2026-12-31)

Owner, 2026-12-31 13:36 Chicago, shown a 14 day audit of which Midway tournaments real players
enter: "go ahead and do all of these suggestions ... Adjust any and all guarantees as you see fit."
Two of those suggestions are about how many Horses the fleet sends to an event.

## What the audit read

Completed Midway events, 2026-12-17 to 2026-12-31.

- The five daily Free Buys ran 1,400 to 1,550 entries each with 10 to 14 real players in them. Most of
  the 170 real players who played one cashed nothing.
- The Nightly 35K averaged a 63,806 pool on 35,000 guaranteed and ran about seven hours. The Sunday
  200 paid 145,870 on 25,000. The 1,000 guaranteed Omaha events paid 3,600 to 4,000.

## Cause

The late-registration plan sizes a guaranteed event in entrants: one Horse for every entry the
guarantee needs, plus a random spread. Where rebuys and an add-on are sold each entrant then pays
about two entries, on top of a field that already covered the guarantee. The December 22 order fixed
this for bounty events only (`bountyFieldCountsEveryPaidEntry.ts`).

## What changed

`server/src/services/horseFieldFitsTheGuarantee.ts`, read by `HorseOverlayGuard`, the prestart ramp
in `GameServer` and `TournamentRecurringService`:

1. With `tournamentSupply.guaranteeCountsRebuyEntries` published as 1, every paid, guaranteed MTT that
   sells rebuys asks for Horses only until paid entries cover the guarantee. It is the bounty events'
   own rule and functions, applied to more events. The overlay cover and the closing rescue still
   run after it.
2. The opening field of a free-entry event is drawn from `tournamentSupply.freeEntryFieldMin` to
   `tournamentSupply.freeEntryFieldMax`.

Compiled, the three settings are 0, 400 and 600: the engine that carries this change behaves exactly
as the one before it. The new sizes take effect when the settings are published
(`fn_ca_engine_runtime_settings_publish`), with no cutover, and are undone the same way.

## Proof

`server/src/services/horseFieldFitsTheGuarantee.test.ts`;
`server/src/engine/runtimeSettings/compiledDefaultsMatchTheCode.law.test.ts` pins the three compiled
defaults to the code's own constants.
