# 2026-12-24: accepted terms stay accepted

A player who opened a club link by its id and accepted the Terms Of Service
could be shown the Terms screen again at once, over the page they had opened.

`TOSGuard` re-reads the terms on every address change, and `SlugEnforcer`
rewrites `/clubs/<id>` to `/clubs/<name>` just after the page opens. Since
#13918 that read can be answered by the two-second `ownProfile` cache, which
still held the row from before the acceptance. `ProfileService.acceptTOS` clears
the cache, but the gate records acceptance through `/api/club-arena/accept-tos`
and did not.

The gate now clears the cached profile once the server confirms the acceptance,
and no read sent before that confirmation can undo it.

This is what failed the agent assignment proof in Post-Deploy E2E on almost
every full run since December 23 (alert 371597): it reported a profile gate
that never answered, because the Terms screen had replaced the page.

Test: `tests/unit/acceptedTermsStayAccepted.test.tsx`. Evidence:
`docs/production-alerts/evidence/accepted-terms-come-back/`.
