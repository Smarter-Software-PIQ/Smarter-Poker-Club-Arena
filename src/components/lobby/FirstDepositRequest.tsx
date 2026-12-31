import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { promoChips, phoneWords, type PromoCampaign } from '../../lib/promoCampaigns';
import { supabase } from '../../lib/supabase';
import { reportError } from '../../utils/errorReporter';
import type { PlateButtonProps } from '../console/SpadeConsole';
import { PROMO_PLAY_THROUGH_TERMS } from '../legal/promoPlayThroughTerms';
import './FirstDepositRequest.css';

interface Receipt {
  can_request: boolean;
  available?: boolean;
  host_name?: string;
  request_id?: string;
  delivery?: 'legacy' | 'failed' | 'pending' | 'sent' | 'delivered' | 'read';
  retry_at?: string;
  conversation_id?: string;
  status?: 'waiting' | 'answered' | 'deposited' | 'claimed' | 'dismissed';
  delivered_at?: string;
  answered_at?: string;
  terms?: {
    match_percent: number;
    min_deposit: number;
    max_bonus: number;
    play_through: number;
    winnings_play_through: number;
  };
}

function Estimate({ campaign, terms }: { campaign: PromoCampaign; terms?: Receipt['terms'] }) {
  const [typed, setTyped] = useState('');
  const rate = terms?.match_percent ?? campaign.matchPercent;
  const cap = terms?.max_bonus ?? campaign.maxBonus;
  const minimum = terms?.min_deposit ?? campaign.minDeposit;
  const fees = terms?.play_through ?? campaign.playThrough;
  const winnings = terms?.winnings_play_through ?? campaign.winningsPlayThrough;
  // The campaign accepts fractional percentages. Match SQL numeric's single
  // half-up rounding to a cent without losing precision at the half-cent.
  // Nothing entered into this estimate leaves the page.
  const valid = /^\d{1,9}([.,]\d{1,2})?$/.test(typed);
  const cents = valid ? Math.round(Number(typed.replace(',', '.')) * 100) : 0;
  if (!(rate >= 1 && rate <= 100 && cap > 0)) return <p>Estimate Unavailable.</p>;
  const [whole, fraction = ''] = String(rate).split('.');
  const scale = 100n * 10n ** BigInt(fraction.length);
  const product = BigInt(cents) * BigInt(whole + fraction);
  const bonus = Math.min(Number((product + scale / 2n) / scale), Math.round(cap * 100));
  return (
    <>
      {terms && <p>Terms At The Time Of Your Request</p>}
      <label>
        Deposit In Chips
        <input
          inputMode="decimal"
          autoComplete="off"
          maxLength={12}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
        />
      </label>
      <output aria-live="polite">
        {!typed
          ? `Minimum ${promoChips(minimum)} Chips · ${promoChips(rate)}% Match Up To ${promoChips(cap)}`
          : !cents
            ? 'Enter A Positive Amount With Up To Two Decimal Places.'
            : cents < Math.round(minimum * 100)
              ? `Minimum Deposit Is ${promoChips(minimum)} Chips.`
              : `Estimate · ${promoChips(cents / 100)} Deposit + ${promoChips(bonus / 100)} Promo = ${promoChips((cents + bonus) / 100)} Total Chips`}
      </output>
      <p>
        First Deposit Only. Claim In Promotions Before You Cash Out. Qualifying Fees Are{' '}
        {promoChips(fees)}x Promo Chips And {promoChips(winnings)}x Promo Winnings.
      </p>
      <details>
        <summary>Full Promo Terms</summary>
        <p tabIndex={0}>{PROMO_PLAY_THROUGH_TERMS}</p>
      </details>
    </>
  );
}

/** Either surface can be reopened after an interrupted request. Only a player
 * press writes. Returning to the app and uncertain writes only read status. */
