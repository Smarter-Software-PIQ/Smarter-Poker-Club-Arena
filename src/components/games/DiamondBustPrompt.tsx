import FirstDepositRequest from '../lobby/FirstDepositRequest';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuthUser } from '../../hooks/useAuthUser';
import { useDiamondGamesEntry } from '../../hooks/useDiamondGamesEntry';
import { useFirstDepositOffer } from '../../hooks/useFirstDepositOffer';
import { phoneWords, promoChips } from '../../lib/promoCampaigns';
import { titleCase } from '../../utils/titleCase';
import { useAutomaticArenaMembership } from '../arena/arenaAccess';
import { Modal } from '../common/Modal';
import { SpadeConsole, type PlateButtonProps } from '../console/SpadeConsole';
import EasyTaskOffer from '../lobby/EasyTaskOffer';
import LowChipTextsChoice from '../wallet/LowChipTextsChoice';
import './DiamondBustPrompt.css';

/**
 * The one out-of-chips popup. The server excludes seats still in play,
 * including an all-in zero stack. It leads with the club's First Deposit Bonus
 * when the club offers this player one, and with Diamond Spins otherwise.
 */
export default function DiamondBustPrompt({ clubId }: { clubId: string | null | undefined }) {
  const { user } = useAuthUser();
  /* The Diamond Arena has no chip wallet to run out of and must never acquire
     one, so inside it this reads nothing and offers nothing. The lobby does
     not mount it there either; this is the component refusing on its own. */
  const inDiamondArena = useAutomaticArenaMembership();
  const { entry } = useDiamondGamesEntry(clubId, !inDiamondArena);
  const navigate = useNavigate();
  const key = `diamond-spins-bust:${user?.id ?? ''}:${clubId ?? ''}`;
  const previousBalance = useRef<{ key: string; eligible: boolean } | null>(null);
  const [shortageKey, setShortageKey] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const spins = entry?.bust_prompt === true && entry.member_chips === 0 && entry.diamonds >= 25;
  // Without `out_of_chips` from the server, only a player with diamonds is known to be bust.
  const eligible = spins || (entry?.out_of_chips === true && entry.member_chips === 0);
  useEffect(() => {
    // Opening a club is not a bust. Only an observed transition into a
    // server-confirmed chip shortage opens this invitation. Buy-in, rebuy and add-on shortages
    // keep their existing Diamond Spins actions at the attempted purchase.
    if (!entry || entry.member_chips === null) return;
    const previous = previousBalance.current;
    if (previous?.key === key && !previous.eligible && eligible) {
      setShortageKey(key);
    }
    if (previous?.key !== key) setShortageKey(null);
    previousBalance.current = { key, eligible };
    if (entry.member_chips > 0) {
      setShortageKey(null);
      try {
        sessionStorage.removeItem(key);
      } catch {
        /* Session storage is an optional dismissal hint. */
      }
      setDismissed(null);
    }
  }, [entry, key, eligible]);
  let stored = false;
  try {
    stored = sessionStorage.getItem(key) === 'dismissed';
  } catch {
    /* Render without the optional hint. */
  }
  const close = () => {
    setDismissed(key);
    try {
      sessionStorage.setItem(key, 'dismissed');
    } catch {
      /* In-memory dismissal still works. */
    }
  };
  const wanted = Boolean(
    !inDiamondArena &&
    user?.id &&
    clubId &&
    eligible &&
    shortageKey === key &&
    dismissed !== key &&
    !stored
  );
  // Asked only once the player is out of chips, and answered before anything is
  // shown, so the popup never changes under a thumb.
  const { settled, offer } = useFirstDepositOffer(clubId, user?.id, wanted);
  const isOpen = wanted && settled && (offer !== null || spins);
  // A dismissed invitation must stop covering the lobby even if its exit
  // animation stalls. Keep this component mounted for account-scoped dismissal
  // and chip-replenishment resets, but remove the Modal's presence boundary.
  if (!isOpen) return null;
  const goTo = (path: string) => {
    close();
    navigate(path);
  };
  const playSpins = { label: 'Play Diamond Spins', onClick: () => goTo(`/clubs/${clubId}/wheel`) };
  if (offer) {
    const { campaign, textHref } = offer;
    const popup = (primary: PlateButtonProps, request?: ReactNode, showOffer = true) => (
      <Modal
        isOpen={isOpen}
        onClose={close}
        ariaLabel="You Are Out Of Chips"
        showCloseButton={false}
        size="small"
        className="diamond-bust-prompt"
        popupChassis="none"
      >
        <SpadeConsole
          onClose={close}
          title="You Are Out Of Chips"
          eyebrow={titleCase(campaign.title)}
          pill={`+${promoChips(campaign.matchPercent)}%`}
          pillInk="green"
          plates={{
            secondary: spins ? playSpins : { label: 'Not Now', onClick: close },
            primary,
          }}
        >
          {showOffer && (
            <p className="sc-copy">
              Deposit Now And Get {promoChips(campaign.matchPercent)}% More Chips
              {campaign.maxBonus > 0 ? `, Up To ${promoChips(campaign.maxBonus)} Bonus Chips` : ''}.
            </p>
          )}
          {request ??
            (campaign.contactPhone && (
              <p className="sc-copy">
                Your Text To {phoneWords(campaign.contactPhone)} Is Already Written. Just Press
                Send.
              </p>
            ))}
          {user?.id && (entry?.diamonds ?? 0) < 25 && (
            <EasyTaskOffer userId={user.id} clubId={clubId} onOpen={goTo} />
          )}
        </SpadeConsole>
        <LowChipTextsChoice place="popup" />
      </Modal>
    );
    if (clubId && campaign.kind === 'deposit_match') {
      return (
        <FirstDepositRequest
          key={key + campaign.id}
          clubId={clubId}
          campaign={campaign}
          textHref={textHref}
          popup={popup}
        />
      );
    }
    return popup({ label: 'Text To Deposit', ink: 'white', href: textHref });
  }
  return (
    <Modal
      isOpen={isOpen}
      onClose={close}
      ariaLabel="Diamond Spins"
      showCloseButton={false}
      size="small"
      className="diamond-bust-prompt"
      popupChassis="none"
    >
      <SpadeConsole
        onClose={close}
        crest="diamond"
        title="Diamond Spins"
        eyebrow="Out Of Chips?"
        pill={`${entry?.diamonds ?? 0} Diamonds`}
        plates={{
          secondary: { label: 'Not Now', onClick: close },
          primary: playSpins,
        }}
      >
        <p className="sc-copy">
          You Have Diamonds Ready To Play. Entries Start At 25 Diamonds, With Chip Prizes Paid Into
          Your Club Wallet.
        </p>
        <button
          type="button"
          className="diamond-bust-prompt__earn"
          onClick={() => goTo(`/clubs/${clubId}/earn-diamonds`)}
        >
          Earn Diamonds Daily
        </button>
        <button
          type="button"
          className="diamond-bust-prompt__earn"
          onClick={() => goTo(`/clubs/${clubId}/cashier`)}
        >
          Request Chips From Your Agent
        </button>
      </SpadeConsole>
      <LowChipTextsChoice place="popup" />
    </Modal>
  );
}
