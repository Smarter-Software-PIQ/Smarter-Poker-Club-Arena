import { useEffect, useState, type ReactNode } from 'react';
import { supabase } from '../../lib/supabase';
import { assetRoot, rewardsRpc, type Lane } from './memberRewards';
import './WornRewards.css';

/** Every worn cosmetic that is not table art, and the picture it is drawn with. */
export const wornArt: Record<string, { art: string; label: string }> = {
  'cosmetic-crownframe': { art: 'crownframe', label: 'Crown Frame' },
  'cosmetic-rivercrest': { art: 'rivercrest', label: 'River Crest Badge' },
  'cosmetic-profilepin': { art: 'profilepin', label: 'Finalist Profile Pin' },
  'cosmetic-positionpin': { art: 'positionpin', label: 'Position Compass Pin' },
  'cosmetic-replaycover': { art: 'replaycover', label: 'Final Table Replay' },
  'cosmetic-positioncover': { art: 'positioncover', label: 'Position Lab Replay' },
};
const FRAME = 'cosmetic-crownframe';
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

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
export function RewardPortrait({
  worn,
  size,
  children,
}: {
  worn: string[];
  size: number;
  children: ReactNode;
}) {
  if (!worn.includes(FRAME)) return children;
  return (
    <div
      className="reward-portrait"
      data-frame="crown"
      data-size={size}
      style={{ '--portrait': size + 'px' } as React.CSSProperties}
    >
      {children}
      <span
        className="reward-portrait__frame"
        role="img"
        aria-label="Crown Frame"
        style={{ borderImageSource: `url("${assetRoot}${wornArt[FRAME].art}.webp")` }}
      />
    </div>
  );
}
export function WornBadges({ worn }: { worn: string[] }) {
  const badges = worn.filter((id) => id !== FRAME);
  if (!badges.length) return null;
  return (
    <span className="reward-worn">
      {badges.map((id) => (
        <img
          key={id}
          src={assetRoot + wornArt[id].art + '.webp'}
          alt={wornArt[id].label}
          title={wornArt[id].label}
        />
      ))}
    </span>
  );
}
export function ReplayCover({ item }: { item?: string }) {
  const cover = item ? wornArt[item] : undefined;
  return cover ? (
    <div className="reward-cover">
      <img src={assetRoot + cover.art + '.webp'} alt="" />
      {cover.label}
    </div>
  ) : null;
}
/** One status read per lane. An unknown state says nothing and keeps the usual line. */
export function RewardReady({
  member,
  lane,
  children,
}: {
  member?: string | null;
  lane: Lane;
  children: ReactNode;
}) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(false);
    if (!member || !uuid.test(member)) return;
    let active = true;
    void rewardsRpc(member, lane)
      .then((state) => {
        if (active && state.program === 'daily_v1')
          setReady(!state.claimed && state.eligible !== false);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [member, lane]);
  return ready ? (
    <strong>{lane === 'missions' ? 'Missions Waiting' : 'Reward Ready To Claim'}</strong>
  ) : (
    children
  );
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
