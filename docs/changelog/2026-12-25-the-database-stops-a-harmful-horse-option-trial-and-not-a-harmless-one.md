# The Database Stops A Harmful Horse Option Trial, And Not A Harmless One (2026-12-25)

Migration `20261225232417_horse_option_trial_catches_harm.sql`. No trial, admission or receipt has ever existed, and this creates none.

- One receipt per hand, only for a decision the option changed, with the all-in luck removed.
- One harm rule for every look: the difference in standard errors times (hands so far / planned hands)^(1/4), against the admission's harm line, with a person still in the hand and on Horse-only hands separately. The old rule stopped 15 to 18 of 100 harmless trials; an admission must now state a simulated rate of 5% or less for the whole rule, and what the trial can really see.
- A true cost cap: when the treated hands are that many chips behind, the trial ends, with no verdict.
- Every check is bounded and stands alone. The old trip check read all the Horses' counters since the trial began and, after about two weeks, would have taken every stop down with it. Harm is looked at first, expiry next, and a check that fails is written down and silences no other. Trips count for one day.
- A trial can turn an option that is on off (`turn_off`). Taking a good option away is harm too and stops it.
- 50% of hands and 42 days only when the lead's admission says "Extended caps: APPROVED"; otherwise 20% and 21 days as before.
- The admission is hashed whole, so no term can change after the question was fixed, and the set call takes no number.
- Switching the option, reaching the planned sample or the last day ends a trial by itself. Receipts are deleted 180 days after a trial ended. A trial never claims a gain and never passes an option.

An engine without the harm trial reads the new answer as no trial, and no trial can be set until every serving engine reads harm trials, so the two changes may be installed in either order.
