import { supabase } from '../lib/supabase';

/**
 * May this account grant from the club's promo fund? The same rule as
 * fn_promo_disburse, which still decides: a club in a union spends the union's
 * fund, so only the union's owner may; a club on its own, its owner or
 * co-owner. Throws when it could not be read.
 */
export async function readPromoGrantRight(
  clubId: string,
  userId: string,
  memberRole: string
): Promise<boolean> {
  const { data: club, error } = await supabase
    .from('clubs')
    .select('owner_id, union_id')
    .eq('id', clubId)
    .maybeSingle();
  if (error) throw error;
  if (!club) throw new Error('Club not found');
  if (!club.union_id) return club.owner_id === userId || ['owner', 'co_owner'].includes(memberRole);
  const { data: union, error: unionError } = await supabase
    .from('unions')
    .select('owner_id')
    .eq('id', club.union_id)
    .maybeSingle();
  if (unionError) throw unionError;
  // A union this account cannot see is one it does not own: owners always can.
  return union?.owner_id === userId;
}
