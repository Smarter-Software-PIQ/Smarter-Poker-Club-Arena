# The promo engine and the 25% first deposit bonus

**What players see.** The Promotions page opens with the 25% First Deposit Bonus.
Chip drops, spotlights and Micro Tasks (tasks on other sites) appear under their pill.

**What the owner gets.** A Promo Engine panel at the foot of the page: nine
templates with the art already chosen, every field editable, Auto Build A Week
(a set of drafts that repeat on their own days and hours), pause, edit, end,
results per promo, and a queue to approve or decline micro tasks.

**Why it was broken.** `public.promotions` stored offers, but no claim ever moved
a chip, no club could create one and its type check forbade the deposit match
the client offered. The offer and its payment were separate things. Now the
card and the claim read one verdict and one function pays
(migration `20261222191837`).

**First deposit bonus terms (the owner edits them in the engine).** 25% of the
first chips an agent or the club bank sends a player from launch on, up to 250
chips a player, 2,500 a week, from the Midway Union promo fund, as promo chips
with the standing play-through. A player who deposited before launch is not a
first depositor. It opens when the agent's take-back window closes and counts
only what the player kept, so a send that is returned earns nothing.

**Limits.** Micro tasks are approved by hand; no outside offer network is
connected. They are hidden in the app-store builds, whose rules forbid paid tasks.

**Proof.** `tests/sql/promo-engine.sql` (required CI),
`scripts/dev/rehearsals/20261222191837_promo_engine.verify.sql` on production's
schema, `tests/a-promo-pays-what-it-shows.law.test.ts`, and the unit and
component tests beside them.

**Each pill counts the cards it shows.** Live, the first version of this page read
"0 Active, 5 All Offers" over fourteen offers, because Active counted only what
could be claimed that minute. The counts now come from the same lists the page draws.
