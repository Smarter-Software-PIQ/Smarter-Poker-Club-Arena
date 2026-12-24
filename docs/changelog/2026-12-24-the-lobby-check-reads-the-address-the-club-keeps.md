# The lobby check reads the address the club keeps (2026-12-24, alert 463404)

Post-Deploy E2E run 51453707557 failed "club advanced seats and Players heading
survive logout": it expected `/clubs/a41434bb-...` and got `/clubs/kings-club`.
Both are Kings Club. `SlugEnforcer` replaces a club's id with its public name
once a lookup answers. The check read the first device's address before that
answer, then compared the second device, which had already been corrected.

The check now waits for the public name before it records the address
(`settledClubAddress`, `tests/e2e/support/settledRoute.ts`). A club that keeps
its id for 20 seconds fails by name. No product code changed.

Pinned by `tests/unit/postDeployVerificationSettles.test.ts`.
