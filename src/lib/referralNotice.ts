// A promo grant can replace the standalone bonus notice. Its payload carries
// the club and milestone but no campaign id, so re-read that club on receipt.
export function referralNoticeClub(row: Record<string, unknown> | null): string | undefined {
  const data = row?.data as Record<string, unknown> | undefined;
  if (typeof data?.club_id !== 'string') return;
  if (
    (row?.type === 'promo_play_through' && data.milestone === 'received') ||
    data.source === 'midway_referral' ||
    row?.type === 'referral_verified_unlocked' ||
    row?.type === 'referral_phone_unverified' ||
    row?.type === 'referral_email_unverified'
  )
    return data.club_id;
}
