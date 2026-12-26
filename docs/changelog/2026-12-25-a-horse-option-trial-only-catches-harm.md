# A Horse Option Trial Only Catches Harm (2026-12-25)

The live split trial of one Horse option (dark: none has ever run) is now a check for harm, not a search for a gain.

- One receipt per hand: the hand's first decision the option changes, in treated and untreated hands alike.
- The outcome has the all-in luck removed.
- A trial can turn an option that is on off in the treated hands (`turn_off`), or an off one on (`turn_on`). It flips one option and nothing else.
- Horse-only hands write a receipt. They can stop a trial; they never pass an option.
- 50% of hands and 42 days are accepted only from a row the lead's admission approved; otherwise 20% and 21 days as before.
- `scripts/ops/horse-trial-report.mjs` prints no estimate while a trial runs, and afterwards only STOPPED FOR HARM, NO HARM SEEN (on the hands it had enough of, with the smallest harm it could have seen), STOPPED BY COST (no verdict) or NO ANSWER.
- A decision that was looked at twice leaves one receipt, by the same rule in every hand. Diamond games are never in a trial.

With no trial row, which is every hand today, nothing changes. The database side is its own migration.
