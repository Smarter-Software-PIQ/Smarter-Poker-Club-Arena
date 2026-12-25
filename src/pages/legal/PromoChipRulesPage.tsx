import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { withClubContext } from '../../utils/clubScopedPath';
import ArenaWorkspaceHeader from '../../components/lobby/ArenaWorkspaceHeader';
import './PromoChipRulesPage.css';

const EXAMPLES = [10, 25, 50, 100];

function PromoExample() {
  const [chips, setChips] = useState(25);
  const chipTarget = chips * 4;
  return (
    <section className="arena-case" aria-labelledby="promo-example">
      <h2 className="arena-section-title" id="promo-example">
        How Promo Chips Work
      </h2>
      <p>
        Promo Chips Are Free Chips To Play With. Pay Four Times All Free Chips Received In Rake And
        Tournament Fees Before Cashing Out A Single Chip. Beyond That Threshold, Winnings Require
        Twice Their Amount In Additional Fees To Cash Out.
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
            <b>Pay {chipTarget} In Fees</b>
            <span>
              Minimum Required On All {chips} Free Chips Received Before Cashing Out A Single Chip.
            </span>
          </li>
          <li>
            <b>Pay 2 In Fees Per 1 Won</b>
            <span>
              After {chipTarget} In Fees, Pay Twice Your Winnings In Fees. Then All Of Your Winnings
              Unlock Together.
            </span>
          </li>
        </ol>
        <p className="promo-total">
          You Must First Clear <strong>{chipTarget} In Fees</strong> Across All Free Chips Received
          Before Cashing Out Anything. Profit Beyond That Requires <strong>2x In Fees</strong>.
        </p>
        <h3>Example</h3>
        <p>
          You Get {chips} Free Chips And Win 100. First Pay {chipTarget} In Fees To Unlock The{' '}
          {chips} Free Chips. Then Pay 200 More In Fees To Cash Out The 100 You Won.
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
            body: 'Play Right Away. Pay Four Times All Free Chips Received In Fees Before Cashing Out Any Chip. Beyond That, Pay Twice Your Winnings In Fees To Cash Out Profit.',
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
              Only <strong>2 Chips</strong> Count.
            </p>
          </section>
          <section className="arena-case" aria-labelledby="promo-questions">
            <h2 className="arena-section-title" id="promo-questions">
              More Questions
            </h2>
            <details>
              <summary className="arena-ledger-row">Are My Own Chips Locked?</summary>
              <p>
                No. Your Own Chips, Deposits And Rakeback Are Never Locked. Chips You Can Cash Out
                Are Used First When You Play.
              </p>
            </details>
            <details>
              <summary className="arena-ledger-row">Do Free Chips Expire?</summary>
              <p>
                Locked Free Chips Expire After 30 Days. Maintenance Time Does Not Count Against You.
                What You Won Never Expires, Even While Locked.
              </p>
            </details>
            <details>
              <summary className="arena-ledger-row">What If I Lose Some Chips?</summary>
              <p>
                The Two Fee Numbers Stay The Same. If You Lose All The Free Chips And Their Locked
                Winnings, That Promo Is Over. Adding Chips Later Does Not Restart It.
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
              <summary className="arena-ledger-row">When Can I Collect Promo Cashouts?</summary>
              <p>
                Every Promo Player Waits At Least 14 Days From Signup And Clears 100% Of The Fee
                Requirements. Until Your Own Deposits Match The Promo Chips You Received, You Can
                Play Stakes Up To 0.25/0.50 And Tournaments Up To 50 Chips While Promo Chips Are
                Locked, Promo Cashouts Stop At 10x, And They Are Collected On The 15th Of Every
                Month. Your Own Deposits Are Never Limited.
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
