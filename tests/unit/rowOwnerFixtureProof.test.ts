import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('delivers real rows from an isolated target and retires it on every outcome', () => {
  const browser = readFileSync('tests/e2e/production-row-channel-owners.spec.ts', 'utf8');
  const workflow = readFileSync('.github/workflows/post-deploy-e2e.yml', 'utf8');
  expect(browser).toContain('expect(target.id).not.toBe(ownerId)');
  expect(browser).toContain(
    'saveReservedMemberNickname(request, session, CLUB_ID, target.id, value)'
  );
  expect(browser).toContain("await saveNickname('')");
  expect(browser).toContain('owner.updates > 0');
  expect(browser).toContain('.toBeGreaterThan(afterUnmount)');
  expect(browser).not.toContain('naturalTrafficOnly: true');
  const create = workflow.indexOf('name: Prepare the isolated row-delivery target');
  const suite = workflow.indexOf('name: Run the specs that need a deployed page');
  const cleanup = workflow.indexOf('name: Retire the isolated row-delivery target');
  expect(create).toBeGreaterThan(0);
  expect(create).toBeLessThan(suite);
  expect(cleanup).toBeGreaterThan(suite);
  expect(workflow.slice(create, suite)).toContain('GITHUB_ENV=/dev/null');
  const cleanupStep = workflow.slice(
    cleanup,
    workflow.indexOf('name: Retire interrupted assignment', cleanup)
  );
  expect(cleanupStep).toContain("steps.row_target.outcome != 'skipped'");
  expect(cleanupStep).toContain("needs.publication-gate.outputs.client_navigation != 'true'");
  expect(cleanupStep).toContain("needs.publication-gate.outputs.tournament_only != 'true'");
  expect(cleanupStep).not.toContain("steps.row_target.outcome == 'success'");
  expect(
    workflow.slice(cleanup, workflow.indexOf('name: Retire interrupted assignment', cleanup))
  ).toContain('if: always()');
});

it('saves the note with the page session and never opens a page the listing rule hides', () => {
  // Migration 20261230174418 hides certification players from the member page,
  // which kept this case red on every release until December 30.
  const browser = readFileSync('tests/e2e/production-row-channel-owners.spec.ts', 'utf8');
  expect(browser).not.toContain('/members/');
  expect(browser).not.toContain("'/rest/v1/rpc/ca_club_member_detail'");
  expect(browser.indexOf('observeMemberApiSession(page)')).toBeLessThan(
    browser.indexOf('await openLobby(page)')
  );
  const writer = readFileSync('tests/e2e/support/reservedMemberNote.ts', 'utf8');
  expect(writer).toContain('/rest/v1/rpc/ca_club_member_notes_update');
  expect(writer).toContain('headers: session.headers');
  expect(writer).toContain('expect(result.replayed).toBe(false)');
  expect(writer).not.toMatch(/SERVICE_ROLE|process\.env/);
});

it('uses the lobby readiness gate before inspecting the cash section on a cold load', () => {
  const browser = readFileSync('tests/e2e/production-row-channel-owners.spec.ts', 'utf8');
  const lobby = browser.slice(
    browser.indexOf('async function openLobby('),
    browser.indexOf('test(')
  );
  const prepared = lobby.indexOf('await prepareCashLobbyActions(page)');
  const opened = lobby.indexOf("await openLobbyGameSection(page, 'ALL')");
  const checked = lobby.indexOf('await expect(');
  expect(prepared).toBeGreaterThan(0);
  expect(opened).toBeGreaterThan(prepared);
  expect(checked).toBeGreaterThan(opened);
  expect(lobby).toContain("toHaveAttribute('aria-expanded', 'true')");
  expect(lobby).not.toContain('waitForTimeout');
});
