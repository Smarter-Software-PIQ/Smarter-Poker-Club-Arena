# 2026-12-11 Join notices are answered from the notice

Lane L5 (notification-ux) of the December 11 notification hardening swarm.

- `src/components/notifications/JoinNoticeActions.tsx` (+ `joinNotice.ts`,
  `JoinNoticeActions.css`): a join notice in the Notifications list shows its
  CURRENT state (the World Hub feed reads the membership at feed time) and:
  - a pending request, viewer is owner, co-owner or admin: Approve (lit), Deny,
    View Player on one row. Both ask first, then post to the World Hub route
    `/api/club-arena/join-request-decision`, which runs the existing
    `fn_review_join_request` under the viewer's own session. A second or late
    answer shows the state the server reports ("Already Approved").
  - a pending request the viewer cannot review: "Waiting For A Club Admin" and
    View Player.
  - a member who joined: View Player and Send Welcome Message (Messenger opens
    to the player with a suggested draft; nothing is sent from here).
  - an answered request: "Approved" or "Request Closed".
- `src/pages/ClubApplicantsPage.tsx`: a push notice's Approve / Deny opens this
  page with `?review=<player>&decision=approve|deny`; the page consumes the
  parameters once, asks, and decides through the same review path. A request
  no longer pending says so.

Design: #SmarterDesign keys (`arena-switch arena-ops-keys`, one lit primary),
scoped under `.arena-workspace`. Before/after renders at 393 and 1280 px were
shown for approval before merge.
