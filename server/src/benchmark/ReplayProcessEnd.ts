/**
 * A REPLAY ENDS ITS OWN PROCESS (2026-12-11).
 *
 * The replay scripts load engine modules, and one of them keeps a live
 * module-level handle: the ChannelHub singleton starts its 30 second lobby
 * interval when hub/ChannelHub is imported (the replays reach it through
 * ReplayBountyAsOf -> services/TournamentBrainContext). That interval is ref'd
 * on purpose (services/horseCorrectiveReview/kernelCliLifecycle.test.ts pins
 * that a helper import leaves it so), which means a finite script has to close
 * it itself, as scripts/gtoV31Evaluate.ts and the feature-ablation scripts do.
 *
 * scripts/horse-memory-replay.ts and scripts/audited-node-option-replay.ts did
 * not: they wrote every line, printed "done" and then idled for ever, and every
 * job that used them killed the process by hand. They now call this once their
 * output stream has been flushed. Nothing is forced: the process exits because
 * nothing holds it open, so a write still in flight completes first.
 */
export async function releaseReplayProcess(): Promise<void> {
  const { channelHub } = await import('../hub/ChannelHub.js');
  channelHub.close();
}
