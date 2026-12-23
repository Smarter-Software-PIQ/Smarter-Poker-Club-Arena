/**
 * WHAT THE SIGNED-IN PLAYER MAY USE, ASKED IN ONE PLACE (2026-12-23).
 *
 * public.fn_my_vip_entitlement() is the server's answer to "is this player
 * Lifetime, VIP, on the free first week, on a pass, or none of these", with
 * when it ends, what it includes and what is left of each allowance. Every
 * VIP-gated table feature on the server decides from the same function, so a
 * screen that asks here agrees with the charge. The function takes no
 * argument: it can only describe the caller.
 *
 * MEMBERSHIP IS A DIFFERENT QUESTION. "Is this person a VIP member" (a badge,
 * a leaderboard row, another player's card) is utils/vipStatus over their
 * profile row. A free week and a pass open features and are not membership.
 *
 * THREE ANSWERS, AND THEY STAY THREE. Included, not included, and unknown. A
 * read that failed is unknown: it throws here, and useVIPStatus reports
 * `known: false`. Unknown grants nothing and sells nothing.
 *
 * AN ANSWER ENDS WHEN IT SAYS IT DOES. `vipEntitlementNow` drops a held answer
 * at its own end time, so an expired VIP is not a VIP even with the tab open.
 */
import { supabase } from '../lib/supabase';

export type VipEntitlementState = 'lifetime' | 'vip' | 'trial' | 'pass' | 'none';
export type VipMeteredFeature = 'rabbit_hunt' | 'time_bank_seconds' | 'throwable';
/** The keys of public.fn_vip_entitlement_features that a screen asks about. */
export type VipFeatureKey =
  | VipMeteredFeature
  | 'auto_time_bank'
  | 'all_in_squeeze'
  | 'offline_protection'
  | 'show_stack_bb'
  | 'player_hud'
  | 'premium_table_assets';

export interface VipAllowance {
  unlimited: boolean;
  allowance: number;
  used: number;
  remaining: number;
}

export interface VipEntitlement {
  state: VipEntitlementState;
  /** A paid or Lifetime membership. False on the free week and on a pass. */
  isMember: boolean;
  /** Epoch ms; null when it does not end. */
  endsAt: number | null;
  features: Readonly<Record<string, boolean>>;
  allowances: Readonly<Partial<Record<VipMeteredFeature, VipAllowance>>>;
}

const NOT_INCLUDED: VipEntitlement = {
  state: 'none',
  isMember: false,
  endsAt: null,
  features: {},
  allowances: {},
};
const STATES: readonly string[] = ['lifetime', 'vip', 'trial', 'pass', 'none'];
/** Callers that ask together share one answer; a later ask reads again. */
const SHARE_MS = 2_000;

const held = new Map<string, { entitlement: VipEntitlement; at: number }>();
const reading = new Map<string, Promise<VipEntitlement>>();
const latestAsk = new Map<string, number>();

const count = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** The server's document, or null when it is not one this module can read. */
export function parseVipEntitlement(raw: unknown, userId: string): VipEntitlement | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  if (row.user_id !== userId || !STATES.includes(String(row.state))) return null;
  if (!row.features || typeof row.features !== 'object') return null;
  const endsAt = row.ends_at == null ? null : Date.parse(String(row.ends_at));
  if (endsAt !== null && !Number.isFinite(endsAt)) return null;
  const allowances: Partial<Record<VipMeteredFeature, VipAllowance>> = {};
  for (const [feature, value] of Object.entries(row.allowances ?? {})) {
    const a = value as Record<string, unknown>;
    allowances[feature as VipMeteredFeature] = {
      unlimited: a.unlimited === true,
      allowance: count(a.allowance),
      used: count(a.used),
      remaining: count(a.remaining),
    };
  }
  return {
    state: row.state as VipEntitlementState,
    isMember: row.is_vip === true,
    endsAt,
    features: row.features as Record<string, boolean>,
    allowances,
  };
}

/** The same answer at this moment: past its end it includes nothing. */
export function vipEntitlementNow(entitlement: VipEntitlement, now = Date.now()): VipEntitlement {
  return entitlement.endsAt !== null && now >= entitlement.endsAt ? NOT_INCLUDED : entitlement;
}

export function vipIncludes(entitlement: VipEntitlement | null, feature: VipFeatureKey): boolean {
  return entitlement !== null && vipEntitlementNow(entitlement).features[feature] === true;
}

/** The last answer this tab was given about this player, or null. Never a guess. */
export function heldVipEntitlement(userId: string | null | undefined): VipEntitlement | null {
  const entry = userId ? held.get(userId) : undefined;
  return entry ? vipEntitlementNow(entry.entitlement) : null;
}

/** Throws when the server did not answer about this player: unknown is not "none". */
export async function readVipEntitlement(
  userId: string,
  options: { fresh?: boolean } = {}
): Promise<VipEntitlement> {
  const entry = held.get(userId);
  if (!options.fresh && entry && Date.now() - entry.at < SHARE_MS)
    return vipEntitlementNow(entry.entitlement);
  const current = reading.get(userId);
  if (current && !options.fresh) return current;

  const turn = (latestAsk.get(userId) ?? 0) + 1;
  latestAsk.set(userId, turn);
  const request = (async () => {
    const { data, error } = await supabase.rpc('fn_my_vip_entitlement');
    if (error) throw new Error(`VIP entitlement unreadable: ${error.message || 'query failed'}`);
    const entitlement = parseVipEntitlement(data, userId);
    if (!entitlement) throw new Error('VIP entitlement unreadable: unexpected answer');
    // A slower, older read never replaces a newer one.
    if (latestAsk.get(userId) === turn) held.set(userId, { entitlement, at: Date.now() });
    return vipEntitlementNow(entitlement);
  })();
  reading.set(userId, request);
  try {
    return await request;
  } finally {
    if (reading.get(userId) === request) reading.delete(userId);
  }
}

/** Test seam: forget every held answer. */
export function __resetVipEntitlement(): void {
  held.clear();
  reading.clear();
  latestAsk.clear();
}
