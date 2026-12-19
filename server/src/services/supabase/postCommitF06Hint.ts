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

const STAGED_POST_COMMIT_F06_HINT_TTL_MS = 30_000;
const STAGED_POST_COMMIT_F06_HINT_CAP = 256;

const stagedPostCommitF06Hints = new Map<
  string,
  { readonly hint: PostCommitF06PermitHint; readonly expiresAt: number }
>();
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
  const now = Date.now();
  if (stagedPostCommitF06Hints.size >= STAGED_POST_COMMIT_F06_HINT_CAP) {
    for (const [id, entry] of stagedPostCommitF06Hints) {
      if (entry.expiresAt <= now) stagedPostCommitF06Hints.delete(id);
    }
    if (stagedPostCommitF06Hints.size >= STAGED_POST_COMMIT_F06_HINT_CAP) {
      const oldest = stagedPostCommitF06Hints.keys().next().value;
      if (oldest !== undefined) stagedPostCommitF06Hints.delete(oldest);
    }
  }
  stagedPostCommitF06Hints.set(handId, {
    hint,
    expiresAt: now + STAGED_POST_COMMIT_F06_HINT_TTL_MS,
  });
}

export function peekStagedPostCommitF06Hint(handId: string): PostCommitF06PermitHint | undefined {
  if (!handId || !combinedPostCommitF06RpcAvailable) return undefined;
  const entry = stagedPostCommitF06Hints.get(handId);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    stagedPostCommitF06Hints.delete(handId);
    return undefined;
  }
  return entry.hint;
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
