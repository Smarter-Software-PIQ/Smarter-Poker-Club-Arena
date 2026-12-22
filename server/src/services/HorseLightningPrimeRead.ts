/**
 * The process's once-a-minute read of fn_lightning_prime_time_targets for the
 * Horse session rotator's Lightning hand-off (HorseLightningHandoff). Kept out
 * of HorseSessionRotator.ts, whose only database decision call is the PLO
 * demand read (HorseSeatChange.test.ts). The fleet keeps its own read beside
 * its targets; both parse the same rows with parseLightningPrimeRules.
 */
import { supabase } from './supabase.js';
import { LightningPrimeRuleRead } from './HorseLightningHandoff.js';
import { readLightningPrimeRulesCoalesced } from './lightningPrimeTargetsCache.js';

export const lightningPrimeRuleRead = new LightningPrimeRuleRead(
  () => supabase.rpc('fn_lightning_prime_time_targets'),
  Date.now,
  (rpc, now) => readLightningPrimeRulesCoalesced(supabase, rpc, now)
);
