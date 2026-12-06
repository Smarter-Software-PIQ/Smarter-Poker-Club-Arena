/**
 * THE WALLET'S DIAMOND SPINS CASE (owner, 2026-12-05).
 *
 * "the welcome spin inside the wallet, needs to look and feel like the rest
 * of the page instead of what is currently here. redesign this big bulk
 * button, and remove the duplicate diamond totals inside." Then, on the first
 * redesign: "the welcome spin should be a dynamic image, like something
 * showing the diamond spins ... and the text isn't even centered."
 *
 * So the case SHOWS the Diamond Spins: the approved Diamond Spins title art,
 * and the real wheel (DiamondWheel, the same component the wheel page spins)
 * drifting on its idle rotation with this club's own prizes on it. Under it, a
 * centred title and line and one lit key. No diamond figure: the Diamonds tile
 * above is the one place the balance is read.
 *
 * Same rule as the painted door everywhere else (canEnterDiamondGames): it
 * appears only when the club's host has a game open and the player holds
 * enough diamonds to get in, so it never leads to a dead page. The wheel is
 * decoration: if its table cannot be read, the title art, words and key
 * still stand, and nothing is guessed in its place.
 */

import { lazy, Suspense, useEffect, useState } from 'react';
import { useDiamondGamesEntry } from '../../hooks/useDiamondGamesEntry';
import { canEnterDiamondGames } from '../games/DiamondsToChipsButton';
import DiamondWheelService, { type WheelSegment } from '../../services/DiamondWheelService';
import './WalletDiamondSpins.css';

const DiamondWheel = lazy(() => import('../wheel/DiamondWheel'));
const BADGE = `${import.meta.env.BASE_URL}assets/diamond-spins/diamond-spins-badge.webp`;
const WHEEL_SIZE = 240;
const noop = () => {};

/** The wheel this player would spin: the welcome table when theirs is waiting. */
function useShownWheel(clubId: string | null | undefined, welcome: boolean, enabled: boolean) {
  const [segments, setSegments] = useState<WheelSegment[]>([]);
  useEffect(() => {
    if (!clubId || !enabled) return undefined;
    let live = true;
    const read = welcome
      ? DiamondWheelService.welcomeState(clubId).then((state) => state.segments ?? [])
      : DiamondWheelService.getStateV2(clubId).then((state) => state.segments ?? []);
    read
      .then((rows) => {
        if (live) setSegments(Array.isArray(rows) ? rows : []);
      })
      .catch(() => {
        if (live) setSegments([]);
      });
    return () => {
      live = false;
    };
  }, [clubId, welcome, enabled]);
  return segments;
}

export interface WalletDiamondSpinsProps {
  clubId: string | null | undefined;
  onGo: (path: string) => void;
}

export default function WalletDiamondSpins({ clubId, onGo }: WalletDiamondSpinsProps) {
  const { entry } = useDiamondGamesEntry(clubId, Boolean(clubId));
  const open = Boolean(clubId) && canEnterDiamondGames(entry);
  const welcome = entry?.welcome_spin_ready === true;
  const segments = useShownWheel(clubId, welcome, open);
  if (!clubId || !open) return null;
  const go = () => onGo(`/clubs/${clubId}/wheel`);
  return (
    <section
      className="wallet-spins arena-case arena-ops-case"
      aria-labelledby="wallet-spins-title"
      data-welcome-spin={welcome ? 'ready' : undefined}
    >
      <img
        className="wallet-spins__badge"
        src={BADGE}
        alt=""
        aria-hidden="true"
        width={780}
        height={131}
        decoding="async"
      />
      {segments.length > 0 ? (
        <button
          type="button"
          className="wallet-spins__wheel"
          onClick={go}
          aria-label={welcome ? 'Open Your Welcome Spin' : 'Open Diamond Spins'}
        >
          <Suspense fallback={<span className="wallet-spins__wheel-rest" aria-hidden="true" />}>
            <DiamondWheel
              segments={segments}
              landingOrd={null}
              spinKey={0}
              spinning={false}
              onLanded={noop}
              size={WHEEL_SIZE}
              presentation="complete"
            />
          </Suspense>
        </button>
      ) : null}
      <h2 id="wallet-spins-title" className="wallet-spins__title">
        {welcome ? 'Welcome Spin Ready' : 'Diamond Spins'}
      </h2>
      <p className="wallet-spins__note">
        {welcome ? 'Your First Spin Is Free. Spin To Win Chips.' : 'Spin The Wheel To Win Chips.'}
      </p>
      <div className="wallet-spins__actions arena-switch">
        <button type="button" className="wallet-spins__go" onClick={go}>
          {welcome ? 'Spin Now' : 'Open Diamond Spins'}
        </button>
      </div>
    </section>
  );
}
