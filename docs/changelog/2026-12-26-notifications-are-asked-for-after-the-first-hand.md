# Notifications Are Asked For After The First Hand

A brand-new account used to be asked twenty seconds after landing, before it had any
reason to say yes, and a Not Now then blocked every ask for a week. Players with
notifications on came back about twice as often in the two weeks to December 26
(33 of 57 against 34 of 114).

`decideNudge` now holds the first-visit ask for an account's first two hours, and a new
moment, `first_hand`, is raised when the player's first hand of the visit is complete.
The sheet still never covers the felt: it appears when they leave the table. Every other
rule is unchanged (one ask a day, a Not Now cools down, never when already on or
blocked). The World Hub's copy of the rule changed with it.

**An ask no longer dies on a page change.** The prompt's parent forgot who was signed in on
every navigation, which unmounted the prompt and dropped the ask it was holding. An ask
raised at a table could therefore never appear. It is now forgotten only when the account
changes. Found by the new component test, which plays a hand and leaves the table.

Pinned by `tests/push-enrollment-flow.test.ts` and `tests/components/FirstRunPushPrompt.test.tsx`.
