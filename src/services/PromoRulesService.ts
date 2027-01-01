/**
 * The promo rule numbers in force (fn_ca_promo_rules), for every page that prints one.
 * Until the database answers, a page shows the numbers in the published Terms, which
 * tests/january-15-is-paid-and-nothing-comes-back.law.test.ts holds to the database.
 */
import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { PROMO_CASHOUT_LIMIT_TIMES } from '../components/legal/promoPlayThroughTerms';

export interface PromoRules {
  /** Fees owed for each promo chip. */
  feeTimes: number;
  limitTimes: number;
  limitEndsAtDeposit: number;
  depositorAt: number;
  accountAgeDays: number;
  payoutDay: number;
  unplayedDays: number;
  idleWinningsDays: number;
}

export const PROMO_RULES_IN_TERMS: PromoRules = {
  feeTimes: 4,
  limitTimes: PROMO_CASHOUT_LIMIT_TIMES,
  limitEndsAtDeposit: 100,
  depositorAt: 25,
  accountAgeDays: 14,
  payoutDay: 15,
  unplayedDays: 7,
  idleWinningsDays: 30,
};

const COLUMNS: Record<keyof PromoRules, string> = {
  feeTimes: 'fee_times',
  limitTimes: 'limit_times',
  limitEndsAtDeposit: 'limit_ends_at_deposit',
  depositorAt: 'depositor_at',
  accountAgeDays: 'account_age_days',
  payoutDay: 'payout_day',
  unplayedDays: 'unplayed_days',
  idleWinningsDays: 'idle_winnings_days',
};

/** All of the rules or none of them: a half-read answer never mixes with the Terms. */
export function parsePromoRules(raw: unknown): PromoRules | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  const rules = {} as PromoRules;
  for (const key of Object.keys(COLUMNS) as (keyof PromoRules)[]) {
    const value = row[COLUMNS[key]];
    if (value === null || value === undefined || value === '') return null;
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0) return null;
    rules[key] = number;
  }
  return rules;
}

let inForce: PromoRules | null = null;

/** For a page that must not wait or ask: the last answer, or the Terms. */
export const promoRulesNow = (): PromoRules => inForce ?? PROMO_RULES_IN_TERMS;

export function usePromoRules(): PromoRules {
  const [rules, setRules] = useState(promoRulesNow);
  useEffect(() => {
    if (inForce) return;
    let current = true;
    void (async () => {
      try {
        const { data, error } = await supabase.rpc('fn_ca_promo_rules');
        const read = error ? null : parsePromoRules(data);
        if (!read) return;
        inForce = read;
        if (current) setRules(read);
      } catch {
        // Signed out or offline: the numbers in the Terms stay on the page.
      }
    })();
    return () => {
      current = false;
    };
  }, []);
  return rules;
}

/** 15 is "15th", 1 is "1st". */
export function dayOfMonth(day: number): string {
  const teen = day % 100 >= 11 && day % 100 <= 13;
  return `${day}${teen ? 'th' : (['th', 'st', 'nd', 'rd'][day % 10] ?? 'th')}`;
}
