# An agent's invite never pays the 10-chip reward

Owner, 2026-12-23: "agents are not supposed to receive 10 chips when then sign up a player. make sure they do not get
10 chips when referring a player as there downline".

**What was true.** Since 20261222204245 an inviter who is an agent, staff or an owner is refused, and none has been paid
since. The check read only the inviter's role now. A reward is paid when the friend finishes verifying, which can be weeks
after the signup, so an agent made a player again in between would have been paid for friends signed up as their downline.

**Root cause.** The question "is this a player's invite" was asked at payment time, not about the invite.

**Fix (migration 20261224034514).** `midway_referral_verdict` also asks what the inviter was when the friend signed up and
when the friend joined, from `accounting_agreement_history`, the append-only record of every role and status change. The
friend's upline was not used: it can be moved, and its placement receipt is deleted when it is.

**Checked on production before writing it.** All 63 invites sent by agents and owners since launch answer "not a player
then"; all 38 paid or waiting invites from players answer "a player then". Nobody's reward changes today, and nothing
already paid is taken back.

**Pinned by** `scripts/ci/test-midway-referral-verdict.py` (the real function in PostgreSQL, before and after) and
`tests/the-referral-reward-pays-itself-once.law.test.ts`.
