/** @jsxImportSource ../../lib/rewardText */
import { notifyRewardAppearanceChanged } from './useRewardAppearance';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useUserStore } from '../../stores/useUserStore';
import { useWalletStore } from '../../stores/useWalletStore';
import { masterBus } from '../../core/MasterBus';
import {
  protectStreak,
  readCatalog,
  RewardRefusal,
  rewardsRpc,
  titleCopy,
  type Action,
  type Catalog,
  type Lane,
  type RewardProgram,
} from './memberRewards';
import { MemberRewardCard } from './MemberRewardCard';
import { rewardItemNames, useRewardLanguage } from '../../lib/rewardText/translate';
import './memberRewards.css';

export default function RewardGateway(props: {
  lane: Lane;
  children: ReactNode;
  wallet?: boolean;
  inline?: boolean;
  onClose?: () => void;
  initial?: RewardProgram;
}) {
  const member = useUserStore((state) => state.user?.id ?? null);
  return member ? (
    <SignedInRewardGateway key={member + props.lane} {...props} member={member} />
  ) : (
    props.children
  );
}

function SignedInRewardGateway({
  member,
  lane,
  children,
  wallet,
  inline,
  onClose,
  initial,
}: {
  member: string;
  lane: Lane;
  children: ReactNode;
  wallet?: boolean;
  inline?: boolean;
  onClose?: () => void;
  initial?: RewardProgram;
}) {
  /* A page wears the arena workspace. The entry dialog and the wallet's Earn panel keep their own. */
  useRewardLanguage();
  const arena = Boolean(inline) && !onClose && !wallet;
  const [program, setProgram] = useState<RewardProgram | null>(initial || null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const version = useRef(0);
  const writeLock = useRef(false);
  const observedProgram = useRef<RewardProgram | null>(initial || null);

  const recordProgram = useCallback(
    (next: RewardProgram, maySettle: boolean) => {
      const previous = observedProgram.current;
      observedProgram.current = next;
      setProgram(next);
      if (
        !maySettle ||
        next.program !== 'daily_v1' ||
        !next.claimed ||
        next.receipt?.date !== next.date ||
        !next.receipt.diamonds
      )
        return;
      const previousDay = previous?.program === 'daily_v1' && previous.date === next.date;
      if (previousDay && previous.receipt?.diamonds === next.receipt.diamonds) return;
      // A sync may settle a pending mission on the first visit. Refresh the wallet
      // in that case too, but only announce a credit after observing a transition.
      if (previousDay)
        masterBus.emit('BALANCE_UPDATED', {
          source: 'daily_reward_claim',
          userId: member,
        });
      void useWalletStore.getState().loadDiamonds(member, { force: true });
    },
    [member]
  );
  // This instance is keyed to one member; once it unmounts (sign-out or
  // account switch) a late claim response must not refresh anyone's wallet.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    let active = true;
    const count = version.current + 1;
    version.current = count;
    setError('');
    setBusy(true);
    void (async () => {
      try {
        const initialProgram = reload === 0 ? initial : undefined;
        const syncMissions = lane === 'missions' && !wallet;
        const next =
          initialProgram ?? (await rewardsRpc(member, lane, syncMissions ? 'sync' : 'status'));
        const art = next.program === 'daily_v1' ? await readCatalog() : null;
        if (active && count === version.current) {
          if (art) rewardItemNames(art.index);
          setCatalog(art);
          recordProgram(next, !initialProgram && syncMissions);
        }
      } catch (e) {
        if (active && count === version.current)
          setError(e instanceof Error ? e.message : 'Unable To Read Rewards');
      } finally {
        if (active && count === version.current) setBusy(false);
      }
    })();
    return () => {
      active = false;
      version.current = count + 1;
    };
  }, [member, lane, reload, initial, wallet, recordProgram]);
  useEffect(() => {
    if (program?.program !== 'daily_v1') return;
    const expires = Date.parse(program.resetAt);
    const refresh = () => {
      if (!writeLock.current && (document.visibilityState === 'visible' || !document.hidden))
        setReload((x) => x + 1);
    };
    const timer =
      Number.isFinite(expires) && expires > Date.now()
        ? window.setTimeout(refresh, Math.min(2147483647, expires - Date.now() + 500))
        : undefined;
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('online', refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('online', refresh);
    };
  }, [program]);
  const channel = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const bus = new BroadcastChannel('daily-rewards:' + member);
    channel.current = bus;
    bus.onmessage = () => {
      if (!writeLock.current) setReload((x) => x + 1);
    };
    return () => {
      channel.current = null;
      bus.close();
    };
  }, [member]);
  async function act(
    action: Action,
    args: { p_item?: string; p_objective?: number; p_answer?: string }
  ) {
    if (!program || program.program !== 'daily_v1' || writeLock.current || busy) return;
    const count = version.current;
    writeLock.current = true;
    setBusy(true);
    setError('');
    try {
      const next = await rewardsRpc(member, lane, action, {
        ...args,
        p_day: program.date,
      });
      if (mounted.current && count === version.current) {
        recordProgram(
          next,
          action === 'step' || action === 'claim' || action === 'answer' || action === 'sync'
        );
        channel.current?.postMessage('refresh');
        if (action === 'equip') notifyRewardAppearanceChanged(member);
      }
    } catch (e) {
      if (count === version.current)
        setError(e instanceof Error ? e.message : 'Could Not Verify The Result');
    } finally {
      writeLock.current = false;
      if (count === version.current) setBusy(false);
    }
  }
  // An answer that never arrived may still have bought the shield, so its request id is kept and the
  // next press asks about the same purchase. Any answer from the server ends that request.
  const shieldRequest = useRef<string | null>(null);
  async function protect() {
    if (!program || program.program !== 'daily_v1' || writeLock.current || busy) return;
    const count = version.current;
    writeLock.current = true;
    setBusy(true);
    setError('');
    shieldRequest.current ??= crypto.randomUUID();
    try {
      const next = await protectStreak(member, lane, shieldRequest.current);
      shieldRequest.current = null;
      channel.current?.postMessage('refresh');
      if (mounted.current) void useWalletStore.getState().loadDiamonds(member, { force: true });
      if (mounted.current && count === version.current) recordProgram(next, false);
    } catch (e) {
      if (e instanceof RewardRefusal) shieldRequest.current = null;
      if (count === version.current)
        setError(e instanceof Error ? e.message : 'Could Not Verify The Result');
    } finally {
      writeLock.current = false;
      if (count === version.current) setBusy(false);
    }
  }
  if (program?.program === 'legacy') return children;
  if (!program || !catalog)
    return (
      <section
        className={arena ? 'arena-workspace mr-arena mr-arena--state vip-rewards' : 'mr-panel'}
        aria-live="polite"
      >
        {error ? (
          <>
            <p>{titleCopy(error)}</p>
            <button onClick={() => setReload((x) => x + 1)}>Try Again</button>
          </>
        ) : (
          'Checking Your Rewards…'
        )}
        {onClose && <button onClick={onClose}>Close</button>}
      </section>
    );
  return (
    <MemberRewardCard
      key={program.date + program.lane}
      member={member}
      state={program}
      catalog={catalog}
      wallet={wallet}
      arena={arena}
      modal={!inline && Boolean(onClose)}
      onClose={onClose}
      error={titleCopy(error)}
      busy={busy}
      act={act}
      protect={protect}
      refresh={() => setReload((x) => x + 1)}
    />
  );
}
