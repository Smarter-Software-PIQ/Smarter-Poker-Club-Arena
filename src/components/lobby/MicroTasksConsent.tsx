import { useEffect, useState } from 'react';
import {
  DIAMONDS_TERMS_PATH,
  HUB_SETTINGS_PATH,
  PRIVACY_PATH,
  TERMS_PATH,
  acceptDiamondsTerms,
  hubLegalHref,
  readEarnConsent,
  setSurveyMatchOptIn,
  type EarnConsent,
} from '../../lib/earnDiamondsFeed';
import './MicroTasksConsent.css';

const TERMS_COPY =
  'Diamonds Have No Cash Value. Large Rewards Wait For A Hold. A Partner May Reverse Or Claw Back A Payment. Fraud Can Close Earning.';

/** Diamonds terms and the separate survey-matching opt-in. Matching stays off until the player says so. */
export default function MicroTasksConsent({
  onConsent,
}: {
  onConsent?: (consent: EarnConsent | null) => void;
}) {
  const [consent, setConsent] = useState<EarnConsent | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');

  useEffect(() => {
    let current = true;
    void readEarnConsent()
      .then((next) => {
        if (!current) return;
        setConsent(next);
        onConsent?.(next);
      })
      .catch(() => {
        if (!current) return;
        setConsent(null);
        onConsent?.(null);
      });
    return () => {
      current = false;
    };
  }, [onConsent]);

  const tell = (next: EarnConsent | null) => {
    setConsent(next);
    onConsent?.(next);
  };

  const accept = async () => {
    setBusy(true);
    setNote('');
    const next = await acceptDiamondsTerms();
    setBusy(false);
    if (!next?.diamondsTermsAccepted) {
      setNote('The Diamonds Terms Could Not Be Saved. Try Again.');
      return;
    }
    tell(next);
  };

  const match = async (on: boolean) => {
    setBusy(true);
    setNote('');
    const next = await setSurveyMatchOptIn(on);
    setBusy(false);
    if (!next) {
      setNote('Survey Matching Could Not Be Saved. Try Again.');
      return;
    }
    tell(next);
  };

  const accepted = consent?.diamondsTermsAccepted === true;
  const matching = consent?.surveyMatchOptIn === true;

  return (
    <section className="micro-consent" aria-label="Diamonds Terms">
      <p>{TERMS_COPY}</p>
      <p className="micro-consent__links">
        <a href={hubLegalHref(DIAMONDS_TERMS_PATH)} target="_blank" rel="noopener noreferrer">
          Diamonds Terms
        </a>
        <a href={hubLegalHref(`${TERMS_PATH}#diamonds`)} target="_blank" rel="noopener noreferrer">
          Terms Of Service
        </a>
        <a href={hubLegalHref(PRIVACY_PATH)} target="_blank" rel="noopener noreferrer">
          Privacy
        </a>
        <a href={hubLegalHref(HUB_SETTINGS_PATH)} target="_blank" rel="noopener noreferrer">
          Data Export And Delete Account
        </a>
      </p>
      {!accepted && (
        <button type="button" disabled={busy} onClick={() => void accept()}>
          Accept Diamonds Terms
        </button>
      )}
      {accepted && <p role="status">Diamonds Terms Accepted</p>}
      <label className="micro-consent__match">
        <input
          type="checkbox"
          checked={matching}
          disabled={busy || !accepted}
          onChange={(event) => void match(event.target.checked)}
        />
        Match Partner Surveys To My Profile
      </label>
      {note && (
        <p className="micro-line micro-line--goal" role="status">
          {note}
        </p>
      )}
    </section>
  );
}
