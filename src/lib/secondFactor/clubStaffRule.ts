/**
 * The owner's staff two-factor readiness read and club rule switch
 * (2026-12-11, migration 20261211234043), and how a refusal is told.
 * No React here; ClubStaffTwoFactorRule.tsx renders it.
 */
import { supabase } from '../supabase';

export interface StaffTwoFactorReadiness {
  staff_total: number;
  staff_enrolled: number;
  ready: boolean;
  enforce: boolean;
}

export interface RuleApi {
  read(clubId: string): Promise<StaffTwoFactorReadiness>;
  set(clubId: string, enforce: boolean): Promise<StaffTwoFactorReadiness>;
}

type RpcError = { message?: string; code?: string } | null;

function failure(error: RpcError): Error & { code?: string } {
  const e = new Error(error?.message || 'Request Failed') as Error & { code?: string };
  e.code = error?.code;
  return e;
}

function parseReadiness(data: unknown): StaffTwoFactorReadiness {
  if (!data || typeof data !== 'object') {
    throw failure({ message: 'Invalid Staff Two-Factor Readiness Payload' });
  }
  const r = data as Partial<StaffTwoFactorReadiness>;
  if (
    typeof r.staff_total !== 'number' ||
    typeof r.staff_enrolled !== 'number' ||
    typeof r.ready !== 'boolean' ||
    typeof r.enforce !== 'boolean'
  ) {
    throw failure({ message: 'Invalid Staff Two-Factor Readiness Payload' });
  }
  return r as StaffTwoFactorReadiness;
}

export const supabaseRuleApi: RuleApi = {
  async read(clubId) {
    const { data, error } = await supabase.rpc('fn_ca_club_staff_second_factor_readiness', {
      p_club_id: clubId,
    });
    if (error) throw failure(error);
    return parseReadiness(data);
  },
  async set(clubId, enforce) {
    const { data, error } = await supabase.rpc('fn_ca_set_club_staff_second_factor_rule', {
      p_club_id: clubId,
      p_enforce: enforce,
    });
    if (error) throw failure(error);
    return parseReadiness(data);
  },
};

/** What the owner is told when the switch is refused. Never a raw SQL message. */
export function refusalText(err: { message?: string; code?: string } | null | undefined): string {
  const msg = String(err?.message || '');
  const counted = msg.match(/STAFF_NOT_ALL_ENROLLED:\s*(\d+)\s+of\s+(\d+)/i);
  if (counted) {
    return `Only ${counted[1]} Of ${counted[2]} Staff Have Two-Factor. Every Owner, Co-Owner And Admin Must Turn It On First.`;
  }
  if (err?.code === '28000' || msg.startsWith('SESSION_REVOKED')) {
    return 'Your Session Has Ended. Sign In Again To Change This Rule.';
  }
  if (err?.code === 'P0428' || msg.startsWith('SECOND_FACTOR_REQUIRED')) {
    return 'Confirm Your Authenticator Code To Change This Rule.';
  }
  if (err?.code === '42501' || msg.startsWith('NOT_CLUB_OWNER')) {
    return 'Only The Club Owner Can Change This Rule.';
  }
  return 'The Staff Two-Factor Rule Could Not Be Changed. Try Again.';
}
