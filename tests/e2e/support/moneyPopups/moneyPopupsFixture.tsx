/** Mounts one REAL money popup at a time, in the live #SmarterDesign dress. */
import '../../../../src/styles/club-engine.css';
import '../../../../src/styles/animations.css';
import '../../../../src/styles/metallic-popups.css';
import '../../../../src/styles/reducedMotion.css';
import '../../../../src/pages/TablePage.css';
import { useEffect, useState, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { ConsoleSkinProvider } from '../../../../src/components/console/consoleSkin';
import { ToastProvider } from '../../../../src/components/common/Toast';
import { ConfirmHost, confirmDialog } from '../../../../src/components/common/confirmDialog';
import { ConfirmModal } from '../../../../src/components/common/ConfirmModal';
import { BuyInModal } from '../../../../src/components/table/BuyInModal';
import RebuyModal from '../../../../src/components/table/RebuyModal';
import AddOnModal from '../../../../src/components/table/AddOnModal';
import { CashierModal } from '../../../../src/components/table/CashierModal';
import { InsuranceModal } from '../../../../src/components/table/InsuranceModal';
import { TimeBankStoreModal } from '../../../../src/components/table/TimeBankStoreModal';
import LeaveTableConfirm from '../../../../src/components/table/LeaveTableConfirm';
import HitRunLeaveConfirm from '../../../../src/components/table/HitRunLeaveConfirm';
import CashoutRequestModal from '../../../../src/components/wallet/CashoutRequestModal';
import DepositWithdrawModal from '../../../../src/components/wallet/DepositWithdrawModal';
import ChipMintModal from '../../../../src/components/wallet/ChipMintModal';
import WalletCashierModal from '../../../../src/components/wallet/WalletCashierModal';
import DisputeSubmitModal from '../../../../src/components/wallet/DisputeSubmitModal';
import { SecondFactorDialog } from '../../../../src/components/security/SecondFactorDialog';
import AgentCashoutPanel from '../../../../src/components/agent/AgentCashoutPanel';
import ChipTransferModal from '../../../../src/components/agent/ChipTransferModal';
import { UnionWalletModal } from '../../../../src/components/union/UnionWalletModal';
import { DiamondTopUpModal } from '../../../../src/components/vip/DiamondTopUpModal';
import {
  MaintenanceBreakDialogHost,
  showMaintenanceBreakDialog,
} from '../../../../src/components/tournament/maintenanceBreakDialog';
import { SpadeConsole } from '../../../../src/components/console/SpadeConsole';
import { ClubPageSection } from '../../../../src/components/club/ClubPageSection';
import { CashierActionForm } from '../../../../src/components/wallet/CashierActions';
import { CashierDialogFrame } from '../../../../src/components/wallet/CashierDialogFrame';
import DiamondWalletModal from '../../../../src/components/wallet/DiamondWalletModal';
import PlayerWalletModal from '../../../../src/components/wallet/PlayerWalletModal';
import trade from '../../../../src/pages/CashierTradePage.module.css';
import classic from '../../../../src/pages/CashierPage.module.css';
import { ANSWER_DELAY_MS, CLUB_ID, FIXTURE_USER_ID, UNION_ID } from './supabaseStub';

const no = () => undefined;
const never = () => new Promise<never>(() => undefined);
const card = (rank: string, suit: 'h' | 'd' | 'c' | 's') => ({ rank, suit });

/** A value the table hands its popup after the popup is already open. */
function Late<V>({
  first,
  then,
  children,
}: {
  first: V;
  then: V;
  children: (v: V) => ReactElement;
}) {
  const [value, setValue] = useState(first);
  useEffect(() => {
    const t = setTimeout(() => setValue(() => then), ANSWER_DELAY_MS);
    return () => clearTimeout(t);
  }, [then]);
  return children(value);
}

const mfa: any = {
  listFactors: () =>
    new Promise((r) =>
      setTimeout(() => r({ data: { totp: [], all: [] }, error: null }), ANSWER_DELAY_MS)
    ),
  enroll: async () => ({
    data: {
      id: 'f',
      totp: {
        qr_code: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg"/>',
        secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
        uri: '',
      },
    },
    error: null,
  }),
  challenge: async () => ({ data: { id: 'c' }, error: null }),
  verify: never,
  unenroll: async () => ({ data: {}, error: null }),
  getAuthenticatorAssuranceLevel: async () => ({
    data: { currentLevel: 'aal1', nextLevel: 'aal2' },
    error: null,
  }),
};

const popups: Record<string, () => ReactElement> = {
  'cash-buy-in': () => (
    <Late<number | null> first={null} then={5000}>
      {(balance) => (
        <BuyInModal
          isOpen
          onClose={no}
          onConfirm={never}
          tableName="Action NLH 1/2"
          gameType="nlh"
          minBuyIn={40}
          maxBuyIn={400}
          bigBlind={2}
          accountBalance={balance}
          onRetryBalance={no}
          countdown={60}
          cashoutRestriction={120}
          onTopUp={no}
        />
      )}
    </Late>
  ),
  'cash-buy-in-short': () => (
    <Late<number | null> first={null} then={3}>
      {(balance) => (
        <BuyInModal
          isOpen
          onClose={no}
          onConfirm={never}
          tableName="Action NLH 1/2"
          gameType="nlh"
          minBuyIn={40}
          maxBuyIn={400}
          bigBlind={2}
          accountBalance={balance}
          onTopUp={no}
          diamondGamesClubId={CLUB_ID}
          onPlayDiamonds={no}
          isWaitlistSeatOffer
          onPassSeat={no}
          onLeave={no}
        />
      )}
    </Late>
  ),
  'cash-rebuy': () => (
    <Late<number | null> first={null} then={5000}>
      {(balance) => (
        <BuyInModal
          isOpen
          purchaseKind="rebuy"
          onClose={no}
          onConfirm={never}
          tableName="Action NLH 1/2"
          gameType="nlh"
          minBuyIn={40}
          maxBuyIn={400}
          bigBlind={2}
          accountBalance={balance}
          countdown={60}
          onTopUp={no}
          onLeave={no}
        />
      )}
    </Late>
  ),
  'tournament-rebuy': () => (
    <Late<string | null>
      first={null}
      then="Your Rebuy Was Not Confirmed. Nothing Was Charged. Please Try Again Before The Clock Runs Out."
    >
      {(message) => (
        <RebuyModal
          isOpen
          arenaAsset="chips"
          rebuyCost={10}
          rebuyFee={1}
          rebuyChips={10000}
          walletBalance={3}
          onConfirm={no}
          onClose={no}
          isProcessing={false}
          errorMessage={message}
          diamondGamesClubId={CLUB_ID}
          onPlayDiamonds={no}
        />
      )}
    </Late>
  ),
  'add-on': () => (
    <Late first={0} then={500}>
      {(balance) => (
        <AddOnModal
          isVisible
          arenaAsset="chips"
          addOnCost={1}
          addOnFee={0}
          addOnChips={20000}
          walletBalance={balance}
          timeRemaining={60}
          endsAtMs={Date.now() + 60000}
          onAccept={never}
          onDecline={no}
          diamondGamesClubId={CLUB_ID}
          onPlayDiamonds={no}
          onTopUpAccount={no}
          isFreeBuy
        />
      )}
    </Late>
  ),
  'table-top-up': () => (
    <Late<number | null> first={null} then={5000}>
      {(balance) => (
        <CashierModal
          isOpen
          onClose={no}
          onAddChips={never}
          currentStack={120}
          accountBalance={balance}
          onRetryBalance={no}
          minBuyIn={40}
          maxBuyIn={400}
          maxStack={400}
        />
      )}
    </Late>
  ),
  insurance: () => (
    <InsuranceModal
      isOpen
      onClose={no}
      onAccept={never}
      onDecline={no}
      onDeclineForHand={no}
      onEvCashout={never}
      enableEvCashout
      timeRemaining={20}
      offer={
        {
          maxCoverage: 300,
          equityPercent: 82,
          premiumRate: 0.2,
          potAmount: 300,
          yourStack: 0,
          opponentStack: 0,
          yourCards: [card('A', 'h'), card('A', 's')],
          opponentCards: [card('K', 'h'), card('K', 's')],
          board: [card('2', 'c'), card('7', 'd'), card('9', 's'), card('3', 'h')],
          outs: [card('K', 'd'), card('K', 'c')],
          outPct: 4.5,
        } as any
      }
    />
  ),
  'time-bank': () => (
    <Late<number | null> first={null} then={4000}>
      {(d) => (
        <TimeBankStoreModal
          open
          onClose={no}
          diamondCost={50}
          banksRemaining={1}
          diamondBalance={d}
          onPurchase={never}
        />
      )}
    </Late>
  ),
  'leave-table': () => (
    <LeaveTableConfirm
      isOpen
      currentStack={412.5}
      tableName="Action NLH 1/2"
      onConfirm={never}
      onCancel={no}
    />
  ),
  'hit-and-run': () => <HitRunLeaveConfirm handsRemaining={7} onStay={no} onLeave={never} />,
  'cash-out': () => (
    <CashoutRequestModal
      isOpen
      onClose={no}
      playerId={FIXTURE_USER_ID}
      clubId={CLUB_ID}
      currentBalance={5000}
      minCashout={20}
      pendingRakeback={12.5}
    />
  ),
  deposit: () => (
    <DepositWithdrawModal
      isOpen
      onClose={no}
      mode="deposit"
      userId={FIXTURE_USER_ID}
      currentBalance={5000}
    />
  ),
  withdraw: () => (
    <DepositWithdrawModal
      isOpen
      onClose={no}
      mode="withdraw"
      userId={FIXTURE_USER_ID}
      currentBalance={5000}
    />
  ),
  'chip-mint': () => <ChipMintModal isOpen onClose={no} clubId={CLUB_ID} />,
  'wallet-cashier': () => <WalletCashierModal isOpen onClose={no} clubId={CLUB_ID} role="owner" />,
  'diamond-wallet': () => <DiamondWalletModal isOpen cashierDialog onClose={no} />,
  'diamond-send': () => <DiamondWalletModal isOpen onClose={no} />,
  'union-send': () => popups['union-wallet'](),
  'player-wallet': () => <PlayerWalletModal isOpen onClose={no} clubId={CLUB_ID} />,
  'chip-transfer': () => <ChipTransferModal isOpen onClose={no} clubId={CLUB_ID} />,
  'union-wallet': () => (
    <UnionWalletModal
      isOpen
      onClose={no}
      unionId={UNION_ID}
      walletKey={'promo_wallet' as any}
      walletLabel="Promo Wallet"
      balance={9000}
      onMint={no}
    />
  ),
  'diamond-top-up': () => <DiamondTopUpModal isOpen onClose={no} />,
  'confirm-modal': () => (
    <ConfirmModal
      isOpen
      onConfirm={no}
      onCancel={no}
      title="Send Chips"
      variant="danger"
      confirmText="Send"
      message={'Send 25,000 Chips To Fixture Player 1 From The Club Bank. '.repeat(6)}
    />
  ),
  'confirm-dialog': () => <ConfirmHost />,
  'maintenance-break': () => <MaintenanceBreakDialogHost />,
  dispute: () => <DisputeSubmitModal isOpen onClose={no} clubId={CLUB_ID} defaultAmount={250} />,
  'second-factor': () => <SecondFactorDialog mfa={mfa} purpose="enrol" onDone={no} />,
};
/* These five are written inside their page rather than in a component of their
   own, so the fixture repeats the page's boxes around the REAL console, form and
   stylesheet. tests/money-popups-hold-their-actions.law.test.ts pins the boxes. */
const facts = (n: number) => (
  <Late first={2} then={n}>
    {(count) => (
      <>
        {Array.from({ length: count }, (_, i) => (
          <p key={i}>
            Fixture Fact {i + 1}: 25,000 Chips To Fixture Player {i + 1}
          </p>
        ))}
      </>
    )}
  </Late>
);
const plates = (label: string) => ({
  secondary: { label: 'Cancel', onClick: no },
  primary: { label, onClick: no },
});
popups['seat-buy-in'] = () => (
  <div className="seat-buyin-confirm">
    <div className="seat-buyin-confirm__card sc-held">
      <SpadeConsole
        as="div"
        onClose={no}
        eyebrow="Seat 1"
        title="Buy In"
        pill="45 Sec"
        plates={plates('Buy In')}
      >
        {facts(9)}
      </SpadeConsole>
    </div>
  </div>
);
popups['trade-dialog'] = () => (
  <div className={trade.page}>
    <div className={trade.modalOverlay}>
      <div
        className={`${trade.consoleDialog} ${trade.formDialog}`}
        data-popup-chassis="none"
        role="dialog"
      >
        <CashierActionForm
          onClose={no}
          eyebrow="Funding Request"
          title="Request Chips"
          pill="Ready"
          plates={plates('Send Request')}
          className={trade.actionForm}
        >
          <div className={trade.glass}>{facts(16)}</div>
        </CashierActionForm>
      </div>
    </div>
  </div>
);
/* The held Cashier dialog with more rows than any screen has room for. */
popups['cashier-dialog'] = () => (
  <div className={trade.page}>
    <div className={trade.modalOverlay}>
      <div
        className={`${trade.consoleDialog} ${trade.formDialog} sc-held`}
        data-popup-chassis="none"
        role="dialog"
      >
        <CashierDialogFrame
          onClose={no}
          eyebrow="Diamond Wallet"
          title="Send Diamonds"
          pill="Friends"
          help="Fixture Help"
          plates={plates('Buy Diamonds')}
        >
          {facts(24)}
        </CashierDialogFrame>
      </div>
    </div>
  </div>
);
popups['trade-cash-out-queue'] = () => (
  <div className={trade.page}>
    <div className={trade.modalOverlay}>
      <div className={`${trade.consoleDialog} sc-held`} role="dialog">
        <AgentCashoutPanel clubId={CLUB_ID} eyebrow="Club Cashier" onClose={no} />
      </div>
    </div>
  </div>
);
popups['trade-send'] = () => (
  <div className={trade.page}>
    <div className={trade.modalOverlay}>
      <div className={`${trade.consoleDialog} ${trade.formDialog}`} role="dialog">
        <CashierActionForm
          onClose={no}
          eyebrow="1 Player"
          title="Send Out"
          pill="Ready"
          className={trade.actionForm}
          plates={plates('Send 25,000 Chips')}
        >
          <div className={trade.glass}>{facts(16)}</div>
        </CashierActionForm>
      </div>
    </div>
  </div>
);
popups['cashier-confirm-send'] = () => (
  <div className={classic.page}>
    <div className={classic.modalOverlay}>
      <div className={classic.consoleDialog} role="dialog">
        <ClubPageSection
          onClose={no}
          eyebrow="Protected Transfer"
          title="Confirm Transfer"
          subtitle="25,000 Chips To Fixture Player 1"
          pill="Verify"
          className="arena-case arena-transfer-review"
          plates={plates('Confirm Send')}
        >
          {facts(4)}
        </ClubPageSection>
      </div>
    </div>
  </div>
);
/** Waits for a control the popup prints late, then presses it. */
const press = (find: () => HTMLElement | undefined) => {
  const t = setInterval(() => {
    const el = find();
    if (!el || (el as HTMLButtonElement).disabled) return;
    clearInterval(t);
    el.click();
  }, 40);
  setTimeout(() => clearInterval(t), 3000);
};
const button = (text: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
const after: Record<string, () => void> = {
  'diamond-wallet': () => <DiamondWalletModal isOpen cashierDialog onClose={no} />,
  'diamond-send': () => press(() => button('Send Diamonds')),
  'union-send': () => {
    press(() =>
      [...document.querySelectorAll('button')].find((b) => /Fixture/.test(b.textContent ?? ''))
    );
    press(() => button('Send Out'));
  },
  'confirm-dialog': () =>
    void confirmDialog({
      title: 'Send Chips',
      message: 'Send 25,000 Chips To Fixture Player 1 From The Club Bank. '.repeat(6),
      confirmText: 'Send',
    }),
  'maintenance-break': () =>
    showMaintenanceBreakDialog({ tournamentName: 'Prime Time Free Buy (NLH)', onRetry: no } as any),
};

(window as any).moneyPopups = Object.keys(popups);
let open: Root | null = null;
(window as any).openMoneyPopup = (name: string) => {
  open?.unmount();
  document.getElementById('root')!.innerHTML = '<div></div>';
  open = createRoot(document.getElementById('root')!.firstElementChild!);
  open.render(
    <ConsoleSkinProvider value="smarterdesign">
      <ToastProvider>
        <MemoryRouter>{popups[name]()}</MemoryRouter>
      </ToastProvider>
    </ConsoleSkinProvider>
  );
  setTimeout(() => after[name]?.(), 50);
};
