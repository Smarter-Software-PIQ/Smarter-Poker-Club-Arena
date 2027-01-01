import { describe, expect, it } from 'vitest';
import { buildRosterReturnBundle } from '../e2e/css/rosterReturnBundle';

/* The browser spec tests/e2e/css/roster-return-position.spec.ts bundles the real
 * ClubMembersPage over stand-ins for the services that reach an account. When
 * the page imports a name a stand-in does not export, the bundle fails and
 * every browser shard goes red with it. Twice on 2026-12-31 that was learned
 * from CI. This builds the same bundle here, so it is learned before a push. */
describe('the roster return stand-ins export every name ClubMembersPage imports', () => {
  it('bundles the real page over the stand-ins', async () => {
    const bundle = await buildRosterReturnBundle();
    expect(bundle.js.length).toBeGreaterThan(10_000);
    expect(bundle.css).toContain('.member-location');
  }, 120_000);
});
