/**
 * EMPTY THE CLUB BANK, on Club Settings, for the owner of a club in no union.
 *
 * A club joins a union with no chips left in it, and every new club opens with 100,000 of its own.
 * These chips are gone for good, so the page says so before anything else, shows where each one is,
 * and asks for the club's name. The database decides who may do it and what is in the way.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ClubBankRefusedError,
  emptyClubBank,
  readClubBankHoldings,
  type ClubBankHoldings,
} from '../../services/ClubBankService';
import { reportError } from '../../utils/errorReporter';
import { formatWalletChips } from '../../utils/format';
import { uuid } from '../../utils/uuid';
import { useToast } from '../common/Toast';
import './ClubBankPanel.css';

const PLACES: Array<[keyof ClubBankHoldings, string]> = [
  ['bank', 'Main Bank'],
  ['spins', 'Spins Wallet'],
  ['jackpot', 'Jackpot'],
  ['promo', 'Promo Wallet'],
  ['insurance', 'Insurance Bank'],
];

export default function ClubBankPanel({ clubId }: { clubId: string }) {
  const toast = useToast();
  const [holds, setHolds] = useState<ClubBankHoldings | null>(null);
  const [asking, setAsking] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const generation = useRef(0);
  const inFlight = useRef(false);
  /** One decision about one total. It is kept until the database has answered it. */
  const decision = useRef<{ id: string; total: number } | null>(null);

  const load = useCallback(async () => {
    const mine = ++generation.current;
    try {
      const next = await readClubBankHoldings(clubId);
      if (mine === generation.current) setHolds(next);
    } catch (error) {
      // Nothing is offered that could not be read.
      if (mine !== generation.current) return;
      setHolds(null);
      reportError(error, 'ClubBankPanel.load');
    }
  }, [clubId]);

  useEffect(() => {
    // The count itself, not its value now: leaving must outdate whichever read is newest then.
    const reads = generation;
    setHolds(null);
    setAsking(false);
    setName('');
    setRefused(null);
    decision.current = null;
    void load();
    return () => {
      reads.current++;
    };
  }, [load]);

  if (!holds) return null;

  const named = name.trim() !== '' && name.trim() === holds.clubName.trim();
  const empty = async () => {
    if (inFlight.current || !named || holds.reason) return;
    inFlight.current = true;
    setBusy(true);
    setRefused(null);
    const asked = (decision.current ??= { id: uuid(), total: holds.total });
    try {
      const gone = await emptyClubBank(clubId, name.trim(), asked.total, asked.id);
      decision.current = null;
      toast.success(`The Club Bank Is Empty. ${formatWalletChips(gone)} Chips Went Back.`);
      setAsking(false);
      setName('');
    } catch (error) {
      // Refused: nothing moved, and the next try is a new decision about what the page shows then.
      // Anything else may have gone through, so the next press asks about this same one.
      if (error instanceof ClubBankRefusedError) {
        decision.current = null;
        setName('');
      }
      setRefused(error instanceof Error ? error.message : 'The Club Bank Could Not Be Emptied');
    } finally {
      inFlight.current = false;
      setBusy(false);
      void load();
    }
  };

  return (
    <section
      className="settings-section arena-case arena-ops-case club-bank"
      aria-labelledby="settings-club-bank"
    >
      <h3 id="settings-club-bank" className="arena-section-title">
        Empty The Club Bank
      </h3>

      <p className="club-bank__total">
        <strong>{formatWalletChips(holds.total)}</strong>
        <span>{holds.total > 0 ? 'Chips Are The Club’s Own' : 'Chips. This Club Is Empty'}</span>
      </p>

      {holds.total > 0 && (
        <>
          <dl className="club-bank__places">
            {PLACES.filter(([key]) => Number(holds[key]) > 0).map(([key, label]) => (
              <div key={key}>
                <dt>{label}</dt>
                <dd>{formatWalletChips(Number(holds[key]))}</dd>
              </div>
            ))}
          </dl>

          <p className="club-bank__why">
            A Club Joins A Union With No Chips Left In It. Emptying The Bank Gives These Back To The
            Mint. The Club Stays Open, With Its Members And Games.
          </p>
          <p className="club-bank__cost">
            They Are Gone For Good. Nobody Is Paid, And Diamonds Turned Into Chips Do Not Come Back.
          </p>

          {holds.reason ? (
            <p className="club-bank__refused" role="status">
              {holds.reason}
            </p>
          ) : asking ? (
            <form
              className="club-bank__confirm"
              onSubmit={(event) => {
                event.preventDefault();
                void empty();
              }}
            >
              <label htmlFor="club-bank-name">
                Type <b>{holds.clubName}</b> To Confirm
              </label>
              <input
                id="club-bank-name"
                className="arena-ops-well"
                type="text"
                autoComplete="off"
                value={name}
                onChange={(event) => setName(event.target.value)}
                disabled={busy}
              />
              <div className="arena-switch settings-inline-keys">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setAsking(false);
                    setName('');
                    setRefused(null);
                  }}
                >
                  Keep Them
                </button>
                <button type="submit" className="club-bank__empty" disabled={busy || !named}>
                  {busy ? 'Emptying' : 'Empty It For Good'}
                </button>
              </div>
            </form>
          ) : (
            <div className="arena-switch settings-inline-keys club-bank__open">
              <button type="button" onClick={() => setAsking(true)}>
                Empty The Club Bank
              </button>
            </div>
          )}
          {refused && (
            <p className="club-bank__refused" role="alert">
              {refused}
            </p>
          )}
        </>
      )}
    </section>
  );
}
