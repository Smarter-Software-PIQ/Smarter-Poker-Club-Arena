import { Link } from 'react-router-dom';
import { useCallback, useEffect, useRef, useState } from 'react';
import { masterBus } from '../core/MasterBus';
import { supabase } from '../lib/supabase';
import { hasLocalSession } from '../lib/authUtils';
import { reportDeviceSighting } from '../lib/deviceSighting';
import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';
import { ArenaReadings, ArenaRow, ArenaState, type ArenaReading } from '../components/ops/ArenaOps';
import SignupBonusReview from '../components/ops/SignupBonusReview';
import { exactChips } from '../utils/format';
import { sumChips } from '../utils/cashierAmount';
import {
  BANKROLL_CHALLENGE,
  BANKROLL_CHALLENGE_ENDED_REASON,
  BANKROLL_CHALLENGE_RULES,
  KINGFISH_SIGNUP_BONUS_RULES,
  KINGFISH_SIGNUP_BONUS_STATE,
  SIGNUP_BONUS_HELD_SIGNAL,
} from '../config/bankrollChallengeRules';
import { FREE_SIGNUP_CHIPS_LAST_DAY } from '../config/freeSignupChips';
import './BankrollChallengePage.css';
import '../styles/vipRewards.css';
import { vipUsd } from '../lib/arenaDisplay/vipUsd';

/**
 * THE 25 TO 1K BANKROLL CHALLENGE (Dan, 2026-12-02): the official rules and
 * the signed-in player's own progress. The page requests entry and status; the database decides every outcome.
 */
interface Entry {
  mode:
    | 'activate'
    | 'surrender'
    | 'deposit'
    | 'deposit_required'
    | 'blocked'
    | 'entered'
    | 'changed';
  club_id: string;
  club_name: string;
  balance: number;
  seq: string;
  message?: string;
}