export default function FirstDepositRequest({
  clubId,
  campaign,
  textHref,
  onText,
  estimateOpen,
  popup,
}: {
  clubId: string;
  campaign: PromoCampaign;
  textHref: string | null;
  onText?: () => void;
  estimateOpen?: boolean;
  popup?: (primary: PlateButtonProps, body: ReactNode, showOffer: boolean) => ReactNode;
}) {
  const [receipt, setReceipt] = useState<Receipt>();
  const [phase, setPhase] = useState<'checking' | 'sending' | 'ready' | 'unknown' | 'unsaved'>(
    'checking'
  );
  const busy = useRef(false);
  const campaignId = campaign.id;
  const check = useCallback(
    async (action?: 'send' | 'retry', id?: string) => {
      if (busy.current) return;
      busy.current = true;
      const args = { p_club_id: clubId, p_campaign_id: campaignId };
      try {
        if (action) {
          setPhase('sending');
          try {
            const result =
              action === 'retry'
                ? await supabase.rpc('fn_retry_first_deposit_message', { p_request_id: id })
                : await supabase.rpc('fn_club_promo_deposit_request', args);
            if (result.error) throw result.error;
            if (result.data?.recorded && result.data?.request_id) {
              setReceipt((previous) => ({ ...previous, ...result.data }));
            }
          } catch (error) {
            reportError(error, 'FirstDepositRequest.send');
          }
        } else setPhase('checking');
        const { data, error } = await supabase.rpc('fn_my_first_deposit_request', args);
        if (error) throw error;
        if (typeof data?.can_request !== 'boolean') throw new Error('Missing Deposit Status');
        setReceipt(data);
        setPhase(
          action && (!data.request_id || data.delivery === 'legacy' || data.status === 'dismissed')
            ? 'unsaved'
            : 'ready'
        );
      } catch (error) {
        setPhase('unknown');
        reportError(error, 'FirstDepositRequest.check');
      } finally {
        busy.current = false;
      }
    },
    [clubId, campaignId]
  );

  useEffect(() => {
    function refresh() {
      if (!document.hidden) void check();
    }
    void check();
    window.addEventListener('online', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('online', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [check]);

  const host = receipt?.host_name || 'Your Host';
  const status = receipt?.status;
  const request = !!receipt?.request_id && receipt.delivery !== 'legacy' && status !== 'dismissed';
  const waiting = request && status === 'waiting' && !receipt.delivered_at;
  const retryTime = Date.parse(receipt?.retry_at ?? '');
  const canSend = receipt?.can_request && !request && campaign.state === 'deposit';
  const canRetry = receipt?.can_request && waiting && retryTime <= Date.now();
  const checking = phase === 'checking' || phase === 'sending';
  const failed = phase === 'unknown' || phase === 'unsaved';
  const thread =
    request && receipt.conversation_id && (receipt.delivered_at || receipt.answered_at)
      ? '/hub/messenger?conversation=' + encodeURIComponent(receipt.conversation_id)
      : null;
  function action(): PlateButtonProps {
    if (checking) return { label: phase === 'sending' ? 'Sending…' : 'Checking…', disabled: true };
    if (failed) return { label: 'Check Status', onClick: () => void check() };
    if (thread) return { label: 'Open Messenger', href: thread };
    if (canSend)
      return {
        label: popup ? 'Message Host' : 'Request Bonus In Messenger',
        onClick: () => void check('send'),
      };
    if (canRetry)
      return { label: 'Retry Message', onClick: () => void check('retry', receipt?.request_id) };
    return { label: request ? 'Check Status' : 'Check Eligibility', onClick: () => void check() };
  }

  function confirmation() {
    if (checking) return 'Please Wait…';
    if (status === 'claimed') return 'Bonus Claimed.';
    if (status === 'deposited') return 'Deposit Received. Check Promotions To Claim Your Bonus.';
    if (request && status === 'answered') return `Your Request With ${host} Is Marked Answered.`;
    if (waiting) {
      const next = retryTime > Date.now() ? ' Check Again In A Minute.' : '';
      return `Request Saved For ${host}. Message Pending.${next}`;
    }
    if (request && receipt?.delivered_at)
      return `Request Sent In Messenger To ${host}. Watch Your Inbox For A Reply.`;
    if (request) return 'Request Saved. Check Status For Updates.';
    if (!canSend) return 'This Offer Is Unavailable For Your Account.';
    const next =
      receipt?.available === false ? 'Replies May Take Longer.' : 'Watch Your Inbox For A Reply.';
    return `Ask ${host} For Your First Deposit Bonus In Messenger. ${next}`;
  }
  const primary = action();
  const terms = request ? receipt.terms : undefined;
  // Preserve an estimate while the app rechecks on return from Messages.
  const showEstimate = !failed && (canSend || request);
  const body = (
    <div className="first-deposit">
      {failed ? (
        <p role="alert">Delivery Unconfirmed. Check Status Before Trying Again.</p>
      ) : (
        <p role="status">{confirmation()}</p>
      )}
      {!popup && (
        <div className="arena-switch">
          {primary.href ? (
            <a className="active" href={primary.href}>
              {primary.label}
            </a>
          ) : (
            <button
              type="button"
              className="active"
              disabled={primary.disabled}
              onClick={primary.onClick}
            >
              {primary.label}
            </button>
          )}
        </div>
      )}
      {phase === 'ready' && receipt?.can_request && (canSend || waiting) && textHref && (
        <a href={textHref} onClick={onText}>
          Text To Deposit{campaign.contactPhone ? ' · ' + phoneWords(campaign.contactPhone) : ''}
        </a>
      )}
      {phase === 'ready' && thread && (
        <button type="button" onClick={() => void check()}>
          Check Status
        </button>
      )}
      {estimateOpen && !showEstimate && (
        <details open>
          <summary>Full Promo Terms</summary>
          <p tabIndex={0}>{PROMO_PLAY_THROUGH_TERMS}</p>
        </details>
      )}
      {showEstimate &&
        (popup ? (
          <details>
            <summary>Estimate Bonus &amp; Terms</summary>
            <Estimate campaign={campaign} terms={terms} />
          </details>
        ) : (
          estimateOpen && <Estimate campaign={campaign} terms={terms} />
        ))}
    </div>
  );
  return popup ? popup(primary, body, phase === 'ready' && !!canSend) : body;
}
