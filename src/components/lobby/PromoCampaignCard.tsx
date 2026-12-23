import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  campaignAction,
  campaignIsAhead,
  campaignLine,
  campaignName,
  campaignPath,
  type PromoCampaign,
} from '../../lib/promoCampaigns';
import PromoArt from './PromoArt';
import './ClubPromotions.css';

/** One promo engine offer as a card. The server's verdict decides the action. */
export default function PromoCampaignCard({
  campaign: c,
  clubId,
  busy,
  onClaim,
}: {
  campaign: PromoCampaign;
  clubId: string;
  busy: boolean;
  /** Resolves true when the claim was taken, so the task form can close. */
  onClaim: (c: PromoCampaign, proof?: string) => Promise<boolean>;
}) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [proof, setProof] = useState('');
  /* The lead card states its figure on the painting, as the chosen mockup does. */
  const hero = c.kind === 'deposit_match' && c.matchPercent > 0;
  const face = (
    <>
      <PromoArt banner={c.banner} icon={c.icon} />
      {hero && (
        <span className="promo-card__figure" aria-hidden="true">
          <b>{c.matchPercent}%</b>
          More Chips
        </span>
      )}
      <span className="promo-card__name">{campaignName(c)}</span>
      <small>{campaignLine(c)}</small>
    </>
  );
  if (c.state === 'verify_phone') {
    const next = encodeURIComponent(window.location.pathname + window.location.search);
    return (
      <a
        className="promo-card"
        data-action={campaignAction(c)}
        href={'/hub/verify-phone?next=' + next}
      >
        {face}
      </a>
    );
  }
  const to =
    c.state === 'deposit'
      ? campaignPath('cashier', clubId)
      : c.state === 'info' && c.destination
        ? campaignPath(c.destination, clubId)
        : null;
  const task = c.kind === 'micro_task' && c.state === 'open';
  const card = (
    <button
      type="button"
      className={
        'promo-card' +
        (campaignIsAhead(c) ? ' promo-card--ahead' : '') +
        (hero ? ' promo-card--hero' : '')
      }
      data-action={campaignAction(c)}
      aria-expanded={task ? open : undefined}
      disabled={busy || (!to && c.state !== 'open')}
      onClick={() => (to ? navigate(to) : task ? setOpen(!open) : void onClaim(c))}
    >
      {face}
    </button>
  );
  if (!task) return card;
  return (
    <div className="promo-task">
      {card}
      {open && (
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
