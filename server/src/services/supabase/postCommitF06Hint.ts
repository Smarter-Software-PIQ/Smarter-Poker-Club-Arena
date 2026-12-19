/**
 * Process-local F06 permit hint staging for single-round-trip post-commit +
 * F06 accepted-hand finish (`fn_ca_hand_post_commit_with_f06_receipt`).
 *
 * Kept in its own dependency-free module so unit tests that partially mock
 * `handProjection.js` (`vi.mock(..., () => ({ processHandPostCommitObligations }))`)
 * never drop the staging entrypoint called by `ServerTableEngineBase`.
 */
export interface PostCommitF06PermitHint {
  readonly tournamentId: string;
  readonly leaseGeneration: string;
  readonly permitId: string;
  readonly onReceipt: (receipt: unknown) => void;
}

const stagedPostCommitF06Hints = new Map<string, PostCommitF06PermitHint>();
let combinedPostCommitF06RpcAvailable = true;

export function stagePostCommitF06PermitHint(
  handId: string,
  hint: PostCommitF06PermitHint | null
): void {
  if (!handId) return;
  if (!hint) {
    stagedPostCommitF06Hints.delete(handId);
    return;
  }
  stagedPostCommitF06Hints.set(handId, hint);
}

export function peekStagedPostCommitF06Hint(handId: string): PostCommitF06PermitHint | undefined {
  if (!handId || !combinedPostCommitF06RpcAvailable) return undefined;
  return stagedPostCommitF06Hints.get(handId);
}

export function clearStagedPostCommitF06Hint(handId: string): void {
  stagedPostCommitF06Hints.delete(handId);
}

export function markCombinedPostCommitF06RpcUnavailable(): void {
  combinedPostCommitF06RpcAvailable = false;
}

export function resetCombinedPostCommitF06SupportForTest(): void {
  combinedPostCommitF06RpcAvailable = true;
  stagedPostCommitF06Hints.clear();
}
