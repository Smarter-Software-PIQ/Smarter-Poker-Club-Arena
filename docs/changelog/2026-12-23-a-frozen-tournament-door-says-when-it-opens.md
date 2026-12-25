# A frozen tournament door says when it opens

BUG-8D358E96 (HIGH), reported 2026-12-23 01:01 Chicago: "I cannot sign up for any tournaments."

**What happened.** The scheduled 01:00 to 01:05 break was running (entry closed from the 00:58 notice). It started and ended on time and the thaw succeeded. The player was refused repeatedly on the Midnight Free Buy between 00:59:53 and 01:03:41. No chips moved.

**Why it was a defect.** #9945 (2026-11-07) made cash and Lightning doors say when they open. Tournament registration was not in that change's list of surfaces: its buttons stayed live and its refusal named no time. The service also threw a bare Error, which dropped the `platform_frozen` reason, so the refusals were filed as `ERROR` and `PlayersRefusedDuringFreeze` did not count them.

**Fix.** `useTournamentRegistration` (the one funnel for every register button) answers a freeze with the reopening time. Every Register and Late Register button counts down and reopens by itself. The refusal keeps its reason. Client only; the freeze itself is unchanged.

**Held by** `tests/a-frozen-tournament-door-says-when-it-opens.law.test.tsx`, including a list of every caller of the hook, so a new register surface cannot skip the freeze unnoticed.
