/**
 * LAW (MULTI-DAY-DESIGN.md sections 5 and 7, 2026-12-17): a multi-day bag
 * refusal the engine holds for a fix is written down once as a durable
 * `blocked` stage (fn_record_stage_block, 20261217215729), never kept only in
 * the manager's memory, and the next owner of the event reopens it through the
 * receipted door (fn_reopen_blocked_stage) before any table can deal. The
 * event's operators see the held day as Needs Attention on the
 * table-management board.
 *
 * The behaviour itself is executed by
 * server/src/tournament/MultiDayStageLifecycle.test.ts ("a blocked day is
 * asked again by its next owner") and tests/components/StageAttentionNotice.test.tsx;
 * this file pins the wiring so a refactor cannot quietly return the hold to
 * memory only, record a block for an answer that is not one, or drop the
 * operator surface.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const MANAGER = read('server/src/tournament/TournamentManagerBase.ts');
const STAGES = read('server/src/tournament/multiDayStages.ts');

/** The source of one method, from its declaration to the next `private`/`protected` member. */
function method(source: string, signature: string): string {
  const start = source.indexOf(signature);
  if (start < 0) throw new Error(signature + ' is missing');
  const rest = source.slice(start + signature.length);
  const next = rest.search(/\n {2}(private|protected|public|async|static) /);
  return source.slice(start, start + signature.length + (next < 0 ? rest.length : next));
}

describe('a held stage bag is written down and shown to operators', () => {
  it('the engine knows the blocked state and treats it as the day that is ending', () => {
    expect(STAGES).toMatch(/STAGE_STATES = new Set\(\[[^\]]*'blocked'/);
    expect(method(STAGES, 'export function runningStage(')).toMatch(
      /stage\.state === 'day_ending' \|\| stage\.state === 'blocked'/
    );
    expect(method(STAGES, 'export function stageEndingAtLevel(')).toMatch(/stage\.state === 'blocked'\) return null/);
  });

  it('the block and the reopen go only through their lease-fenced database doors', () => {
    expect(method(STAGES, 'export function recordStageBlock(')).toMatch(/callStageRpc\('fn_record_stage_block'/);
    expect(method(STAGES, 'export function reopenBlockedStage(')).toMatch(/callStageRpc\('fn_reopen_blocked_stage'/);
    expect(method(STAGES, 'export function recordStageBlock(')).toMatch(/p_lease_generation: leaseGeneration/);
    expect(method(STAGES, 'export function reopenBlockedStage(')).toMatch(/p_lease_generation: leaseGeneration/);
  });

  it('a hold for a fix is written down; an answer that is not a block records nothing', () => {
    const attempt = method(MANAGER, 'private async attemptStageBag(');
    // Exactly one write in the bag attempt: the generic fall-through, after
    // every early return (ok, unknown, frozen, lease lost, redrive, decided).
    expect(attempt.match(/recordStageBlockOnce\(/g)).toHaveLength(1);
    const fallThrough = attempt.slice(attempt.lastIndexOf('this.stageBagHeldReason = outcome.kind'));
    expect(fallThrough).toMatch(/this\.recordStageBlockOnce\(stageNo, this\.stageBagHeldReason, stageRefusalFacts\(outcome\)\)/);
    for (const early of ["case 'platform_frozen':", "case 'lease_lost':", "case 'field_decided':", "outcome.kind === 'unknown'"]) {
      const at = attempt.indexOf(early);
      expect(at, early).toBeGreaterThan(-1);
      expect(at, early).toBeLessThan(attempt.indexOf('recordStageBlockOnce('));
    }
    const redrive = method(MANAGER, 'private redriveStageBag(');
    expect(redrive).toMatch(/this\.stageBagRedrives > budget\)[\s\S]*?this\.recordStageBlockOnce\(stageNo, reason,[\s\S]*?return;/);
  });

  it('the next owner re-arms the pause for a blocked day and reopens it before dealing', () => {
    expect(method(MANAGER, 'private rearmStageEndPauseFromPlan(')).toMatch(/stage\.state !== 'blocked'/);
    expect(MANAGER).toMatch(
      /this\.rearmStageEndPauseFromPlan\(\);\s*\n\s*await this\.reopenBlockedStageForThisOwner\(lifecycle\);\s*\n\s*this\.assertLifecycleCurrent\(lifecycle\);/
    );
    const reopen = method(MANAGER, 'private async reopenBlockedStageForThisOwner(');
    expect(reopen).toMatch(/reopenBlockedStage\(this\.tournamentId, generation, stage\.stageNo\)/);
    expect(reopen).toMatch(/outcome\.reason === 'lease_lost'\) \{\s*\n\s*this\.standDownForDatabaseFence\(\);/);
    expect(reopen).toMatch(/this\.stageBagHeldReason = 'blocked';\s*\n\s*this\.reportStageRefusal\('reopen'/);
  });

  it('the operators see the held day on the table-management board', () => {
    const service = read('src/services/TournamentStageService.ts');
    expect(service).toMatch(/\.rpc\('fn_operator_stage_attention', \{ p_tournament_id: tournamentId \}\)/);
    const notice = read('src/components/tournament/StageAttentionNotice.tsx');
    expect(notice).toMatch(/Needs Attention/);
    expect(notice).toMatch(/read\.status === 'ok' && read\.attention\.needsAttention/);
    const page = read('src/pages/GameManagementPage.tsx');
    expect(page).toMatch(/<StageAttentionNotice tournamentId=\{game\.id\} status=\{game\.status\} \/>/);
  });
});