function EntryActions({ entry, refresh }: { entry: Entry; refresh: () => Promise<void> }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const pending = useRef(false);
  const act = async () => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setNotice('');
    try {
      const { data, error } = await supabase.rpc('fn_bankroll_challenge_entry', {
        p_action: entry.mode,
        p_club: entry.club_id,
        p_balance: entry.balance,
        p_seq: entry.seq,
      });
      if (error || !data) throw error;
      const result = data as Entry;
      if (result.mode === 'deposit_required') {
        masterBus.emit('BALANCE_UPDATED', { source: 'bankroll_challenge_surrender' });
      }
      if (result.message) {
        setNotice(result.message);
        setConfirming(false);
      } else await refresh();
    } catch {
      setNotice('We Could Not Confirm The Result. Refresh Your Status Before Trying Again.');
      setConfirming(false);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const check = (
    <button type="button" onClick={() => void refresh()}>
      Refresh Status
    </button>
  );
  const amount = exactChips(entry.balance ?? 0);
  const deposit = entry.mode === 'deposit' || entry.mode === 'deposit_required';
  return (
    <div className="arena-switch arena-ops-keys bankroll-entry" aria-live="polite">
      {notice || entry.message ? (
        <>
          <p>{notice || entry.message}</p>
          {check}
        </>
      ) : deposit ? (
        <>
          <p>
            {entry.mode === 'deposit_required' && 'Your Surrender Is Recorded. '}
            Deposit Exactly 25 Chips Into Your Empty {entry.club_name} Wallet In One Transaction.
            Return Here And Activate Before Playing.
          </p>
          <Link to={`/clubs/${entry.club_id}/cashier`}>Open Cashier</Link>
          {check}
        </>
      ) : entry.mode === 'activate' ? (
        <>
          <p>
            Start With {amount} Chips In {entry.club_name}. Your 45 Days Begin When You Activate.
            You Can Only Enter Once.
          </p>
          <button type="button" disabled={busy} onClick={() => void act()}>
            {busy ? 'Checking…' : 'Join / Activate'}
          </button>
        </>
      ) : entry.mode === 'surrender' ? (
        <>
          <p>
            To Enter, Give Up All {amount} Chips In {entry.club_name}, Then Deposit Exactly 25. You
            Can Keep Your Chips And Skip Entry.
          </p>
          {confirming ? (
            <>
              <p>
                This Permanently Sends {amount} Chips To The Midway Union Promo Wallet. Your Balance
                Will Be Zero. You Still Need To Deposit 25 Chips To Activate.
              </p>
              <button type="button" disabled={busy} onClick={() => setConfirming(false)}>
                Keep My Chips
              </button>
              <button type="button" disabled={busy} onClick={() => void act()}>
                Give Up {amount} Chips
              </button>
            </>
          ) : (
            <button type="button" onClick={() => setConfirming(true)}>
              Review Entry Options
            </button>
          )}
        </>
      ) : (
        check
      )}
    </div>
  );
}

interface ChallengeStatus {
  entry?: Entry;
  start_amount?: number;
  signed_in: boolean;
  enrolled: boolean;
  status?: 'active' | 'completed' | 'ended';
  ended_reason?: string | null;
  wallet_balance?: number;
  on_table?: number;
  in_tournament?: boolean;
  peak_balance?: number;
  bonus_paid?: boolean;
  chips_gone?: boolean;
  club_name?: string | null;
  started_at?: string | null;
  expires_at?: string | null;
  time_limit_days?: number;
  target_amount?: number;
  vip_target_upgraded?: boolean;
}

interface BoardSignup {
  user_id: string;
  username: string | null;
  signed_up_at: string;
  law: 'open_signup' | 'kingfish';
  signed_up_under: string | null;
  club: string | null;
  phone_verified: boolean;
  email_verified: boolean;
  member: boolean;
  bonus: string;
  bonus_amount: number | null;
  bonus_paid_at: string | null;
  bonus_error: string | null;
  /** Owner review (2026-12-03). Absent on a board that predates it. */
  existing_reason?: string | null;
  same_network?: boolean | null;
  review?: { decision: 'approved' | 'denied'; decided_at: string | null } | null;
}

interface BoardEntry {
  user_id: string;
  username: string | null;
  club: string | null;
  started_at: string;
  expires_at?: string | null;
  target_amount?: number;
  status: 'active' | 'completed' | 'ended';
  ended_reason: string | null;
  ended_at: string | null;
  completed_at: string | null;
  bonus_transaction_id: string | null;
  wallet_balance: number;
  on_table: number;
  progress_pct: number | null;
}

interface Board {
  allowed: boolean;
  /** Only the KINGS CLUB owner and the Midway Union owner may rule on a held signup. */
  can_review?: boolean;
  totals?: {
    signups: number;
    verified: number;
    paid: number;
    active: number;
    completed: number;
    ended: Record<string, number>;
    signup_bonus_chips_paid: number;
    challenge_bonus_chips_paid: number;
    union_promo_wallet: number;
  };
  signups?: BoardSignup[];
  entries?: BoardEntry[];
}

const ENDED_SHORT: Record<string, string> = {
  transfer: 'Transfer',
  busted: 'Busted',
  diamond_purchase: 'Diamond Purchase',
  diamond_transfer: 'Diamonds Received',
  expired: '45-Day Limit',
  chip_dumping: 'Chip Dumping',
};

type Load = { state: 'loading' } | { state: 'error' } | { state: 'ready'; data: ChallengeStatus };

function statusLine(data: ChallengeStatus): {
  title: string;
  message: string;
  tone: 'empty' | 'error';
} {
  if (!data.signed_in) {
    return {
      title: 'Sign In To See Your Progress',
      message: `New Players Who Sign Up Through ${FREE_SIGNUP_CHIPS_LAST_DAY} Receive 25 Free Chips, And The ${vipUsd(1)} First Month Of VIP Adds 25 More. See The Signup Bonus Rules Below.`,
      tone: 'empty',
    };
  }
  if (!data.enrolled) {
    return {
      title: 'You Are Not In The Challenge Yet',
      message: 'Check Your Starting Balance Below.',
      tone: 'empty',
    };
  }
  const targetChips = exactChips(data.target_amount ?? BANKROLL_CHALLENGE.targetAmount);
  if (data.status === 'completed') {
    return {
      title: 'Challenge Complete',
      message: data.bonus_paid
        ? `You Grew Your Bankroll To ${targetChips}. Your 2,500 Chip Bonus Is In Your Club Wallet.`
        : `You Grew Your Bankroll To ${targetChips}. Your 2,500 Chip Bonus Is Being Added To Your Club Wallet.`,
      tone: 'empty',
    };
  }
  if (data.status === 'ended') {
    const why =
      data.ended_reason === 'expired' &&
      (data.target_amount ?? BANKROLL_CHALLENGE.targetAmount) ===
        BANKROLL_CHALLENGE.vipPromoTargetAmount
        ? 'The 45-Day Challenge Time Limit Expired Before Reaching 1,500 Chips'
        : (BANKROLL_CHALLENGE_ENDED_REASON[data.ended_reason ?? ''] ??
          'A Challenge Rule Was Broken');
    return {
      title: 'Challenge Ended',
      message: `Your Challenge Ended Because ${why}.`,
      tone: 'error',
    };
  }
  if (data.chips_gone) {
    return {
      title: 'Your Chips Are Gone',
      message: 'Your Wallet And Tables Are Empty, So Your Challenge Is Over.',
      tone: 'error',
    };
  }
  return {
    title: 'Challenge In Progress',
    message: `Grow Your Wallet To ${targetChips} Chips Within 45 Days. Chips On A Table Count When They Return To Your Wallet.`,
    tone: 'empty',
  };
}

export default function BankrollChallengePage() {
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [board, setBoard] = useState<Board | null>(null);

  // An older refresh must not restore permissions after a newer reply revoked them.
  const latestBoardRead = useRef(0);
  const hadBonusPaidRef = useRef<boolean | null>(null);
  const readBoard = useCallback(async () => {
    const request = ++latestBoardRead.current;
    try {
      const { data, error } = await supabase.rpc('fn_bankroll_challenge_board');
      if (request !== latestBoardRead.current) return;
      if (error) throw error;
      const owner = data as Board | null;
      setBoard(owner?.allowed === true ? owner : null);
    } catch (error) {
      if (request !== latestBoardRead.current) return;
      setBoard(null);
      console.warn('[BankrollChallengePage] owner board read failed', error);
    }
  }, []);

  const read = useCallback(
    async (silent = false) => {
      const readId = ++latestBoardRead.current;
      if (!silent) setLoad({ state: 'loading' });
      try {
        // The rules are public. The progress and monitoring RPCs require a session.
        if (!hasLocalSession()) {
          const { data, error } = await supabase.auth.getSession();
          if (readId !== latestBoardRead.current) return;
          if (error) throw error;
          if (!data.session) {
            hadBonusPaidRef.current = null;
            setBoard(null);
            setLoad({ state: 'ready', data: { signed_in: false, enrolled: false } });
            return;
          }
        }
        const { data, error } = await supabase.rpc('fn_bankroll_challenge_my_status');
        if (readId !== latestBoardRead.current) return;
        if (error || !data) throw error ?? new Error('Missing challenge status');
        const status = data as ChallengeStatus & { bonus_paid?: boolean };
        if (
          status.signed_in &&
          (!status.enrolled || (status.status === 'ended' && status.ended_reason === 'transfer'))
        ) {
          const sessionResult = await Promise.resolve(supabase.auth?.getSession?.()).catch(
            () => null
          );
          const signedInUserId = sessionResult?.data?.session?.user?.id;
          if (signedInUserId) {
            await reportDeviceSighting(signedInUserId);
            if (readId !== latestBoardRead.current) return;
          }
          const preview = await Promise.resolve(supabase.rpc('fn_bankroll_challenge_entry')).catch(
            () => null
          );
          if (readId !== latestBoardRead.current) return;
          if (!status.enrolled || (preview?.data?.mode && preview.data.mode !== 'entered')) {
            status.enrolled = false;
            status.entry =
              !preview || preview.error || !preview.data?.mode
                ? ({
                    mode: 'blocked',
                    message: 'Entry Is Unavailable. Refresh To Check Again.',
                  } as Entry)
                : (preview.data as Entry);
          }
        }
        const previouslyPaid = hadBonusPaidRef.current;
        hadBonusPaidRef.current = status.bonus_paid === true;
        if (previouslyPaid === false && status.bonus_paid === true) {
          masterBus.emit('BALANCE_UPDATED', { source: 'bankroll_challenge_bonus' });
        }
        setLoad({ state: 'ready', data: status });
        if (status.signed_in) await readBoard();
        else setBoard(null);
      } catch {
        if (readId !== latestBoardRead.current) return;
        setBoard(null);
        // A background refresh that failed keeps the progress already read.
        setLoad((held) => (silent && held.state === 'ready' ? held : { state: 'error' }));
      }
    },
    [readBoard]
  );

  useEffect(() => {
    void read();
    const authSub = supabase.auth.onAuthStateChange?.((event, session) => {
      if (!session) {
        ++latestBoardRead.current;
        hadBonusPaidRef.current = null;
        setBoard(null);
        setLoad({ state: 'ready', data: { signed_in: false, enrolled: false } });
        return;
      }
      if (event === 'SIGNED_IN' || event === 'USER_UPDATED') {
        hadBonusPaidRef.current = null;
        void read();
      }
    });
    const unsubBalance = masterBus.subscribeDebounced(
      'BALANCE_UPDATED',
      (evt) => {
        if (evt?.payload?.source === 'bankroll_challenge_bonus') return;
        void read(true);
      },
      500
    );
    return () => {
      authSub?.data?.subscription?.unsubscribe();
      unsubBalance();
    };
  }, [read]);

  const data = load.state === 'ready' ? load.data : null;
  const readings: ArenaReading[] = [
    {
      id: 'start',
      label: 'Start',
      value: exactChips(
        data?.entry?.mode === 'activate'
          ? data.entry.balance
          : (data?.start_amount ?? BANKROLL_CHALLENGE.startAmount)
      ),
    },
    {
      id: 'wallet',
      label: 'Wallet',
      value: data?.enrolled
        ? exactChips(data.wallet_balance ?? 0)
        : data?.entry?.balance != null
          ? exactChips(data.entry.balance)
          : 'Not Started',
      tone: data?.enrolled && data.status === 'active' ? 'live' : undefined,
    },
    {
      id: 'target',
      label: 'Target',
      value: exactChips(data?.target_amount ?? BANKROLL_CHALLENGE.targetAmount),
    },
    { id: 'bonus', label: 'Bonus', value: exactChips(BANKROLL_CHALLENGE.bonusAmount) },
    {
      id: 'time-limit',
      label: 'Time Limit',
      value: `${data?.time_limit_days ?? BANKROLL_CHALLENGE.timeLimitDays} Days`,
    },
  ];
  const line = data ? statusLine(data) : null;

  return (
    <div className="arena-workspace bankroll-challenge-page vip-rewards">
      <ArenaWorkspaceHeader
        area="finance"
        panoramaSrc={import.meta.env.BASE_URL + 'images/account/control-room-hero-v1.webp'}
        title="25 To 1K Bankroll Challenge"
        subtitle="Reach 1,000 Chips Within 45 Days And Claim A 2,500 Chip Bonus"
        helpTitle="Bankroll Challenge"
        summary="Start With Up To 25 Chips, Grow Them To 1,000 Within 45 Days With Chips You Earn, And Receive A 2,500 Chip Bonus. Chip Dumping Disqualifies Both Dumper And Receiver."
      />

      <div className="vip-scene" data-scene="bankroll" aria-hidden="true" />
      <nav className="vip-tiles" aria-label="Challenge Sections">
        {[
          ['bankroll-challenge-progress', 'Progress', 'positionpin'],
          ['kingfish-signup-rules', 'Signup', 'bookmark'],
          ['bankroll-challenge-rules', 'Rules', 'worksheet'],
        ].map(([id, label, art]) => (
          <button
            className="vip-tile"
            key={id}
            type="button"
            onClick={() => {
              const section = document.getElementById(id);
              section?.focus({ preventScroll: true });
              section?.scrollIntoView({ block: 'start' });
            }}
          >
            <img alt="" src={import.meta.env.BASE_URL + 'rewards/daily-v2/' + art + '.webp'} />
            <span>{label}</span>
          </button>
        ))}
      </nav>
      <section className="arena-case arena-ops-case" aria-labelledby="bankroll-challenge-progress">
        <h2 tabIndex={-1} id="bankroll-challenge-progress" className="arena-section-title">
          Your Progress
          <small>
            {load.state === 'ready' && load.data.club_name
              ? `${load.data.club_name} Wallet`
              : 'Club Wallet'}
          </small>
        </h2>
        <ArenaReadings
          readings={readings}
          label="Bankroll Challenge Progress"
          busy={load.state === 'loading'}
        />
        {data?.enrolled && data.wallet_balance != null && (
          <progress
            className="vip-progress"
            aria-label="Wallet Balance Toward Target"
            max={data.target_amount ?? BANKROLL_CHALLENGE.targetAmount}
            value={data.wallet_balance}
          />
        )}
        {load.state === 'loading' && <ArenaState tone="loading" title="Reading Your Challenge" />}
        {load.state === 'error' && (
          <ArenaState
            tone="error"
            title="Your Challenge Could Not Be Read"
            message="Check Your Connection And Try Again."
            actions={
              <button
                type="button"
                className="bankroll-challenge-page__retry"
                onClick={() => void read()}
              >
                Try Again
              </button>
            }
          />
        )}
        {line && (
          <ArenaState
            tone={line.tone}
            title={line.title}
            message={data?.entry ? undefined : line.message}
          />
        )}
        {data?.entry && (
          <EntryActions
            key={[data.entry.club_id, data.entry.seq, data.entry.balance, data.entry.mode].join(
              '/'
            )}
            entry={data.entry}
            refresh={read}
          />
        )}
        {data?.enrolled &&
          data.status === 'active' &&
          (data.target_amount ?? BANKROLL_CHALLENGE.targetAmount) ===
            BANKROLL_CHALLENGE.vipPromoTargetAmount && (
            <p className="bankroll-challenge-page__note">
              {vipUsd(1)} VIP Signup Promo Accepted (500 Diamonds And 25 Chips): Your Payout Target
              Is 1,500 Chips For The 2,500 Chip Bonus.
            </p>
          )}
        {data?.enrolled &&
          data.status === 'active' &&
          (data.target_amount ?? BANKROLL_CHALLENGE.targetAmount) ===
            BANKROLL_CHALLENGE.targetAmount && (
            <p className="bankroll-challenge-page__note">
              VIP Notice: Joining The {vipUsd(1)} First Month Of VIP (500 Diamonds And 25 More
              Chips) Keeps Your Challenge Active And Increases Your Target From 1,000 To 1,500 Chips
              If Accepted.
            </p>
          )}
        {data?.enrolled && data.status === 'active' && data.expires_at && (
          <p className="bankroll-challenge-page__note">
            Challenge Deadline:{' '}
            {new Date(data.expires_at).toLocaleDateString(undefined, {
              year: 'numeric',
              month: 'short',
              day: 'numeric',
            })}{' '}
            ({data.time_limit_days ?? BANKROLL_CHALLENGE.timeLimitDays}-Day Cap).
          </p>
        )}
        {data?.enrolled && data.status === 'active' && (data.on_table ?? 0) > 0 && (
          <p className="bankroll-challenge-page__note">
            {exactChips(data.on_table ?? 0)} Chips On A Table Count When You Cash Out.
          </p>
        )}
      </section>

      <section className="arena-case arena-ops-case" aria-labelledby="kingfish-signup-rules">
        <h2 tabIndex={-1} id="kingfish-signup-rules" className="arena-section-title">
          Signup Bonus<small>Hard Law</small>
        </h2>
        <ul className="arena-ops-rows bankroll-challenge-page__rules">
          {KINGFISH_SIGNUP_BONUS_RULES.map((rule, i) => (
            <li key={rule.title}>
              <ArenaRow index={i + 1} title={rule.title} line={rule.line} />
            </li>
          ))}
        </ul>
      </section>

      <section className="arena-case arena-ops-case" aria-labelledby="bankroll-challenge-rules">
        <h2 tabIndex={-1} id="bankroll-challenge-rules" className="arena-section-title">
          25 To 1K Bankroll Challenge<small>Official Rules</small>
        </h2>
        <ul className="arena-ops-rows bankroll-challenge-page__rules">
          {BANKROLL_CHALLENGE_RULES.map((rule, i) => (
            <li key={rule.title}>
              <ArenaRow index={i + 1} title={rule.title} line={rule.line} />
            </li>
          ))}
        </ul>
      </section>

      {board?.totals && (
        <section
          className="arena-case arena-ops-case"
          aria-labelledby="bankroll-challenge-monitoring"
        >
          <h2 tabIndex={-1} id="bankroll-challenge-monitoring" className="arena-section-title">
            Monitoring<small>Owners And Admins Only</small>
          </h2>
          <ArenaReadings
            label="Promotion Totals"
            readings={[
              { id: 'signups', label: 'Signups', value: exactChips(board.totals.signups) },
              { id: 'verified', label: 'Verified', value: exactChips(board.totals.verified) },
              { id: 'paid', label: 'Paid 25', value: exactChips(board.totals.paid), tone: 'live' },
              {
                id: 'active',
                label: 'In Challenge',
                value: exactChips(board.totals.active),
                tone: 'live',
              },
              { id: 'completed', label: 'Completed', value: exactChips(board.totals.completed) },
              {
                id: 'ended',
                label: 'Ended',
                value: exactChips(
                  Object.values(board.totals.ended ?? {}).reduce((a, b) => a + b, 0)
                ),
                sub: Object.entries(board.totals.ended ?? {})
                  .map(([r, n]) => `${ENDED_SHORT[r] ?? 'Other'} ${exactChips(n)}`)
                  .join(', '),
                tone: 'attention',
              },
              {
                id: 'paid-chips',
                label: 'Chips Paid',
                value: exactChips(
                  sumChips([
                    board.totals.signup_bonus_chips_paid,
                    board.totals.challenge_bonus_chips_paid,
                  ])
                ),
                sub: `Signup ${exactChips(board.totals.signup_bonus_chips_paid)}, Challenge ${exactChips(board.totals.challenge_bonus_chips_paid)}`,
              },
              {
                id: 'promo-wallet',
                label: 'Union Promo Wallet',
                value: exactChips(board.totals.union_promo_wallet),
              },
            ]}
          />

          <h3 className="bankroll-challenge-page__subhead">Signups</h3>
          {(board.signups ?? []).length === 0 ? (
            <ArenaState tone="empty" title="No Signups Yet" />
          ) : (
            <ul className="arena-ops-rows bankroll-challenge-page__rules">
              {(board.signups ?? []).map((row) => (
                <li key={row.user_id} data-bonus={row.bonus}>
                  <ArenaRow
                    title={row.username ?? 'Player'}
                    line={`${row.club ?? 'No Club Yet'}, ${row.signed_up_under ?? 'No Agent'}, ${row.law === 'kingfish' ? 'KingFish Law' : `Open Signup Through ${FREE_SIGNUP_CHIPS_LAST_DAY}`}`}
                    signal={
                      row.bonus === 'paid' && row.bonus_amount != null
                        ? `Paid ${exactChips(row.bonus_amount)}`
                        : (SIGNUP_BONUS_HELD_SIGNAL[row.bonus] ??
                          KINGFISH_SIGNUP_BONUS_STATE[row.bonus] ??
                          'Waiting')
                    }
                    signalLabel={
                      SIGNUP_BONUS_HELD_SIGNAL[row.bonus]
                        ? KINGFISH_SIGNUP_BONUS_STATE[row.bonus]
                        : undefined
                    }
                    signalTone={
                      row.bonus === 'paid'
                        ? 'live'
                        : row.bonus === 'refused' || row.bonus === 'review_denied'
                          ? 'danger'
                          : 'attention'
                    }
                  />
                  <SignupBonusReview
                    row={row}
                    canReview={board.can_review === true}
                    onDone={readBoard}
                  />
                </li>
              ))}
            </ul>
          )}

          <h3 className="bankroll-challenge-page__subhead">Challenge Entries</h3>
          {(board.entries ?? []).length === 0 ? (
            <ArenaState tone="empty" title="No Challenge Entries Yet" />
          ) : (
            <ul className="arena-ops-rows bankroll-challenge-page__rules">
              {(board.entries ?? []).map((row) => (
                <li key={row.user_id}>
                  <ArenaRow
                    title={row.username ?? 'Player'}
                    line={`${row.club ?? 'Club'}, Wallet ${exactChips(row.wallet_balance)}, ${Math.floor(row.progress_pct ?? 0)} Percent Of ${exactChips(row.target_amount ?? BANKROLL_CHALLENGE.targetAmount)}`}
                    signal={
                      row.status === 'active'
                        ? 'Active'
                        : row.status === 'completed'
                          ? row.bonus_transaction_id
                            ? 'Bonus Paid'
                            : 'Completed'
                          : (ENDED_SHORT[row.ended_reason ?? ''] ?? 'Other')
                    }
                    signalTone={
                      row.status === 'active'
                        ? 'live'
                        : row.status === 'completed'
                          ? 'live'
                          : 'danger'
                    }
                  />
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
