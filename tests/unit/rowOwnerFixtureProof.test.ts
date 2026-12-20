import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('delivers real rows from an isolated target and retires it on every outcome', () => {
  const browser = readFileSync('tests/e2e/production-row-channel-owners.spec.ts', 'utf8');
  const workflow = readFileSync('.github/workflows/post-deploy-e2e.yml', 'utf8');
  expect(browser).toContain('expect(target.id).not.toBe(ownerId)');
  expect(browser).toContain('body?.p_target_user_id === target.id');
  expect(browser).toContain("await nickname.press('Tab')");
  expect(browser).toContain('await saveNickname(originalNickname)');
  expect(browser).toContain('owner.updates > 0');
  expect(browser).toContain('.toBeGreaterThan(afterUnmount)');
  expect(browser).not.toContain('naturalTrafficOnly: true');
  const readiness = browser.slice(
    browser.indexOf('const editor ='),
    browser.indexOf('const originalNickname')
  );
  expect(readiness).toContain("'/rest/v1/rpc/ca_club_member_detail'");
  expect(readiness).toContain('body?.p_club_id !== CLUB_ID || body?.p_user_id !== target.id');
  expect(readiness).toContain('detailStatus = candidate.status()');
  expect(readiness).toContain(
    'return candidate.ok() || detailStatus === 401 || detailStatus === 403'
  );
  expect(readiness.indexOf('editor.waitForResponse')).toBeLessThan(
    readiness.indexOf('editor.goto')
  );
  expect(readiness).toContain('detail?.identity?.user_id === target.id');
  expect(readiness).toContain('detail?.capabilities?.can_view_notes');
  expect(readiness).toContain('detail?.capabilities?.can_edit_notes');
  expect(readiness.indexOf('can_edit_notes')).toBeLessThan(readiness.indexOf('toBeEditable'));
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

it('waits for target authority before testing the editor and records the editor on failure', () => {
  const browser = readFileSync('tests/e2e/production-row-channel-owners.spec.ts', 'utf8');
  const response = browser.indexOf('editor.waitForResponse');
  const navigation = browser.indexOf('editor.goto');
  const loaded = browser.indexOf('const detail = await response.json()');
  const editable = browser.indexOf('await expect(nickname).toBeEditable()');
  expect(response).toBeGreaterThan(0);
  expect(response).toBeLessThan(navigation);
  expect(navigation).toBeLessThan(loaded);
  expect(loaded).toBeLessThan(editable);
  expect(browser.slice(loaded, editable)).toContain('detail?.identity?.user_id');
  expect(browser.slice(loaded, editable)).toContain('detail?.capabilities?.can_edit_notes');
  expect(browser).toContain('row-owner-editor-readiness.json');
  expect(browser).toContain('pathname: new URL(editor.url()).pathname, detailStatus');
  expect(browser).toContain('await editor.close()');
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
