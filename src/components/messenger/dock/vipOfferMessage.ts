/** The message the nudge sent (World Hub src/lib/promoCampaigns/vipSignupNudge.mjs). */
type DockMessage = {
  is_deleted?: boolean | null;
  media_metadata?: { welcome_kind?: string } | null;
  metadata?: { welcome_kind?: string } | null;
} | null;

export function isVipOfferMessage(message: DockMessage): boolean {
  return (
    !message?.is_deleted &&
    (message?.media_metadata || message?.metadata)?.welcome_kind === 'vip_signup_20m'
  );
}
