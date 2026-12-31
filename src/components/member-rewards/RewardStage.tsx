/** @jsxImportSource ../../lib/rewardText */
import { assetRoot } from './memberRewards';
import './RewardStage.css';

/** A reward, large and lit on a poker table. World Hub's RewardPop draws the same scene. */
export function RewardStage({ art }: { art: string }) {
  // The small pictures beside this folder are cut to the sizes tables and portraits wear.
  const src = assetRoot + 'hd/' + art + '.webp';
  return (
    <div className="reward-stage" aria-hidden="true">
      <span className="reward-stage__rays" />
      <span className="reward-stage__halo" />
      <img className="reward-stage__mirror" src={src} alt="" />
      <span className="reward-stage__object">
        <img src={src} alt="" />
      </span>
      <i />
      <i />
      <i />
    </div>
  );
}
