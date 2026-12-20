import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { withClubContext } from '../../utils/clubScopedPath';
import ArenaWorkspaceHeader from '../../components/lobby/ArenaWorkspaceHeader';
import './PromoChipRulesPage.css';

const EXAMPLES = [10, 25, 50, 100];

function PromoExample() {
  const [chips, setChips] = useState(25);
  const profitTarget = chips * 2;
  const chipTarget = chips * 4;
  return (
    <section className="arena-case" aria-labelledby="promo-example">
      <h2 className="arena-section-title" id="promo-example">
        When Do My Chips Unlock?
      </h2>
      <p>
        You Can Play Right Away. Qualifying Fees Unlock Profits First, Then Your Original Promo
        Chips.
      </p>
      <h3 id="promo-amount">Choose An Example Amount</h3>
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
        <div className="promo-targets">
          <div className="arena-meter">
            <strong>2×</strong>
            <h3>Promo Profits</h3>
            <span>
              {chips} × 2 = {profitTarget}
            </span>
            <b>{profitTarget} In Fees</b>
          </div>
          <div className="arena-meter">
            <strong>4×</strong>
            <h3>Original Chips</h3>
            <span>
              {chips} × 4 = {chipTarget}
            </span>
            <b>{chipTarget} In Fees</b>
          </div>
        </div>
        <p className="promo-total">
          Fees Count Toward Both Targets. After {profitTarget}, You Need{' '}
          <strong>Only {chipTarget - profitTarget} More</strong> To Reach {chipTarget}.
        </p>
        <h3>
          Example · {chips} Chips Become {chips + 10}
        </h3>
        <p>You Start With {chips} Promo Chips And Win 10.</p>
        <ol className="promo-steps">
          <li>
            <b>At {profitTarget} In Fees</b>
            <span>You Can Cash Out The 10 You Won. The Original {chips} Stay Locked.</span>
          </li>
          <li>
            <b>At {chipTarget} In Fees</b>
            <span>You Can Also Cash Out Any Of The Original {chips} You Still Have.</span>
          </li>
        </ol>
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
        summary="Choose A Starting Amount To See Both Fee Targets For One Promo. These Examples Do Not Change Your Wallet."
        steps={[
          {
            title: 'Choose An Example',
            body: 'Pick The Original Number Of Promo Chips You Received.',
            target: '#promo-amount',
          },
          {
            title: 'Read Both Targets',
            body: 'At 2× Your Promo Profits Unlock. At 4× Your Remaining Original Promo Chips Unlock. Your Fee Count Carries Over.',
            target: '.promo-targets',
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
              Which Fees Count?
            </h2>
            <p>
              Cash Games Count Your Share Of The Table Fee (Rake). Tournaments Count The Entry Fee.
              Bets And Prize Pool Contributions Do Not Count.
            </p>
            <p>
              <strong>Example</strong> · If You Pay 20 Chips For The Prize Pool Plus 2 In Fees, Only{' '}
              <strong>2 Chips</strong> Count.
            </p>
          </section>
          <section className="arena-case" aria-labelledby="promo-questions">
            <h2 className="arena-section-title" id="promo-questions">
              Common Questions
            </h2>
            <details>
              <summary className="arena-ledger-row">Are My Own Chips Locked?</summary>
              <p>
                Your Own Chips, Deposits And Rakeback Are Exempt From Promo Rules. You Use Cashable
                Chips First When You Play.
              </p>
            </details>
            <details>
              <summary className="arena-ledger-row">Do Promo Chips Expire?</summary>
              <p>
                Locked Original Chips Expire After 30 Days. Maintenance Time Does Not Count Against
                You. Promo Profits Never Expire, Even While Locked.
              </p>
            </details>
            <details>
              <summary className="arena-ledger-row">What If I Lose Some Chips?</summary>
              <p>
                Both Targets Still Use The Original Amount. If You Lose All The Promo Chips And
                Their Locked Profits, That Promo Ends. Later Deposits Do Not Restart It.
              </p>
            </details>
            <details>
              <summary className="arena-ledger-row">Can I Use Them In Tournaments?</summary>
              <p>
                Direct Entries With Promo Chips Keep The Same Fee Targets. You Need Cashable Chips
                To Buy Or Send Tickets.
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
