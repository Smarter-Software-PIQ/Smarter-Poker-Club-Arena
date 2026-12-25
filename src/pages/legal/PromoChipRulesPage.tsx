import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { withClubContext } from '../../utils/clubScopedPath';
import ArenaWorkspaceHeader from '../../components/lobby/ArenaWorkspaceHeader';
import './PromoChipRulesPage.css';

const EXAMPLES = [10, 25, 50, 100];

function PromoExample() {
  const [chips, setChips] = useState(25);
  const chipTarget = chips * 4;
  // From 5 chips up a promo unlocks in 20 steps; every example here is one of those.
  const stepFees = chipTarget / 20;
  const stepChips = chips / 20;
  return (
    <section className="arena-case" aria-labelledby="promo-example">
      <h2 className="arena-section-title" id="promo-example">
        How Promo Chips Work
      </h2>
      <p>
        Promo Chips Are Free Chips To Play With. They Unlock A Little At A Time As You Pay Rake And
        Tournament Fees. The Total Is Four Times The Free Chips You Got.
      </p>
      <h3 id="promo-amount">How Many Free Chips Did You Get?</h3>
      <div className="arena-switch" role="group" aria-labelledby="promo-amount">
        {EXAMPLES.map((amount) => (
          <button
            key={amount}
            type="button"
            aria-pressed={amount === chips}
            onClick={() => setChips(amount)}
          >
            {amount} Chips
          </button>
        ))}
      </div>
      <div aria-live="polite" aria-atomic="true">
        <ol className="promo-steps">
          <li>
            <b>Play Right Away</b>
            <span>Your {chips} Free Chips Are Ready To Play.</span>
          </li>
          <li>
            <b>
              Every {stepFees} In Fees Unlocks {stepChips}
            </b>
            <span>
              5% At A Time. At {chipTarget} In Fees, All {chips} Free Chips Are Yours.
            </span>
          </li>
          <li>
            <b>Then Your Winnings</b>
            <span>
              After {chipTarget} In Fees, Pay 2 In Fees For Every 1 You Won. Then All Your Winnings
              Unlock Together.
            </span>
          </li>
        </ol>
        <p className="promo-total">
          <strong>{stepFees} In Fees</strong> Unlocks Your First <strong>{stepChips} Chips</strong>.
          What Is Unlocked Never Locks Again.
        </p>
        <h3>Example</h3>
        <p>
          You Get {chips} Free Chips And Win 100. Pay {stepFees} In Fees And {stepChips} Of The Free
          Chips Unlock. At {chipTarget} In Fees All {chips} Are Unlocked. Pay 200 More And The 100
          You Won Unlocks Too.
        </p>
      </div>
    </section>
  );
}

