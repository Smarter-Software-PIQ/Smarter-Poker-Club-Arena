/**
 * What the Daily Missions page shows for a claim-all receipt.
 *
 * Rewards are paid oldest first until the day's activity cap is reached. When a
 * reward too large for the day comes first it takes all the room: diamonds are
 * paid, but no reward is finished, so the page shows a notice with the amount
 * instead of the settlement dialog (2026-12-24, Post-Deploy E2E 51669300999).
 */
export type ClaimAllAnswer = { shows: 'dialog' } | { shows: 'notice'; text: string };

export function claimAllAnswer(receipt: {
  claimedIds: readonly string[];
  diamondsCredited: number;
}): ClaimAllAnswer {
  if (receipt.claimedIds.length > 0) return { shows: 'dialog' };
  return {
    shows: 'notice',
    text: `${receipt.diamondsCredited.toLocaleString('en-US')} Diamonds Paid. Activity Limit Reached, So The Rest Stays In Your Vault`,
  };
}
