/**
 * The one panel for a section the server answered as members only (2026-12-23).
 *
 * It decides nothing. A screen renders it only when the server's own answer says the
 * section was withheld (`locked`, `locked_sections` or PLAYER_NOTES_LIMIT), so it can never
 * appear because a membership read was slow or failed. The price line is the server's too
 * (useVipIntroEligibility); no answer, no price.
 */
import { useNavigate } from 'react-router-dom';
import {
  VIP_MEMBERSHIP_PURCHASE_PATH,
  useVipIntroEligibility,
} from '../../hooks/useVipIntroEligibility';
import './MemberLock.css';

export interface MemberLockProps {
  title: string;
  /** What is held back, in one sentence. */
  children: string;
  /** What stays free, in one sentence. */
  free: string;
  /** Close the dialog this panel sits in, so it does not cover the VIP page. */
  onLeave?: () => void;
}

export function MemberLock({ title, children, free, onLeave }: MemberLockProps) {
  const navigate = useNavigate();
  const vipIntro = useVipIntroEligibility();
  return (
    <section className="member-lock" aria-label={title} data-testid="member-lock">
      <h3 className="member-lock__title">{title}</h3>
      <p>{children}</p>
      <p className="member-lock__free">{free}</p>
      {vipIntro.priceLine ? <p className="member-lock__free">{vipIntro.priceLine}</p> : null}
      <button
        type="button"
        onClick={() => {
          onLeave?.();
          navigate(VIP_MEMBERSHIP_PURCHASE_PATH);
        }}
      >
        Go VIP
      </button>
    </section>
  );
}

export default MemberLock;
