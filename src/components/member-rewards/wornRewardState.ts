import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import type { Pilot } from './memberRewards';
import { monthlyItems } from './monthlySets';

/** Every worn cosmetic that is not table art, and the picture it is drawn with. */
export const wornArt: Record<string, { art: string; label: string }> = {
  'cosmetic-crownframe': { art: 'crownframe', label: 'Crown Frame' },
  'cosmetic-rivercrest': { art: 'rivercrest', label: 'River Crest Badge' },
  'cosmetic-profilepin': { art: 'profilepin', label: 'Finalist Profile Pin' },
  'cosmetic-positionpin': { art: 'positionpin', label: 'Position Compass Pin' },
  'cosmetic-replaycover': { art: 'replaycover', label: 'Final Table Replay' },
  'cosmetic-positioncover': { art: 'positioncover', label: 'Position Lab Replay' },
  ...Object.fromEntries(
    monthlyItems
      .filter((item) => item.slot !== 'deck')
      .map(({ id, art, label }) => [id, { art, label }])
  ),
};
/** Every frame shares crownframe.webp's opening, so one set of slices draws them all. */
export const frames: ReadonlySet<string> = new Set([
  'cosmetic-crownframe',
  ...monthlyItems.filter((item) => item.slot === 'frame').map((item) => item.id),
]);
export const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

/** What a player wears on their profile. A failed read draws a plain profile. */
export function useWornRewards(viewer?: string | null, target?: string | null) {
  const [worn, setWorn] = useState<{ key: string; items: string[] }>();
  const key = viewer + ':' + target;
  useEffect(() => {
    if (!viewer || !target || !uuid.test(viewer) || !uuid.test(target)) return;
    let active = true;
    const read = () => {
      void (async () => {
        try {
          const { data, error } = await supabase.rpc('sp_reward_worn_v1', { p_target: target });
          if (active) setWorn({ key, items: !error && Array.isArray(data) ? data : [] });
        } catch {
          if (active) setWorn(undefined);
        }
      })();
    };
    read();
    window.addEventListener('daily-reward-appearance', read);
    return () => {
      active = false;
      window.removeEventListener('daily-reward-appearance', read);
    };
  }, [viewer, target, key]);
  return worn?.key === key ? worn.items.filter((id) => wornArt[id]) : [];
}
/** Percent of players holding each trophy, or null while unknown. */
export function useTrophyRarity(enabled: boolean) {
  const [rarity, setRarity] = useState<Record<string, number> | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void (async () => {
      try {
        const { data, error } = await supabase.rpc('sp_reward_trophy_rarity_v1');
        if (active && !error && data && typeof data === 'object') setRarity(data);
      } catch {
        // The trophy still opens without its figure.
      }
    })();
    return () => {
      active = false;
    };
  }, [enabled]);
  return rarity;
}

/** Whole reward dates since the last check-in, while today's is still unclaimed. */
export function daysAway(state: Pick<Pilot, 'date' | 'claimed' | 'history'>) {
  const dates = (state.history ?? []).map((row) => row.date).sort();
  const last = dates[dates.length - 1];
  if (state.claimed || !last) return 0;
  return Math.round((Date.parse(state.date) - Date.parse(last)) / 86400000);
}