export default function PromoChipRulesPage() {
  const base = import.meta.env.BASE_URL;
  const club = useLocation().state?.promoClub;
  const wallet = withClubContext('/wallet', typeof club === 'string' ? club : null);
  return (
    <div className="arena-workspace promo-guide">
      <ArenaWorkspaceHeader
        area="finance"
        title="Promo Chip Rules"
        panoramaSrc={base + 'assets/club-buttons/lobby/table-command-chips-v1.webp'}
        emblem={<img alt="" src={base + 'assets/results/session-chips.webp'} />}
        summary="Free Chips You Can Play With Right Away. Pay Fees As You Play To Turn Them Into Chips You Can Cash Out."
        steps={[
          {
            title: 'Pick Your Amount',
            body: 'Tap The Number Of Free Chips You Got.',
            target: '#promo-amount',
          },
          {
            title: 'Read The Three Steps',
            body: 'Play Right Away. Each 5% Of The Fees Unlocks 5% Of The Free Chips. After That, Twice Your Winnings In Fees Unlocks What You Won.',
            target: '.promo-steps',
          },
          {
            title: 'Check Your Progress',
            body: 'Open Wallet, Select Wallets And Tap Check Promo Progress In Your Club.',
            target: '#promo-wallet',
          },
        ]}
      />
      <div className="promo-columns">
        <PromoExample />
        <div>
          <section className="arena-case" aria-labelledby="promo-fees">
            <h2 className="arena-section-title" id="promo-fees">
              What Is A Fee?
            </h2>
            <p>
              A Fee Is The Small Cut The Club Takes When You Play. In Cash Games It Is Your Share Of
              The Rake. In Tournaments It Is The Entry Fee. Your Bets And The Prize Pool Part Of A
              Buy In Do Not Count.
            </p>
            <p>
              <strong>Example</strong> · A Tournament Costs 20 For The Prize Pool Plus 2 In Fees.
              Only <strong>2 Chips</strong> Count, From The Moment The Tournament Starts.
            </p>
          </section>
          <section className="arena-case" aria-labelledby="promo-questions">
            <h2 className="arena-section-title" id="promo-questions">
              More Questions
            </h2>
            <details>
              <summary className="arena-ledger-row">Are My Own Chips Locked?</summary>
              <p>
                No Fees Are Needed On Your Own Chips, Deposits Or Rakeback, And They Are Used First
                When You Play. If You Have Ever Had Free Chips, Your First Cashout Opens 14 Days
                After You Signed Up. Your Club's Minimum Cashout Applies To Everyone.
              </p>
            </details>
            <details>
              <summary className="arena-ledger-row">Do Free Chips Expire?</summary>
              <p>
                Locked Free Chips Expire After 30 Days. Maintenance Time Does Not Count Against You.
                Locked Winnings Expire After 30 Days Without Playing, Even If You Have Deposited.
                Free Chips Your Club Or Agent Sends From December 28 Go Back After 7 Days If You Do
                Not Play A Hand Or Event.
              </p>
            </details>
            <details>
              <summary className="arena-ledger-row">What About Small Prizes?</summary>
              <p>
                Free Chips Under 5 Unlock A Quarter At A Time Instead Of 5%. The Total Is Still Four
                Times The Free Chips You Got.
              </p>
            </details>
            <details>
              <summary className="arena-ledger-row">What If I Lose Some Chips?</summary>
              <p>
                The Fee Numbers Stay The Same. If You Lose All The Free Chips And Their Locked
                Winnings, That Promo Is Over. If One Chip Or Less Is Left Of A Promo You Mostly
                Lost, It Goes Back And The Promo Closes.
              </p>
            </details>
            <details>
              <summary className="arena-ledger-row">Can I Give Up A Promo?</summary>
              <p>
                Yes. In Your Wallet, Tap Give Up Promo. The Free Chips And Winnings Still Locked Go
                Back And Their Fees Are Forgotten. Your Own Chips And Anything Already Unlocked Stay
                Yours. It Cannot Be Undone.
              </p>
            </details>
            <details>
              <summary className="arena-ledger-row">Can I Use Them In Tournaments?</summary>
              <p>
                Yes. Entering A Tournament With Free Chips Keeps The Same Fee Numbers. Buying Or
                Sending Tickets Needs Chips You Can Cash Out.
              </p>
            </details>
            <details>
              <summary className="arena-ledger-row">Does A Deposit End The Promo Rules?</summary>
              <p>
                No. The Rules Stay On Your Free Chips And What You Win With Them. Until They Unlock,
                Free Chips Play Stakes Up To 0.25/0.50 And Events Up To 50 Chips. Once You Have
                Deposited 25 Chips, Your Own Chips Can Play Anything.
              </p>
            </details>
            <details>
              <summary className="arena-ledger-row">How Much Can I Cash Out?</summary>
              <p>
                Up To 10 Times The Free Chips You Were Given, Plus What You Deposited. Once You Have
                Deposited 100 Chips, That Limit Is Gone.
              </p>
              <p>
                <strong>Example</strong> · You Get 25 Free Chips. You Can Cash Out Up To 250.
                Deposit 50 And It Is 300. Deposit 100 And There Is No Limit.
              </p>
            </details>
            <details>
              <summary className="arena-ledger-row">When Do I Get Paid?</summary>
              <p>
                Money From Free Chips Needs The Club Owner's Approval And Is Paid On The 15th Of
                Every Month. Your Own Deposits Do Not Wait For The 15th. With Less Than 25 Chips
                Deposited, Every Cashout Waits For The 15th.
              </p>
            </details>
          </section>
          <section className="arena-case" aria-labelledby="promo-wallet">
            <h2 className="arena-section-title" id="promo-wallet">
              My Promo Progress
            </h2>
            <p>
              Open The Wallets Tab In Your Club And Tap <strong>Check Promo Progress</strong> To See
              How Much Is Left.
            </p>
            <div className="arena-switch">
              <Link to={wallet}>Open Wallet</Link>
              <Link to="/legal/tos#promo-play-through">Full Terms</Link>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
