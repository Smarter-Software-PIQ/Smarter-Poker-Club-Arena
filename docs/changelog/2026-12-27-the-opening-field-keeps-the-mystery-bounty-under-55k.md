# The opening field keeps the Mystery Bounty under 55,000

The owner's ceiling for the 40,000 guaranteed 100 Chip Mystery Bounty is 55,000.
The plan held it for late entries only. On December 27 horses started buying in
directly alongside the satellite winners (#14724) instead of behind them: up to
48 on top of the 130 to 181 winners measured. 229 seats on the heaviest rebuy
night measured is about 56,000 before anybody enters late.

- `openingDirectGoal` (bountyFieldCountsEveryPaidEntry.ts) counts the seats
  already won first and lowers the direct buy-ins when the two together would
  pass the ceiling. With 140 winners, as on December 27, nothing changes; with
  181 it is 22 instead of 48. A winner is never refused.
- It uses the pre-start ramp's existing `fieldGoal` input, which nothing passed.
- The engine's REGISTERING read now loads `is_bounty`, `is_pko` and
  `is_mystery_bounty`. Without them the rule could never have applied.
- Events whose guarantee is smaller than an ordinary field are unchanged.

## December 28: no path can leave it out

The ceiling was handed to the ramp by one of its two callers. The other, the one
every automated horse entry passes through, sized the field without it and did not
load the bounty flags either. #14806 then raised direct buy-ins to 45 to 60% of a
guarantee's planned field, up to 180: beside 140 winners that opens above 300.

The ceiling now lives inside `mttPrestartHorseTarget` and is applied last, after
every rule that raises the goal. `guaranteedBounty` is a required input, so a
caller that forgets it does not compile, and both reads load the three flags.
