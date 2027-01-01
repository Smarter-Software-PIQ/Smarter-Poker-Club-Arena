import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { withClubContext } from '../../utils/clubScopedPath';
import { dayOfMonth, usePromoRules } from '../../services/PromoRulesService';
import ArenaWorkspaceHeader from '../../components/lobby/ArenaWorkspaceHeader';
import './PromoChipRulesPage.css';

const EXAMPLES = [10, 25, 50, 100];
function PromoExample() {
  const [chips, setChips] = useState(25);
  const rules = usePromoRules();
  const chipTarget = chips * rules.feeTimes;
  return (
    <section className="arena-case" aria-labelledby="promo-example">
      <h2 className="arena-section-title" id="promo-example">
        How Promo Chips Work
      </h2>
      <p>
        You Get All Your Free Chips Right Away And Can Play With Every One Of Them. To Cash Them
        Out, Pay {rules.feeTimes} Times Their Amount In Rake And Tournament Fees.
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
              That Is {rules.feeTimes} Times {chips}. Then You Can Cash Out All {chips} Free Chips.
            </span>
          </li>
          <li>
            <b>Then Your Winnings</b>
            <span>
              After {chipTarget} In Fees, Pay 2 In Fees For Every 1 You Won. Then You Can Cash Out
              All Your Winnings.
            </span>
          </li>
          <li>
            <b>Wait {rules.accountAgeDays} Days</b>
            <span>Cashouts Open {rules.accountAgeDays} Days After You Signed Up.</span>
          </li>
        </ol>
        <p className="promo-total">
          <strong>{chipTarget} In Fees</strong> Lets You Cash Out All{' '}
          <strong>{chips} Free Chips</strong>.
        </p>
        <h3>Example</h3>
        <p>
          You Get {chips} Free Chips And Win 100. Pay {chipTarget} In Fees And You Can Cash Out The{' '}
          {chips} Free Chips. Pay 200 More And You Can Cash Out The 100 You Won Too.
        </p>
      </div>
    </section>
  );
}

export default function PromoChipRulesPage() {
  const rules = usePromoRules();
  /** What 25 free chips can cash out, with this much deposited. */
  const exampleLimit = (deposited: number) => (25 * rules.limitTimes + deposited).toLocaleString();
  const halfway = Math.round(rules.limitEndsAtDeposit / 2);
  const payoutDay = dayOfMonth(rules.payoutDay);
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
            title: 'Read The Steps',
            body: `Play Right Away. Pay ${rules.feeTimes} Times Your Free Chips In Fees To Cash Them Out, Then Twice Your Winnings In Fees To Cash Out What You Won.`,
            target: '.promo-steps',
          },
          {
            title: 'Check Your Progress',
            body: 'Open Wallet And Select Wallets. Your Promo Progress Is At The Top.',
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
              <summary className="arena-ledger-row">Do My Own Chips Need Fees?</summary>
              <p>
                No. Your Own Chips Are Used First When You Play. Once You Lose Or Return All Promo
                Chips And Restricted Promo Profits, Your Deposits Have Zero Fee Requirements. If You
                Hold Under 25 Promo Chips And Have Over 25 Chips In Unrestricted Net Deposits, Your
                Deposited Chips And Real Profits Can Be Cashed Out Immediately To Your Agent While
                Only The Promo Chips Keep Their {rules.feeTimes}x Play-Through Requirement.
                Promo-Only Accounts And Promo Cashouts Open {rules.accountAgeDays} Days After
                Signup. Your Club's Minimum Cashout Applies To Everyone.
              </p>
            </details>
            <details>
              <summary className="arena-ledger-row">
                Are Kings Club Rakeback Chips Promo Chips?
              </summary>
              <p>
                Yes. Weekly And Referral Rakeback Paid Directly By Kings Club Or KingFish To Players
                Is Credited As Promo Chips Under The Same Fee Rules. Players Under Any Other Agent
                Receive Regular Chips, And Agents Are Excluded.
              </p>
            </details>
            <details>
              <summary className="arena-ledger-row">Do Free Chips Expire?</summary>
              <p>
                Promo Chips Do Not Expire. Winnings From Them Expire After {rules.idleWinningsDays}{' '}
                Days Without Playing, Even If You Have Deposited. Free Chips Your Club Or Agent
                Sends From December 26 Go Back After {rules.unplayedDays} Days If You Do Not Play A
                Hand Or Event.
              </p>
            </details>
            <details>
              <summary className="arena-ledger-row">What If I Lose Some Chips?</summary>
              <p>
                The Fee Numbers Stay The Same. If You Lose All The Free Chips And What You Won With
                Them, That Promo Is Over. If One Chip Or Less Is Left Of A Promo You Mostly Lost, It
                Is Yours To Keep And That Promo Is Over.
              </p>
            </details>
            <details>
              <summary className="arena-ledger-row">Can I Give Up A Promo?</summary>
              <p>
                Yes. In Your Wallet, Tap Give Up Promo. The Free Chips And Winnings You Cannot Cash
                Out Yet Go Back. The 4x Requirement Stays. Your Own Chips And Everything You Can
                Already Cash Out Stay Yours. It Cannot Be Undone.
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
                No. Cashout Rules Still Apply. You Can Play At Any Stakes And Use Promo Chips For
                Entries, Rebuys, Re-Entries And Add-Ons Of Any Price Without A Deposit.
              </p>
            </details>
            <details>
              <summary className="arena-ledger-row">Can I Have More Than 50 Promo Chips?</summary>
              <p>
                Yes. All Agents Combined Can Send You Up To 50 Promo Chips Per Club In Any 7 Days.
                You Can Keep And Play More Than 50 Promo Chips.
              </p>
            </details>
            <details>
              <summary className="arena-ledger-row">How Much Can I Cash Out?</summary>
              <p>
                Up To {rules.limitTimes} Times The Free Chips You Were Given, Plus What You
                Deposited. Once You Have Deposited {rules.limitEndsAtDeposit} Chips, That Limit Is
                Gone.
              </p>
              <p>
                <strong>Example</strong> · You Get 25 Free Chips. You Can Cash Out Up To{' '}
                {exampleLimit(0)}. Deposit {halfway} And It Is {exampleLimit(halfway)}. Deposit{' '}
                {rules.limitEndsAtDeposit} And There Is No Limit.
              </p>
            </details>
            <details>
              <summary className="arena-ledger-row">When Do I Get Paid?</summary>
              <p>
                Money From Free Chips Needs The Club Owner's Approval And Is Paid From The{' '}
                {payoutDay} Of Every Month. Your Own Deposits Do Not Wait For The {payoutDay}. With
                Less Than {rules.depositorAt} Chips Deposited, Every Cashout Waits For The{' '}
                {payoutDay}.
              </p>
            </details>
          </section>
          <section className="arena-case" aria-labelledby="promo-wallet">
            <h2 className="arena-section-title" id="promo-wallet">
              My Promo Progress
            </h2>
            <p>
              Open The Wallets Tab In Your Club. Your Promo Progress Is At The Top And Shows How
              Much Is Left.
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
