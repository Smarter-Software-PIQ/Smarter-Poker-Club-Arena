import { supabase } from '../lib/supabase';
import { parsePromoRules } from './PromoRulesService';
import { runWithRequestDeadline } from '../utils/requestDeadline';

const day = 86_400_000;
const chicago = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
});

// Payout windows follow Chicago calendar dates, including the entire payout day.
// Account age instead starts at the exact signup instant, never club join or grant expiry.
export function memberPromoTiming(created: string, age: number, payout: number, now: number) {
  const signup = Date.parse(created);
  if (
    !Number.isFinite(signup) ||
    !Number.isInteger(age) ||
    age < 0 ||
    !Number.isInteger(payout) ||
    payout < 1 ||
    payout > 31
  )
    return null;
  const eligible = Math.max(now, signup + age * day);
  const parts = (ms: number) => chicago.format(ms).split('/').map(Number);
  const [month, date, year] = parts(eligible);
  const [m, d, y] = parts(now);
  const opens = Date.UTC(year, month - 1 + Number(date > payout), payout);
  return {
    ageDays: Math.ceil((eligible - now) / day),
    payoutDays: (opens - Date.UTC(y, m - 1, d)) / day,
    payoutDate: new Date(opens).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    }),
  };
}

export async function readMemberPromoTiming(userId: string, signal: AbortSignal) {
  return runWithRequestDeadline(
    async (request) => {
      const [profile, policy] = await Promise.all([
        supabase
          .from('profiles')
          .select('created_at')
          .eq('id', userId)
          .abortSignal(request)
          .maybeSingle(),
        supabase.rpc('fn_ca_promo_rules').abortSignal(request),
      ]);
      const rules = parsePromoRules(policy.data);
      if (profile.error || policy.error || !rules || !profile.data?.created_at) return null;
      return memberPromoTiming(
        profile.data.created_at,
        rules.accountAgeDays,
        rules.payoutDay,
        Date.now()
      );
    },
    { signal }
  );
}
