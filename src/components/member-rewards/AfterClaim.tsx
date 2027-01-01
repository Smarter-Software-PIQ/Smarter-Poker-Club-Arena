/** @jsxImportSource ../../lib/rewardText */
import type { Award, Pilot } from './memberRewards';
import { useDiamondGoal } from './diamondGoal';
import { canWear } from './wornRewardState';

/** What a player can do with today's reward: wear it, and what the Diamonds are building to. */
export function AfterClaim({
  member,
  state,
  earned,
  busy,
  wear,
}: {
  member: string;
  state: Pilot;
  earned: Award[];
  busy: boolean;
  wear: (id: string) => void;
}) {
  const goal = useDiamondGoal(member, state.date);
  const now = Date.now();
  const item = earned.find((row) => {
    if (!canWear(row.id)) return false;
    const trial = state.entitlements?.find((entry) => entry.item === row.id);
    const ends = trial?.expiresAt ?? (trial?.equippedAt ? null : trial?.activateBy);
    return Boolean(trial || state.owned.includes(row.id)) && !(ends && Date.parse(ends) <= now);
  });
  const trial = item && state.entitlements?.find((entry) => entry.item === item.id);
  const wearing =
    item &&
    state.equipped?.some(
      (entry) => entry.item === item.id && (!entry.expiresAt || Date.parse(entry.expiresAt) > now)
    );
  return (
    <>
      {item &&
        (wearing ? (
          <p role="status">Now Wearing {item.label}</p>
        ) : (
          <>
            <button
              type="button"
              className="mr-cta"
              disabled={busy}
              aria-label={'Wear It Now, ' + item.label}
              onClick={() => wear(item.id)}
            >
              {busy ? 'Checking…' : 'Wear It Now'}
            </button>
            {trial?.activateBy && !trial.equippedAt && (
              <p className="mr-caption">Your Trial Starts When You Wear It.</p>
            )}
          </>
        ))}
      {goal && <p className="mr-caption">{goal}</p>}
    </>
  );
}
