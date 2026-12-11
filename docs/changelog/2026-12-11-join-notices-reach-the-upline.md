# 2026-12-11 A join notice reaches the agent and super agent, and reads durable referral evidence

Lane L3 (signup-chain) of the Dec 11 notification hardening swarm.

## What changed

Migration `20261211142400_a_join_notice_reaches_the_agent_and_super_agent_and_reads_du.sql`:

- **Agent and super agent notices (owner item 14).** When a player joins or asks
  to join from an invite, the inviter still gets exactly one notice (Dec 2 rule).
  In addition, the new member's recorded agent (`club_members.agent_id`) and that
  agent's recorded agent (the super agent) each get exactly one notice, when each
  holds an active `agents` row and an active membership in that club. The club
  owner is the top of every tree and is never an upline level (as in
  `ca_club_member_upline_chain`). An upline who is also the inviter gets no second
  notice. A suspended agent is skipped, and the super agent above is still told.
- Each upline notice has its own row in `smarter_private.club_invite_join_notifications`
  (new column `recipient_role`: inviter, agent, super_agent), its own stable
  identity `md5('club-invite-joined:club:member:recipient')`, and the same
  failure, alert and original-event retry design as the inviter's notice.
  `smarter_private.club_invite_join_deliver` is the Dec 10 delivery body with the
  recipient and role as parameters; `fn_club_invite_emit_joined` now orchestrates.
- Upline notices are created only by the call that first records the inviter's
  receipt, so a replay or a later staff reassignment never tells somebody about a
  join from before they were responsible. A failed upline receipt is retried by
  the original event.
- Upline notices use the existing `club_invite_joined` type and push event, so the
  push dispatcher's existing preference, consent, quiet-hour and digest gates
  apply unchanged.
- **Durable referral evidence.** The recipient's referral branch accepted a
  referral only while `cm.created_at` or `r.created_at` was within one hour of
  `now()`. Two Kings Club referees of referrer #1025139 (Dec 10 23:51Z and
  Dec 11 00:38Z) had a recorded placement and a completed referral, but their
  first emit never ran, and after an hour nothing could reach them. A recorded
  `smarter_private.club_referral_placements` row now names the referrer for the
  30-day attribution horizon, and an ordinary recorded referral is accepted for
  30 days after the join when it was recorded no later than an hour after it.
- A member who owns the club (created it) is never an invite join. Read-only
  production evidence: a referred player who created his own club on Dec 11
  01:47Z would otherwise have read as his referrer's join.

## Recovery

`scripts/ops/recover-missing-join-notices-20261211.sql` is a finite, explicit,
self-verifying operation for after installation: every human membership created
between 2026-12-03 13:15:35Z (#3612) and 2026-12-11 23:00Z whose canonical
recipient is recorded and which has neither a queued receipt nor an existing
notice. Counted read-only on Dec 11: **6** (four attribution joins with a
non-KingFish inviter, Dec 3 15:35Z to Dec 7 20:22Z, and the two #1025139
referrals). It refuses a larger cohort, delivers only the inviter notice (no
retroactive upline notices), marks each "Delayed Notification" with the
original join time, and proves memberships, placements and awards unchanged.

## Contract with World Hub

`tests/the-world-hub-join-contract-holds.law.test.ts` and the byte-identical
fixture `tests/fixtures/world-hub-club-join-contract.json` (World Hub copy:
`__tests__/fixtures/club-arena-join-contract.json`) pin the signatures World
Hub's signup and join paths call, and that a no-code join still reads the
recorded claim.

## Verification

`scripts/ci/test-recorded-referral-placement.py` grows from 161 to 199 native
PostgreSQL checks (every existing assertion kept; the inviter-count helpers now
count the inviter's notice explicitly, since a join can now carry upline notices).
