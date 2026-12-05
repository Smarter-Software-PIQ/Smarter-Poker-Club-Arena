/**
 * THE WALLET'S DIAMOND SPINS CASE (owner, 2026-12-05).
 *
 * "the welcome spin inside the wallet, needs to look and feel like the rest
 * of the page instead of what is currently here. redesign this big bulk
 * button, and remove the duplicate diamond totals inside."
 *
 * The wallet used to mount the painted DiamondsToChipsButton, a big plate that
 * printed the diamond balance twice (the sublabel and the value) right under
 * the balance tiles that already show it. On the wallet it is now an
 * #SmarterDesign arena case like every other section of the page: a section
 * title, one line saying what the spin is, and one lit key. No figures: the
 * Diamonds tile above is the one place the balance is read.
 *
 * Same rule as the painted door everywhere else (canEnterDiamondGames): it
 * shows only when the club's host has a game open and the player holds enough
 * diamonds to get in, so it never leads to a dead page.
 */

import { useDiamondGamesEntry } from '../../hooks/useDiamondGamesEntry';
import { canEnterDiamondGames } from '../games/DiamondsToChipsButton';
import './WalletDiamondSpins.css';

export interface WalletDiamondSpinsProps {
  clubId: string | null | undefined;
  onGo: (path: string) => void;
}

export default function WalletDiamondSpins({ clubId, onGo }: WalletDiamondSpinsProps) {
  const { entry } = useDiamondGamesEntry(clubId, Boolean(clubId));
  if (!clubId || !canEnterDiamondGames(entry)) return null;
  const welcome = entry?.welcome_spin_ready === true;
  return (
    <section
      className="wallet-spins arena-case arena-ops-case"
      aria-labelledby="wallet-spins-title"
      data-welcome-spin={welcome ? 'ready' : undefined}
    >
      <h2 id="wallet-spins-title" className="arena-section-title">
        {welcome ? 'Welcome Spin Ready' : 'Diamond Spins'}
        <small>{welcome ? 'Free First Spin' : 'Diamonds To Chips'}</small>
      </h2>
      <p className="wallet-spins__note">
        {welcome
          ? 'Your Welcome Spin Is Waiting. Spin The Wheel To Turn Diamonds Into Chips.'
          : 'Spin The Wheel To Turn Your Diamonds Into Chips.'}
      </p>
      <div className="wallet-spins__actions arena-switch">
        <button
          type="button"
          className="wallet-spins__go"
          onClick={() => onGo(`/clubs/${clubId}/wheel`)}
        >
          {welcome ? 'Spin Now' : 'Open Diamond Spins'}
        </button>
      </div>
    </section>
  );
}
