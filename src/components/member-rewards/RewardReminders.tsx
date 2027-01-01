/** @jsxImportSource ../../lib/rewardText */
import { useEffect, useRef, useState } from 'react';
import { enablePush, hasLocalSubscription } from '../../lib/pushClient';
import { hourCopy, rewardCall, type ReturnState } from './rewardCalls';

type Hours = { ready: number | null; streak: number | null };
const kinds = [
  ['ready', 'Remind Me My Reward Is Ready'],
  ['streak', 'Remind Me Before My Streak Ends'],
] as const;
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Chicago';

/** Off until the player picks an hour. One notice of each kind a day at most, taken down on check-in. */
export function RewardReminders({ member }: { member: string }) {
  const [hours, setHours] = useState<Hours>();
  const [paused, setPaused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const locked = useRef(false);
  const owner = useRef(member);
  useEffect(() => {
    let active = true;
    owner.current = member;
    setHours(undefined);
    rewardCall<ReturnState>('sp_reward_return_v1', 'status', {}, member)
      .then((state) => {
        if (!active) return;
        setHours({ ready: state.reminders.ready, streak: state.reminders.streak });
        setPaused(!state.switches.reminders);
      })
      .catch(() => {
        if (active) setMessage('Reminder Settings Are Unavailable. Open Settings Again To Retry.');
      });
    return () => {
      active = false;
    };
  }, [member]);
  async function save(next: Hours, asking: boolean) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setMessage('');
    // Asked on the tap itself, or iPhone will not show the permission question.
    const phone = asking ? enablePush().catch(() => ({ ok: false })) : null;
    try {
      const state = await rewardCall<ReturnState>(
        'sp_reward_return_v1',
        'remind',
        { ...next, tz: zone() },
        member
      );
      if (owner.current !== member) return;
      setHours({ ready: state.reminders.ready, streak: state.reminders.streak });
      const connected = phone ? (await phone).ok || (await hasLocalSubscription()) : true;
      setMessage(
        connected
          ? 'Reminders Saved.'
          : 'Saved. This Device Is Not Receiving Push Notices, So Look For Them In Your Notifications.'
      );
    } catch (cause) {
      setMessage((cause as Error).message);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  return (
    <fieldset className="rc-reminders" disabled={busy || !hours}>
      <legend>Push Reminders</legend>
      {kinds.map(([key, label]) => (
        <label key={key}>
          {label}{' '}
          <select
            value={hours?.[key] ?? -1}
            onChange={(e) => {
              const hour = Number(e.target.value);
              if (hours) void save({ ...hours, [key]: hour < 0 ? null : hour } as Hours, hour >= 0);
            }}
          >
            <option value={-1}>Off</option>
            {Array.from({ length: 24 }, (_, i) => (
              <option key={i} value={i}>
                {hourCopy(i)}
              </option>
            ))}
          </select>
        </label>
      ))}
      <p>
        Your Local Time. At Most One Of Each A Day, And None Once You Have Checked In.
        {paused && ' Reminders Are Paused For Everyone Right Now. Your Choice Is Kept.'}
      </p>
      <p role="status">{message}</p>
    </fieldset>
  );
}
