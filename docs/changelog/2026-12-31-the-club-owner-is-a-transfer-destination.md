# The Club Owner Is A Transfer Destination

Dan, 2026-12-31: "WHEN YOU ARE IN PLAYER MANAGEMENT UNDER 'TRANSFER TO ANOTHER AGENT' MY ACCOUNT 'KINGFISH' IS NOT LISTED AS AN OPTION. I NEED TO SOMETIMES BE ABLE TO TRANSFER A PLAYER OR AGENT TO MY ACCOUNT, AND CURRENTLY I CAN NOT DO THIS."

## Cause

One role list. `fn_preview_club_assignment`, the review every move starts with, accepted a destination only when its club role was `super_agent`, `agent` or `sub_agent`, and answered `agent_not_active_in_club` for the owner. The Player Record control (`MemberAssignAgent`) offered only what the review accepts, so the owner was never in the list. Assign And Transfer listed owners who hold an agents row, and the review then refused them.

An owner could hand a player to any agent and never take one back, in every club. Read on production the same day: 2,823 members report to their club's owner, 150 of 167 owners hold no agents row, and all 66 agents who report to an owner have no parent agents row.

The apply underneath (`smarter_private.apply_club_assignment`) already named the owner, with two faults that the review had been hiding: it required the owner to hold an active agents row, and it wrote that row as the moved agent's parent. `fn_guard_agent_agreement` caps a child's commission at its parent's, so a 0.50 agent moved to an owner whose own wallet row is 0.30 was refused (reproduced locally).

## Fix

Migration `20261231235632_the_club_owner_is_a_transfer_destination`:

- the review accepts the club owner on the club membership alone; an agent tier still needs its active agents row;
- the apply needs no agents row for the owner, and an agent moved to the owner becomes a top-level agent (`parent_agent_id` NULL), the shape every existing one has;
- co-owner and admin destinations and every authority, activity, cycle, rank, receipt and audit rule are unchanged.

Client: the Player Record control offers the owner first, then the agents by name, and never offers the owner to a player who already reports to the owner. Assign And Transfer offers the owner and no longer offers a co-owner or admin the review would refuse.

Function bodies only. No table, index or row changes, no money moves, no engine change.

## Proof

- Local PostgreSQL 16 with production's current bodies (both md5-identical to production: `79c7853e...` and `bd222ebd...`) plus the live `fn_guard_agent_agreement` trigger. Before: the review refused the owner in a club whose owner has no agents row and in one whose owner has an active row, and the apply capped the agent. After: player to owner, agent to owner (top-level, its own downline kept), back out from the owner to an agent, replay of the same operation, installing the file twice, and every earlier refusal (a player, a suspended agent, a co-owner with no row, another club's owner, a cycle, a non-manager, a banned owner, a changed hierarchy after review) all as expected.
- `tests/the-club-owner-is-a-transfer-destination.law.test.ts` pins the two function lines and both controls.
- `tests/components/PlayerAssignAgent.test.tsx` and `tests/unit/agentAssignmentBoundary.test.tsx`: the two new record cases fail against the previous component.
- The migration's own read-only probe reviews a real player-to-owner move during install and on the pull request rehearsal.
