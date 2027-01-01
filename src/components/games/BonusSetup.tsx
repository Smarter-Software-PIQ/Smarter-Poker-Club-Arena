import { ceilingLabel } from '../../utils/sealedGame';
import { useRef, useState } from 'react';
import {
  plinkoAllocations,
  plinkoDrops,
  validBonusBudget,
  bonusWalletDebit,
  bonusTotal,
  gameChips,
  type BonusBudget,
} from '../../utils/bonusGameBudget';
import { diamondGameTitle, type DiamondBonusGame } from '../../utils/diamondGameTitles';
import type { BonusGuarantee } from '../../services/WheelBonusEntryService';
import EasyTaskOffer from '../lobby/EasyTaskOffer';
import styles from './BonusSetup.module.css';

/** The sentence a player reads before Start: what the game pays whatever happens. */
export function guaranteeCopy(
  game: DiamondBonusGame,
  guarantee: Pick<BonusGuarantee, 'guarantee' | 'minimumPayoutChips' | 'sealed'>
): string | null {
  const chips = `${gameChips(guarantee.minimumPayoutChips)} Chips`;
  // Wheel contract 7: the ceiling is this game's own, sealed when it was won.
  if (guarantee.sealed)
    return `Pays At Least ${chips}, Up To ${ceilingLabel(guarantee.sealed.ceilingCents)} Your Entry.`;
  if (guarantee.guarantee === 'super') {
    const ending = {
      plinko: 'Even If Every Drop Lands Low',
      crash: 'Even If It Crashes Before You Cash Out',
      crossing: 'Even If You Do Not Make It Across',
      mines: 'Even If You Hit A Mine',
    }[game];
    return `${diamondGameTitle(game, 2)} Pays At Least ${chips}, ${ending}.`;
  }
  return guarantee.minimumPayoutChips > 0 ? `Pays At Least ${chips} On Any Loss.` : null;
}
/**
 * THE ENTRY FLOW OF A WON BONUS GAME (Dan 2026-09-21, R9). After Play Game on
 * the wheel the game's setup opens (for Plinko, the drop selector), and only
 * the player's own tap on Start begins play. A round already started is
 * resumed by the page.
 *
 * DOUBLE DIAMONDS IS RETIRED (Dan 2026-10-16: "REMOVE THE DOUBLE DIAMONDS
 * FUNCTIONALITY FOR THE BONUS GAMES ON THE DIAMOND SPINS. ITS CONFUSING TO
 * SOME PLAYERS."). There is no Double Your Diamonds offer and no Double Down
 * box: a won game plays exactly the diamonds the wheel funded, and the server
 * refuses a new start that asks for the add-on.
 */

/**
 * THE PLINKO DROP SELECTOR (R6): every drop value that splits the stake, with
 * the drops it makes. Nothing is pressed until the player presses it, and Drop
 * Diamonds cannot start until they have, so the page prints this in the
 * console's pinned bar beside that plate (GameConsole `dock`): the choice and
 * the press share the opening screen (Dan 2026-10-12). `docked` is the compact
 * dress the bar wears; the setup panel's own dress is unchanged.
 */
