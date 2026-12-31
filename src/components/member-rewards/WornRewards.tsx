/** @jsxImportSource ../../lib/rewardText */
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { assetRoot, rewardsRpc, type Lane } from './memberRewards';
import { FRAME, uuid, wornArt } from './wornRewardState';
import { useRewardLanguage } from '../../lib/rewardText/translate';
import './WornRewards.css';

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
      style={{ '--portrait': size + 'px' } as CSSProperties}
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
  useRewardLanguage();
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
