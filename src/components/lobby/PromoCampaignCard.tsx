import FirstDepositRequest from './FirstDepositRequest';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  campaignAction,
  campaignDetails,
  campaignIsAhead,
  campaignLine,
  campaignName,
  campaignPath,
  depositTextHref,
  type PromoCampaign,
} from '../../lib/promoCampaigns';
import PromoArt from './PromoArt';
import './ClubPromotions.css';

/** One promo engine offer as a card. The server's verdict decides the action,
 *  and a press anywhere on the card always opens something (Dan, 2026-12-22):
 *  the claim, the text to deposit, the task, the host's switch, or its terms. */
export default function PromoCampaignCard({
  campaign: c,
  clubId,
  busy,
  onClaim,
  onOpenBBJ,
  onSetup,
  onOpened,
  onText,
  pokerAlias,
}: {
  campaign: PromoCampaign;
  clubId: string;
  busy: boolean;
  /** Resolves true when the claim was taken, so the task form can close. */
  onClaim: (c: PromoCampaign, proof?: string) => Promise<boolean>;
  /** Opens the live Bad Beat Jackpot modal in-place instead of navigating. */
  onOpenBBJ?: () => void;
  /** Takes the owner or agent to the switch that turns the deposit bonus on. */
  onSetup?: () => void;
  /** Counts a press on the card. Never waited for. */
  onOpened?: (c: PromoCampaign) => void;
  /** Shows local fallback instructions while the native link opens Messages. */
  onText?: (c: PromoCampaign) => void;
  pokerAlias?: string | null;
}) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [proof, setProof] = useState('');
  const first = c.kind === 'deposit_match' && c.state === 'deposit';
  const face = (
    <>
      <PromoArt banner={c.banner} icon={c.icon} />
      <span className="promo-card__name">{campaignName(c)}</span>
      <small>{campaignLine(first ? { ...c, contactPhone: null } : c)}</small>
    </>
  );
  if (c.state === 'verify_phone') {
    const next = encodeURIComponent(window.location.pathname + window.location.search);
    return (
      <a
        className="promo-card"
        data-find={c.id}
        data-action={campaignAction(c)}
        href={'/hub/verify-phone?next=' + next}
        onClick={() => onOpened?.(c)}
      >
        {face}
      </a>
    );
  }
  const text = depositTextHref(c, pokerAlias);
  if (first) {
    return (
      <div>
        <button
          type="button"
          className="promo-card"
          data-find={c.id}
          data-action={open ? 'Close' : 'Estimate'}
          aria-label={campaignName(c) + ' Estimate And Terms'}
          aria-expanded={open}
          onClick={() => {
            onOpened?.(c);
            setOpen(!open);
          }}
        >
          {face}
        </button>
        <FirstDepositRequest
          key={clubId + c.id}
          clubId={clubId}
          campaign={c}
          textHref={text}
          onText={() => onText?.(c)}
          estimateOpen={open}
        />
      </div>
    );
  }
  if (text) {
    return (
      <div>
        <a
          className="promo-card"
          data-find={c.id}
          data-action={campaignAction(c)}
          href={text}
          onClick={() => onText?.(c)}
        >
          {face}
        </a>
      </div>
    );
  }
  const opensBBJModal = c.state === 'info' && c.destination === 'jackpot' && Boolean(onOpenBBJ);
  const to =
    c.state === 'deposit'
      ? campaignPath('cashier', clubId)
      : c.state === 'info' && c.destination
        ? campaignPath(c.destination, clubId)
        : null;
  const task = c.kind === 'micro_task' && c.state === 'open';
  const setup = c.reason === 'setup' && onSetup;
  const claim = c.state === 'open' && !task;
  const card = (
    <button
      type="button"
      className={campaignIsAhead(c) ? 'promo-card promo-card--ahead' : 'promo-card'}
      data-find={c.id}
      data-action={campaignAction(c)}
      aria-expanded={opensBBJModal || to || claim || setup ? undefined : open}
      disabled={busy && claim}
      onClick={() => {
        onOpened?.(c);
        if (opensBBJModal) onOpenBBJ?.();
        else if (to) navigate(to);
        else if (setup) setup();
        else if (claim) void onClaim(c);
        else setOpen(!open);
      }}
    >
      {face}
    </button>
  );
  if (opensBBJModal || to || claim || setup) return card;
  return (
    <div className="promo-task">
      {card}
      {open && !task && (
        <ul className="promo-card__details" aria-label={campaignName(c) + ' Details'}>
          {campaignDetails(c).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {open && task && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void onClaim(c, proof.trim()).then((sent) => sent && setOpen(false));
          }}
        >
          <p>{c.taskSteps}</p>
          <div className="arena-switch">
            <a href={c.taskUrl ?? undefined} target="_blank" rel="noopener noreferrer nofollow">
              Open {c.taskUrl ? new URL(c.taskUrl).hostname.replace(/^www\./, '') : 'The Site'}
            </a>
          </div>
          <label>
            What Did You Do There?
            <input
              value={proof}
              maxLength={500}
              placeholder="Your Username On That Site"
              onChange={(e) => setProof(e.target.value)}
            />
          </label>
          <div className="arena-switch">
            <button type="submit" disabled={busy || proof.trim().length < 3}>
              Send For Approval
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