export function PlinkoDropSelector({
  budget,
  onChange,
  disabled,
  docked = false,
  sculpted = false,
}: {
  budget: BonusBudget;
  onChange: (value: BonusBudget) => void;
  disabled: boolean;
  docked?: boolean;
  sculpted?: boolean;
}) {
  const rail = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(0);
  const scroll = (direction: number) => {
    if (sculpted) {
      setPage((current) =>
        Math.max(
          0,
          Math.min(
            Math.ceil(plinkoAllocations(bonusTotal(budget)).length / 5) - 1,
            current + direction
          )
        )
      );
      return;
    }
    const row = rail.current;
    if (row) row.scrollBy({ left: direction * Math.max(44, row.clientWidth * 0.8) });
  };
  if (!validBonusBudget(budget)) return null;
  const choices = plinkoAllocations(bonusTotal(budget));
  const first = Math.min(page * 5, Math.max(0, choices.length - 5));
  return (
    <fieldset
      className={docked ? `${styles.drops} ${styles.docked}` : styles.drops}
      disabled={disabled}
      data-plinko-selector
      data-sculpted-selector={sculpted || undefined}
    >
      <legend>Diamonds Per Drop</legend>
      <div className={styles.selectorRail}>
        {docked && (
          <button
            className={styles.arrow}
            type="button"
            aria-label="Previous Denominations"
            disabled={disabled || (sculpted && page === 0)}
            onClick={() => scroll(-1)}
          >
            ‹
          </button>
        )}
        <div ref={rail} className={styles.choices}>
          {(sculpted ? choices.slice(first, first + 5) : choices).map((choice) => (
            <button
              type="button"
              key={choice.diamondsPerDrop}
              disabled={disabled}
              aria-pressed={budget.denomination === choice.diamondsPerDrop}
              onClick={() => onChange({ ...budget, denomination: choice.diamondsPerDrop })}
              aria-label={`${choice.diamondsPerDrop.toLocaleString()} ${choice.diamondsPerDrop === 1 ? 'Diamond' : 'Diamonds'} Per Drop, ${choice.drops.toLocaleString()} ${choice.drops === 1 ? 'Drop' : 'Drops'}`}
            >
              <strong>{choice.diamondsPerDrop.toLocaleString()}</strong>
              <small>
                {choice.drops.toLocaleString()} {choice.drops === 1 ? 'Drop' : 'Drops'}
              </small>
            </button>
          ))}
          {sculpted &&
            Array.from({ length: Math.max(0, 5 - choices.length) }, (_, index) => (
              <i
                key={index}
                aria-hidden="true"
                data-slot={choices.length + index}
                className={styles.inactiveDenomination}
              />
            ))}
        </div>
        {docked && (
          <button
            className={styles.arrow}
            type="button"
            aria-label="Next Denominations"
            disabled={disabled || (sculpted && (page + 1) * 5 >= choices.length)}
            onClick={() => scroll(1)}
          >
            ›
          </button>
        )}
      </div>
    </fieldset>
  );
}

