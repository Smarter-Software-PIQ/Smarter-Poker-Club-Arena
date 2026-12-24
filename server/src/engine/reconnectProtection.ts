/** Owner policy: identical across cash, MTT, Spins and every Sit & Go. */
export const RECONNECT_BASE_SECONDS = 30;
export const RECONNECT_VIP_MULTIPLIER = 1.5;

export interface ReconnectMembership {
  is_vip?: boolean | null;
  vip_tier?: string | null;
  vip_expires_at?: string | null;
  /**
   * Until when the entitlement answer (services/vipEntitlement.ts) gives this player VIP protection: the free
   * first week, a pass, or a membership. Epoch ms. Absent or past: only the membership columns decide.
   */
  entitled_until_ms?: number;
}

/** The membership columns alone: an expired VIP is not a VIP. */
export function membershipActive(member: ReconnectMembership, now = Date.now()): boolean {
  return (
    member.is_vip === true &&
    (member.vip_expires_at === null ||
      (typeof member.vip_expires_at === 'string' && Date.parse(member.vip_expires_at) > now))
  );
}

/** Server-read membership and entitlement only. Purchased time banks are not VIP membership. */
export function reconnectProtectionSeconds(member: ReconnectMembership, now = Date.now()): number {
  const active = membershipActive(member, now) || (member.entitled_until_ms ?? 0) > now;
  return RECONNECT_BASE_SECONDS * (active ? RECONNECT_VIP_MULTIPLIER : 1);
}
