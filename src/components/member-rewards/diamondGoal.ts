import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { readVipEntitlement } from '../../services/vipEntitlement';
import { useWalletStore } from '../../stores/useWalletStore';
import { CARD_BACK_CATALOG, hasPurchasedCardBack } from '../table/CardImage';
import { diamondsCopy } from './memberRewards';
import { uuid } from './wornRewardState';

const FRESH_MS = 60_000;

/** One line about the cheapest card back this player does not hold, at the server's price. */
export function goalLine(
  balance: number,
  prices: { feature: string; diamond_cost: number }[],
  owned: string[]
): string | null {
  const next = CARD_BACK_CATALOG.filter(
    (design) => design.tier !== 'standard' && !hasPurchasedCardBack(design.id, owned)
  )
    .map((design) => ({
      name: design.name,
      price: Number(prices.find((row) => row.feature === 'card_back_' + design.id)?.diamond_cost),
    }))
    .filter((design) => Number.isInteger(design.price) && design.price > 0)
    .sort((a, b) => a.price - b.price)[0];
  if (!next || !Number.isInteger(balance) || balance < 0) return null;
  return balance >= next.price
    ? 'You Have Enough For The ' + next.name + ' Card Back · ' + diamondsCopy(next.price)
    : 'You Are ' +
        diamondsCopy(next.price - balance) +
        ' Away From The ' +
        next.name +
        ' Card Back';
}
async function readGoal(member: string): Promise<string | null> {
  const wallet = useWalletStore.getState();
  const [vip, prices, bought, unlocked] = await Promise.all([
    readVipEntitlement(member),
    supabase.from('feature_pricing').select('feature, diamond_cost').like('feature', 'card_back_%'),
    supabase
      .from('feature_purchases')
      .select('feature')
      .eq('user_id', member)
      .like('feature', 'card_back_%'),
    supabase
      .from('theme_asset_unlocks')
      .select('asset_id')
      .eq('user_id', member)
      .eq('category', 'cards_id'),
    wallet.loadDiamonds(member),
  ]);
  // VIP already includes every card back, so there is nothing to save for.
  if (vip.isMember || prices.error || bought.error || unlocked.error) return null;
  const now = useWalletStore.getState();
  // A failed balance read keeps the last figure, which may be from before the claim.
  if (now._diamondsUserId !== member || Date.now() - now._diamondsAt > FRESH_MS) return null;
  return goalLine(now.diamonds, prices.data ?? [], [
    ...(bought.data ?? []).map((row) => row.feature.replace('card_back_', '')),
    ...(unlocked.data ?? []).map((row) => row.asset_id),
  ]);
}
/** Null until every figure is confirmed, and when any of them could not be read. */
export function useDiamondGoal(member: string, claim: string): string | null {
  const [goal, setGoal] = useState<{ key: string; line: string | null }>();
  const key = member + ':' + claim;
  useEffect(() => {
    if (!uuid.test(member)) return;
    let active = true;
    void readGoal(member)
      .then((line) => {
        if (active) setGoal({ key, line });
      })
      .catch(() => {
        if (active) setGoal(undefined);
      });
    return () => {
      active = false;
    };
  }, [member, key]);
  return goal?.key === key ? goal.line : null;
}