/** These controls quote one atomic entry; changing a selection never debits a wallet. */
export default function BonusSetup({
  budget,
  onChange,
  diamonds,
  disabled,
  game,
  guarantee = null,
  clubId,
  entryReady = true,
  awardLoading = false,
  awardError,
  leave,
  held = false,
  dropsDocked = false,
}: {
  budget: BonusBudget;
  onChange: (value: BonusBudget) => void;
  diamonds: number | null;
  disabled: boolean;
  game: DiamondBonusGame;
  /** The server's own quote for a pending award, shown before Start. */
  guarantee?: BonusGuarantee | null;
  clubId: string;
  entryReady?: boolean;
  awardLoading?: boolean;
  awardError?: string | null;
  /** How the page lets the player leave for another page: it lets go of its
   * bonus hold, then navigates. The hold keeps a won game on screen until the
   * player plays it, and a plain navigate from here ran straight into it, so
   * Buy More, Earn Diamonds and Spin The Wheel went nowhere (review
   * 2026-09-22). Called only while the setup is enabled: every page disables it
   * while money is in flight and takes it off screen while a round is open. */
  leave: (to: string) => void;
  /** A won game is owed (owner ruling 2026-12-22: "just don't give them the
   * option to not play, they have to play the game in order to leave the
   * page"). While the page holds, this panel prints no exit at all; the page
   * lets go by itself when the game cannot be played, and the exits return. */
  held?: boolean;
  /** Plinko: the page prints PlinkoDropSelector in the console's pinned bar
   * instead, so this panel leaves it out rather than print it twice. */
  dropsDocked?: boolean;
}) {
  const valid = validBonusBudget(budget),
    total = bonusTotal(budget);
  const plinko = game === 'plinko';
  const change = (next: BonusBudget) => onChange(next);
  const exit = (to: string) => {
    if (!disabled && !held) leave(to);
  };
  const debit = bonusWalletDebit(budget);
  const promise = guarantee ? guaranteeCopy(game, guarantee) : null;
  const drops = plinko ? plinkoDrops(budget) : null;
  if (!entryReady)
    return (
      <section className={styles.setup} aria-label="Your Bonus Setup">
        {/* A failed award read retries itself (useEarnedBonus), so there is
            nothing here for the player to press. */}
        <p className={styles.total} role="status">
          {awardError ??
            (awardLoading
              ? 'Checking Your Wheel Award'
              : 'Win This Game On Diamond Spins To Play.')}
        </p>
        {!held && (
          <div className={styles.links}>
            <button
              type="button"
              disabled={disabled}
              onClick={() => exit(`/clubs/${clubId}/wheel`)}
            >
              Spin The Wheel
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => exit('/marketplace?tab=diamonds')}
            >
              Buy More
            </button>
          </div>
        )}
      </section>
    );
  const walletLinks = held ? null : (
    <div className={styles.links}>
      <button type="button" disabled={disabled} onClick={() => exit('/marketplace?tab=diamonds')}>
        Buy More
      </button>
      <button
        type="button"
        disabled={disabled}
        onClick={() => exit(`/clubs/${clubId}/earn-diamonds`)}
      >
        Earn Diamonds
      </button>
    </div>
  );
  if (dropsDocked && budget.award) return walletLinks;
  return (
    <section className={styles.setup} aria-label="Your Bonus Setup" data-bonus-step="setup">
      {budget.award ? (
        <div className={styles.entry} data-guarantee={guarantee?.guarantee}>
          <span>{diamondGameTitle(game, budget.award.boostMultiplier)} Award</span>
          <strong>{budget.base.toLocaleString()} Diamonds Funded</strong>
          <small>Your Original Spin: {budget.award.entryDiamonds.toLocaleString()} Diamonds</small>
          {promise && (
            <small className={styles.promise} role="status">
              {promise}
            </small>
          )}
        </div>
      ) : (
        <label className={styles.entry}>
          Entry Diamonds
          <input
            type="number"
            inputMode="numeric"
            min={25}
            max={2500}
            step={1}
            value={Number.isNaN(budget.base) ? '' : budget.base}
            disabled={disabled}
            onChange={(event) => change({ ...budget, base: event.target.valueAsNumber })}
          />
        </label>
      )}
      {plinko && valid && !dropsDocked && (
        <PlinkoDropSelector budget={budget} onChange={change} disabled={disabled} />
      )}
      <p className={styles.total} aria-live="polite">
        {valid
          ? plinko
            ? drops !== null && budget.denomination !== null
              ? `${drops.toLocaleString()} ${drops === 1 ? 'Drop' : 'Drops'} × ${budget.denomination.toLocaleString()} ${budget.denomination === 1 ? 'Diamond' : 'Diamonds'} = ${total.toLocaleString()} Diamonds`
              : `Choose Your Diamonds Per Drop To Play ${total.toLocaleString()} Diamonds.`
            : `${total.toLocaleString()} Diamonds In This Round`
          : 'Enter 25-2,500 Whole Diamonds.'}
      </p>
      {diamonds !== null && valid && diamonds < debit && (
        <p className={styles.short}>
          You Need {(debit - diamonds).toLocaleString()} More Diamonds.
        </p>
      )}
      {/* Never while a round is on or a won game is owed: both hold the player here. */}
      {diamonds !== null && valid && diamonds < debit && !disabled && !held && (
        <EasyTaskOffer clubId={clubId} onOpen={exit} />
      )}
      {walletLinks}
    </section>
  );
}
