# A cashout card is read only through its own doors (2026-12-31)

**What happened.** `fn_notice_cashout_card(p_actor, p_cashout)` shows one cashout as
`p_actor` may see it: the player, the amount, both notes, the promo record. From
December 30, 11:45 AM Chicago (#15163) any signed-in account could execute it and name
anybody, a club's owner included, as the actor. A cashout's id is needed, and no use of
it this way was looked for or found. Telemetry Exposure went red that evening at 5:33 PM.

**Why it broke.** Three migrations had closed the function to browsers.
`20261230164000` replaced its body and ended with `GRANT EXECUTE ... TO authenticated`.
The gate on pull requests judged functions that write, and functions a visitor without
an account can read. This one only reads, and needs an account, so no rule looked at it.

**The repair.** `20261231091608` takes the grant away again. Its four callers are
SECURITY DEFINER functions owned by `postgres` that pass `auth.uid()`; the migration
refuses to install if one of them would lose the card. No client or engine code and no
row policy calls it directly.

**What stops it returning.** Rule 6 of `scripts/ci/check-definer-authorization.mjs`: a
SECURITY DEFINER function a browser can execute, with a parameter that names who is
asking and a body that never asks `auth.uid()`, is refused, whether or not it writes.
On December 31 this function was the only one of that shape in production, so the rule
has no exceptions. Law: `tests/a-reader-never-believes-who-the-caller-says-it-is.law.test.ts`.
