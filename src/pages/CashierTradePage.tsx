import { PromoGrantImpact } from '../components/promo/PromoGrantImpact';
import { usePlayerMessage } from '../components/club/usePlayerMessage';
import { PlayerMessageButton } from '../components/club/PlayerMessageButton';
import PromoChipRulesLink from '../components/legal/PromoChipRulesLink';
import { useOwnerClaimMemberSearch } from '../hooks/useOwnerClaimMemberSearch';
import OwnerWalletClaims from '../components/wallet/OwnerWalletClaims';
import { safeErrorMessage } from '../utils/safeErrorMessage';
import {
  memberClaimRpc,
  ownerClaimAmount,
  ownerClaimExactInput,
  ownerClaimReceipt,
  findOpenOwnerClaim,
  isOpenClaimExistsRefusal,
  ownerClaimReplacesMessage,
  ownerClaimCents,
  planInstantClaim,
  instantClaimPreview,
  type OpenOwnerClaimSummary,
  type OwnerClaimReceipt,
  type ClaimSource,
  OWNER_CLAIM_SOURCES,
  CLAIM_SOURCE_LABELS,
  preferredClaimSource,
  fundedClaimAlternative,
  claimAlternativeMessage,
} from '../services/ownerWalletClaim';
import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';
import CashierActions, {
  CashierActionForm,
  type CashierAction,
} from '../components/wallet/CashierActions';
// The shared arena kit: arena-ops-primary lights a group's one primary key.
import '../components/ops/ArenaOps.css';
import { BUY_IN_LADDER } from '../utils/buyIn';
import { sanitizePostgrestFilterValue } from '../utils/postgrestFilter';
import PromoChipRulesHelp from '../components/wallet/PromoChipRulesHelp';
import { usePlayerPreference } from '../hooks/usePlayerPreference';
import {
  SEND_SOURCE_LABELS,
  SEND_DESTINATION_LABELS,
  canSendPromoTicket,
  preferredSendSource,
  recipientSendWallets,
  sendSourceBalancesRead,
  type SendSource,
  type SendDestination,
} from '../utils/cashierSendWallets';
import { useMasterBusChannel } from '../hooks/useMasterBusChannel';
import CashierConservationReport from '../components/wallet/CashierConservationReport';
import CashierPendingOperations from '../components/wallet/CashierPendingOperations';
import {
  reserveCashierWalletOperation,
  clearCashierWalletOperation,
  releaseCashierWalletOperationInFlight,
} from '../services/CashierWalletRecovery';
import {
  confirmDuplicateCashierBatchSend,
  confirmDuplicateCashierSend,
  confirmDuplicateScopedMovement,
  recordRecentCashierSend,
} from '../services/cashierDuplicateSendGuard';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  CASHIER — TRADE VIEW (Dan 2026-08-21, PokerBros reference build)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The cashier the way an agent actually works it:
 *
 *   Header    « CASHIER  [CLUB Choose] — entity switcher listing EVERY club wallet
 *             plus unions the viewer owns (never admin-only treasuries), with balances (Dan: "I also own
 *             the midway union... show wallets for all the clubs, unions a
 *             user is a part of").
 *   Tabs      Trade | Transaction History | Leaderboard Record | Chip Request
 *   Strip     Your Chip Balance · Agency Players Balance · Available Chips (+)
 *   List      the viewer's DOWNLINE (whole club for owners/admins, assigned
 *             players for agents) with live balances, search, group-by-role,
 *             sort, and multi-select.
 *   Footer    Direct transfer actions for the selection — pinned to the bottom.
 *
 * ── THE MONEY PATH (Dan 2026-08-25, binding) ────────────────────────────────
 *
 * "IT SHOULD BE REMOVING OR ADDING TO PLAYER WALLET DIRECTLY, AND SENT FROM AND
 *  DEPOSITING INTO AGENT WALLETS. THE CLAWBACK IS ONLY IN EFFECT FOR THE FIRST
 *  10 MINUTES WHEN CHIPS ARE SENT, AND AGENT CAN ONLY REMOVE CHIPS IF REQUESTED
 *  BY THE PLAYER AFTER THAT."
 *
 * So the AGENT WALLET (agents.agent_wallet_balance) is the source and the
 * destination, exactly as the Club Bank Cashier already works:
 *
 *   Send Out   → fn_agent_wallet_send        debits the caller's agent wallet,
 *                                            credits the recipient's player
 *                                            wallet (or an agent's own float),
 *                                            writes one chip_transactions row,
 *                                            idempotent on p_op_id, stamps
 *                                            reversible_until = now() + 10 min
 *   Claim Back → fn_agent_wallet_claim_back  anchored on ONE originating send,
 *                                            refused by the DATABASE's clock
 *                                            once the ten minutes have passed
 *   The list   → fn_agent_wallet_reversible  what is still claimable, with the
 *                                            countdown computed server-side
 *
 * This page used to call fn_cashier_send_chips / fn_cashier_claim_back, which
 * moved club_members.chip_balance ↔ club_members.chip_balance and never touched
 * an agent wallet at all - a second, older money path beside the cashier modal's
 * one. The send carried no idempotency key whatsoever; the claim carried a key
 * in a convention nothing else uses and had no ten minute anchor, so an agent
 * could pull chips off a player days later with no cash out request.
 *
 * AFTER THE WINDOW CLOSES there is exactly one way chips leave a player: the
 * player's own cash out request (fn_cashout_request → approve / deny). The UI
 * says so rather than offering a control the server would refuse.
 *
 * The recipient list is fn_club_cashier_members - the SAME downline edge
 * fn_agent_wallet_send refuses on, so the list and the refusal cannot disagree.
 *
 * The role-gated wallet forms open inline on this club cashier. The old
 * wallet bookmark redirects here and preserves its table context.
 */

import { useRecentRecipients } from '../hooks/useRecentRecipients';
import { readClubMinCashoutSetting } from '../lib/clubMinCashout';
import CashoutRequestModal from '../components/wallet/CashoutRequestModal';
import AgentCashoutPanel from '../components/agent/AgentCashoutPanel';
import { useClubPendingCashouts } from '../hooks/useClubPendingCashouts';
import { useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef } from 'react';
import { PlayerTableButton } from '../components/club/PlayerTableButton';
import { PlayerLocationStrip } from '../components/club/PlayerLocationStrip';
import {
  type LiveFilter,
  cashRollup,
  filterByLiveBy,
  liveFilterCountsBy,
  pageNotReported,
  readsWholeClubLocations,
} from '../lib/rosterLiveView';
import { attentionFromKey } from '../lib/rosterAttention';
import { deskAttention, deskLiveStates, deskRowId } from '../lib/deskLiveView';
import { useJustSatClock } from '../hooks/useJustSatClock';
import {
  PlayerAttentionTags,
  PlayerCashRollup,
  PlayerLiveKeys,
} from '../components/club/PlayerLiveExtras';
import { type OnlineLocations, watchClubOnlineLocations } from '../lib/clubOnlineLocations';
import '../components/club/PlayerCards.css';
import { useClubLiveSeats, useLoadedPresence } from '../hooks/useRosterLiveOrder';
import { recheckClubLiveSeats, type LiveSeat } from '../lib/clubLiveSeats';
import {
  WATCH_CLOSED_MESSAGE,
  WATCH_ERROR_MESSAGE,
  WATCH_LEFT_MESSAGE,
  watchMemberTable,
} from '../components/club/watchMemberTable';
const NO_CARD_LOCATIONS: OnlineLocations = new Map();
const NO_CARD_SEATS: readonly LiveSeat[] = [];
import { clubLevel, roleLabel, roleRank, type ClubRole } from '../types/clubRoles';
import { Link, Navigate, useParams, useNavigate, useLocation } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { resolveClubLogoUrl } from '../utils/clubLogo';
import { useAuthUser } from '../hooks/useAuthUser';
import { useCashoutScope, useCashoutScopeKey } from '../hooks/useCashoutScope';
import {
  readClubWeeklyStatements,
  formatWeeklyChipsForDisplay,
  CLUB_WEEKLY_STATEMENT_LIMIT,
  type ClubWeeklyStatement,
} from '../services/ClubWeeklyAccountingReader';
import { resolveClubUUID, isUUID } from '../utils/clubIdResolver';
import { reportError } from '../utils/errorReporter';
import {
  closeUnpostedCashierSend,
  CASHIER_SEND_REVIEW_MS,
} from '../services/CashierDurableRecovery';
import { cashierReasonCode, recordCashierOperation } from '../services/CashierOperationsTelemetry';

function recordCashierBlockedSubmit(params: {
  userId: string | null | undefined;
  clubId: string | null | undefined;
  operation: 'send' | 'ticket';
  itemCount: number;
  reason: string;
}): void {
  const count = Math.max(1, Math.round(params.itemCount) || 1);
  recordCashierOperation({
    userId: params.userId,
    clubId: params.clubId,
    event: 'batch_failed',
    operation: params.operation,
    itemCount: count,
    successCount: 0,
    failureCount: count,
    reasonCode: `blocked:${params.reason}`,
  });
}
import {
  cashierReceiptText,
  clearCashierChipRequestOperation,
  copyCashierText,
  readCashierTransferRecoveries,
  readReservedCashierTransfers,
  readCashierTransferRecovery,
  readCashierTransferRecoveryBySubmission,
  readCashierOnlineState,
  reserveCashierChipRequestOperation,
  reserveDurableCashierTransfer,
  restoreDurableCashierTransfers,
  updateDurableCashierTransfer,
  clearDurableCashierTransfer,
  type CashierTransferRecovery,
} from '../services/CashierResilience';
import { masterBus } from '../core/MasterBus';
import { useToast } from '../components/common/Toast';
import WalletCashierModal from '../components/wallet/WalletCashierModal';
import { CashierVaultIcon } from '../components/wallet/CashierVaultIcon';
import CashierMyWallets from '../components/wallet/CashierMyWallets';
import { CashierRecipientTickets } from '../components/wallet/CashierRecipientTickets';
import { useRecipientTickets } from '../hooks/useRecipientTickets';
import { CashierFrameBalance } from '../components/wallet/CashierFrameBalance';
import DataHelpTip from '../components/club/DataHelpTip';
import DiamondWalletTransfer from '../components/wallet/DiamondWalletTransfer';
import { DEFAULT_CASHIER_WALLET, secondsLeftFromServer } from '../components/wallet/cashierModes';
import { sendKindLine } from '../components/wallet/sendKind';
import {
  canSeeClubBank,
  canHoldAgentWallet,
  holdsPlayerWallet,
} from '../components/wallet/walletRows';
import {
  describeChipTransaction,
  ledgerDirection,
  presentChipTransaction,
  thirdPartySender,
  walletRoute,
  ledgerDisplaySign,
  ledgerRowTitle,
} from '../components/wallet/describeChipTransaction';
import { cashierLedgerUuid, cashierTicketTransactionId } from '../utils/cashierReceiptHistory';
import { downloadCsv, toCsv } from '../utils/downloadCsv';
import { cashoutStatusLabel, waitingFor } from '../utils/cashoutStatus';
import styles from './CashierTradePage.module.css';
import { parseTicketExpiryCountdown, isUnionPromoTicketNote } from '../utils/promoTicketExpiry';
import dockStyles from './CashierSelectionDock.module.css';
import { useCashierDialogViewport } from '../hooks/useCashierDialogViewport';
import {
  beginCashierFormTiming,
  recordCashierFormReady,
  type CashierFormTiming,
} from '../lib/cashierFormTiming';
import { playerDisplayName, PLAYER_NAME_COLUMNS } from '../utils/playerDisplayName';
import { selectTextTwins } from '../services/ClubRosterService';
import {
  compareCashierRoster,
  CASHIER_ROSTER_SELECT,
  DEFAULT_CASHIER_ROSTER_SORT,
  exactDecimalText,
  mapCashierRoster,
  mapCashierRosterSortKeys,
  nextCashierRosterSort,
  sortCashierRosterMatches,
  type CashierRosterRpcRow,
  type CashierRosterSort,
  type CashierRosterSortKeys,
  type DownlineRow,
} from '../lib/cashierRoster';
import { UnionService } from '../services/UnionService';
import { unionRouteRef } from '../utils/unionIdResolver';
import { rememberLastClub } from '../utils/clubQuickLink';
import { CashierWorkspace } from '../components/wallet/CashierWorkspace';
import { useFitText } from '../components/lobby/game-cards/useFitText';
import {
  agentTransferLimit,
  claimReturnWallets,
  CLAIM_DESTINATION_LABELS,
  type ClaimDestination,
} from '../components/wallet/claimReturnWallets';
import { useScopedRosterWinLoss } from '../hooks/useRosterWinLoss';
import LiveNowStrip from '../components/club/LiveNowStrip';
import {
  compactChips,
  figureDigits,
  formatWalletChips,
  feeFigure,
  winLossChips,
} from '../utils/format';
import {
  exactChipFigure,
  parseTradeAmount,
  sumChips,
  formatCashierAmountInput,
  cashierAmountInputValue,
  chipCents,
} from '../utils/cashierAmount';
import { titleCase } from '../utils/titleCase';
import { handleAvatarImageError, getAvatarWithFallback } from '../utils/avatarGenerator';
import { readCashierBalances } from '../services/cashierBalanceRead';
import {
  buildTournamentTicketItem,
  tournamentTicketIdempotencyKey,
  type TicketableTournament,
} from '../services/CashierTournamentTickets';
import {
  cashierBatchAmounts,
  cashierBatchAcknowledgement,
  cashierBatchReceiptText,
  mergeCashierBatchReceiptRows,
  type CashierBatchReceiptRow,
} from '../utils/cashierBatch';
import { chipKindWord } from '../utils/chipKindWord';
import { isPlatformFrozenError, PLATFORM_FROZEN_MESSAGE } from '../utils/platformFrozen';
import { useMaintenanceBreak } from '../hooks/useMaintenanceBreak';
import {
  announceTicketsChanged,
  cleanTicketReason,
  readTicketBook,
  setTicketSendLimit,
  ticketReasonError,
  TICKET_REASON_MAX,
  type TicketBook,
} from '../services/CashierTicketBook';

// ─── Types ───────────────────────────────────────────────────────────────────

interface Membership {
  clubUuid: string;
  clubCode: number | null;
  slug: string | null;
  name: string;
  logoUrl: string | null;
  role: string;
  chipBalance: number;
  entityType: 'club' | 'union';
}

/**
 * One agent wallet send still inside its ten minute window, straight off
 * fn_agent_wallet_reversible. `seconds_left` is computed by the DATABASE, so a
 * phone with a skewed clock cannot offer a claim the server will refuse.
 */
interface ReversibleSend {
  transaction_id: string;
  to_user_id: string;
  to_name: string;
  amount: number;
  claimed_back: number;
  remaining: number;
  destination: string;
  created_at: string;
  reversible_until: string;
  seconds_left: number;
}

// A membership row means "in this club". The column carries two words for it:
// everything created before 2026-07-22 says 'approved', everything since says
// 'active', and 1,480 of the 1,499 rows in production are the older word. Every
// other query in this codebase asks for BOTH - this page asked for 'active'
// alone, which is why a 588-member club showed 11 people and an owner's
// assigned horses vanished. Named once here so the next screen copies the set
// rather than one of its halves.
const MEMBER_IN_CLUB = ['active', 'approved'];

/**
 * PostgREST caps a response at 1,000 rows, and `.in('id', [...])` with ten
 * thousand ids is a URL no proxy will carry. The v2 roster RPC joins the horse
 * flag server-side so the cashier paints from a single scoped response.
 */

interface TradeRecordRow {
  id: string;
  createdAt: string;
  type: string;
  amount: number;
  /** The amount as the exact decimal text the ledger holds, for display. */
  amountText?: string;
  /** Relative to the viewer; managed means neither party is the viewer. */
  direction: 'in' | 'out' | 'managed';
  counterparty: string;
  /** Both a sender and a recipient member: only then is it a member-to-member transfer. */
  twoSided?: boolean;
  /**
   * Dan 2026-09-02: a ledger line must say which wallet the chips left and
   * which they entered, whatever the role. "Agent Wallet To Player Wallet".
   * Null when the row is not a wallet move (a buy-in, rake, a payout).
   */
  route: string | null;
  /** The full sentence for the receipt: "KINGFISH Sent 500 From ... To ...". */
  narrative: string | null;
  /**
   * The row's line when it is a cash-out leg ("You Accepted Golddigger's
   * Cash-Out"), so a request never reads as a transfer to the agent it was
   * sent to. Null for every other kind.
   */
  title?: string | null;
  /**
   * The sign printed beside the figure (ledgerDisplaySign, Dan 2026-11-13):
   * the viewer's own rows by direction, a club-book row by the member whose
   * wallet moved, so a player's cash-out reads -400.
   */
  sign?: '+' | '-' | '';
  /** A cash-out leg's request status: pending while it waits for a decision. */
  requestStatus?: string | null;
  requestCreatedAt?: string | null;
  /** The cash-out invoice this leg is documented by (CA-YYYY-NNNNNNNN). */
  invoiceNumber?: string | null;
}

interface ChipRequestRow {
  id: string;
  requesterId: string;
  requesterName: string;
  amount: number;
  note: string | null;
  status: string;
  createdAt: string;
  mine: boolean;
}

/**
 * One tournament ticket this viewer can act on (audit 2026-08-26). Tickets
 * were issued into a void: fn_redeem_tournament_ticket and
 * fn_cancel_tournament_ticket existed and NOTHING called them, so the
 * escrowed value left the issuer on Send Ticket and was unreachable forever.
 * The Tickets tab is that missing surface. `held` rows carry Redeem; rows the
 * viewer issued carry Cancel while still unredeemed.
 */
interface TicketRow {
  id: string;
  value: number;
  note: string | null;
  status: string;
  /** wallet_chips tickets are cashable; tournament_entry_only tickets are not. */
  redemptionMode: string;
  createdAt: string;
  holderId: string;
  issuedById: string;
  /** The counterparty: issuer for a held ticket, holder for an issued one. */
  otherName: string;
  held: boolean;
  /** Issued from the issuer's promo wallet; a cancel returns it there. */
  promo: boolean;
}

/** The note fn_cashier_promo_ticket_send writes on a promo funded ticket (20261113021529). */
const PROMO_TICKET_NOTE = 'Promo Cashier Ticket';

/** A function the database does not have yet (PostgREST PGRST202, Postgres 42883). */
const missingFunction = (error: { code?: string } | null) =>
  error?.code === 'PGRST202' || error?.code === '42883';

/**
 * Take a ticket back with the reason its holder will be told (Dan
 * 2026-12-10). fn_cashier_cancel_ticket_with_reason moves the escrow through
 * the same fn_cancel_tournament_ticket as before, keeps the reason and sends
 * the holder a notice. Only while that door is not installed yet does the
 * take-back fall back to the plain door, without the reason.
 */
async function cancelTicketDoor(ticketId: string, reason: string) {
  const reasoned = await supabase.rpc('fn_cashier_cancel_ticket_with_reason', {
    p_ticket_id: ticketId,
    p_reason: cleanTicketReason(reason),
  });
  if (!missingFunction(reasoned.error)) return { ...reasoned, reasonKept: true };
  const plain = await supabase.rpc('fn_cancel_tournament_ticket', { p_ticket_id: ticketId });
  return { ...plain, reasonKept: false };
}
/** How many under-allowance players the promo dialog names before "And N More". */
const PROMO_SHORTFALL_NAMES = 5;

type InvoiceRow = ClubWeeklyStatement;

type TabKey = 'wallets' | 'trade' | 'record' | 'leaderboard' | 'request' | 'tickets';

/* Transaction amounts and aggregates retain the console reading. Wallet
   balances use formatWalletChips explicitly: exact cents at every magnitude. */
const fmt = compactChips;

/**
 * The ledger note on every Send Out row (regression review 2026-10-10, G-07).
 * It was `Cashier Send Out ${submissionId}`, which printed a UUID into the
 * recipient's ledger, CSV "Note" column and player statement. The replay
 * fingerprint only needs a reason that is the same on a retry; a constant is.
 * The op_id stays the identity of each send.
 */
const CASHIER_SEND_OUT_REASON = 'Cashier Send Out';

// ─── The money dialogs' painted parts (Dan 2026-10-15) ─────────────────────
//
// "IT SHOULD SHOW THE PLAYER NAME LARGER, IT SHOULD HAVE A PROFILE IMAGE OR
//  CLUB ARENA AVATAR, THEIR CURRENT BALANCE SHOULD BE LARGER ... A VERY SIMPLE
//  SCREEN WITH NAME, PLAYER ID, AND AN ACTUAL ENTRY FIELD ... AND SHOULD ALWAYS
//  SHOW THE SENDERS BALANCE". Send Out, Claim Back and Send Ticket share these
//  three rows. Keep their portrait, balance and input zones inside the slim Arena rims.

/** The player a dialog acts on: portrait in the ring, name, number and wallet. */
function CashierPlayerCard({
  row,
  balanceLabel,
  walletControl,
  walletBalance,
}: {
  row: Pick<
    DownlineRow,
    'userId' | 'name' | 'playerNumber' | 'avatarUrl' | 'chipBalance' | 'chipBalanceText'
  >;
  balanceLabel: string;
  walletControl?: React.ReactNode;
  walletBalance?: number | null;
}) {
  const nameRef = useFitText<HTMLElement>(row.name, 1, 0.1);
  return (
    <section className={styles.playerCard} aria-label="Selected Player">
      <img
        className={styles.playerCardAvatar}
        src={getAvatarWithFallback(row.avatarUrl, row.userId, row.name || '?', 44)}
        alt=""
        onError={handleAvatarImageError}
      />
      <span className={styles.playerCardPlate}>
        <span className={styles.playerCardIdentity}>
          <strong ref={nameRef} className={styles.playerCardName}>
            {row.name}
          </strong>
          <span className={styles.playerCardId}>
            {row.playerNumber ? `ID: ${row.playerNumber}` : 'ID Unavailable'}
          </span>
        </span>
        <span className={styles.playerCardBalance}>
          <span>{balanceLabel}</span>
          {walletControl && (
            <svg className={styles.entityChevron} viewBox="0 0 12 8" aria-hidden="true">
              <path d="M1 1.5 6 6.5 11 1.5" fill="none" stroke="currentColor" strokeWidth="2" />
            </svg>
          )}
          <CashierFrameBalance
            text={
              walletBalance === null
                ? 'Unavailable'
                : formatWalletChips(walletBalance ?? row.chipBalanceText ?? row.chipBalance)
            }
          />
        </span>
      </span>
      {walletControl}
    </section>
  );
}

/** A wallet the dialog spends from or fills, with its live balance. */
function CashierWalletRow({
  label,
  balance,
  children,
}: {
  label: string;
  balance: number | null;
  children?: React.ReactNode;
}) {
  return (
    <section className={styles.walletRow} aria-label={label}>
      <span className={styles.walletRowSlot} aria-hidden="true">
        <img src={`${import.meta.env.BASE_URL}images/header-wallet-v4.png`} alt="" />
      </span>
      <span className={styles.walletRowPlate}>
        <span className={styles.walletRowLabel}>{label}</span>
        {children && (
          <svg className={styles.entityChevron} viewBox="0 0 12 8" aria-hidden="true">
            <path d="M1 1.5 6 6.5 11 1.5" fill="none" stroke="currentColor" strokeWidth="2" />
          </svg>
        )}
        <CashierFrameBalance text={balance === null ? '-' : formatWalletChips(balance)} />
      </span>
      {children}
    </section>
  );
}

// ─── Component ───────────────────────────────────────────────────────────────

/**
 * crypto.randomUUID is undefined on http origins and in Safari < 15.4.
 *
 * THE FALLBACK MUST STILL BE A UUID (2026-08-25). It used to be
 * `${Date.now()}-${random}`, which was fine while the only consumer was a text
 * idempotency key. fn_agent_wallet_send takes `p_op_id uuid`, and a non-uuid
 * there is a 22P02 from Postgres on the one call that moves the chips - on
 * exactly the browsers that have no randomUUID.
 */
/**
 * The retry key a saved ticket batch used for one recipient: a ticket into a
 * tournament is keyed to that tournament (CashierTournamentTickets), a plain
 * ticket to its value. Recovery must ask the server for the SAME key.
 */
function savedTicketKey(saved: CashierTransferRecovery, userId: string): string {
  return saved.tournamentId
    ? tournamentTicketIdempotencyKey(saved.clubId, saved.submissionId, userId, saved.tournamentId)
    : `ticket:${saved.clubId}:${saved.submissionId}:${userId}:${saved.targetAmounts?.[userId] ?? saved.amount}`;
}

async function closeSingleSend(saved: CashierTransferRecovery, reason: unknown) {
  return (
    saved.kind === 'send' &&
    saved.targetIds.length === 1 &&
    closeUnpostedCashierSend(
      saved.userId,
      saved.clubId,
      'transfer',
      saved.submissionId,
      saved.opIds[saved.targetIds[0]],
      reason
    )
  );
}

/** A receipt read is never a submission, even if no transaction is found. */
async function readOriginalReceipts(
  saved: CashierTransferRecovery,
  current: () => boolean,
  refused: Set<string>
) {
  const confirmedTargets = new Map<string, string | undefined>();
  for (let offset = 0; offset < saved.targetIds.length; offset += 25) {
    const chunk = saved.targetIds.slice(offset, offset + 25);
    const { data, error } = await supabase.rpc('fn_cashier_recovery_receipts', {
      p_club_id: saved.clubId,
      p_operation_ids: saved.kind === 'send' ? chunk.map((id) => saved.opIds[id]) : [],
      p_ticket_keys: saved.kind === 'ticket' ? chunk.map((id) => savedTicketKey(saved, id)) : [],
    });
    if (!current()) throw new Error('Cashier View Changed');
    if (error) throw error;
    if (!data || !Array.isArray(data.operations) || !Array.isArray(data.tickets))
      throw new Error('Receipt Response Missing');
    // A promo funded ticket's receipt is its promo send row, read by the
    // same retry key through its own reader.
    const promoTicket =
      saved.kind === 'ticket' && saved.source === 'promo_wallet' && !saved.tournamentId;
    if (promoTicket) {
      // The generic reader only returns cash issues. A matching key here is
      // a funding conflict, even if the promo lookup also finds a receipt.
      if (data.tickets.length) throw new Error('Conflicting Ticket Funding Source');
      const { data: promoReceipts, error: promoReceiptsError } = await supabase.rpc(
        'fn_cashier_promo_ticket_receipts',
        {
          p_club_id: saved.clubId,
          p_ticket_keys: chunk.map((id) => savedTicketKey(saved, id)),
        }
      );
      if (!current()) throw new Error('Cashier View Changed');
      if (promoReceiptsError) throw promoReceiptsError;
      if (!promoReceipts || !Array.isArray(promoReceipts.tickets))
        throw new Error('Receipt Response Missing');
      data.tickets = promoReceipts.tickets;
    }
    for (const id of chunk) {
      const matches =
        saved.kind === 'send'
          ? data.operations.filter(
              (row: { operation_id?: string }) => row.operation_id === saved.opIds[id]
            )
          : data.tickets.filter(
              (row: { ticket_key?: string }) => row.ticket_key === savedTicketKey(saved, id)
            );
      if (matches.length > 1) throw new Error('Duplicate Cashier Receipts');
      if (
        saved.kind === 'send' &&
        matches.length === 1 &&
        matches[0].receipt?.success === false &&
        matches[0].receipt.closed_without_send === true
      ) {
        if (saved.targetIds.length === 1) return 'closed_without_send' as const;
        const receipt = matches[0].receipt;
        if (receipt.refused === true && receipt.op_id === saved.opIds[id]) refused.add(id);
        continue;
      }
      if (matches.length === 1 && matches[0].receipt?.success === true) {
        if (
          saved.kind === 'ticket' &&
          (!cashierLedgerUuid(matches[0].receipt.ticket_id) ||
            !cashierTicketTransactionId(data, savedTicketKey(saved, id), promoTicket))
        )
          throw new Error('Incomplete Ticket Receipt');
        const transactionId = matches[0].receipt.transaction_id;
        confirmedTargets.set(id, typeof transactionId === 'string' ? transactionId : undefined);
      }
    }
  }
  return confirmedTargets;
}

function newOpId(): string {
  try {
    const c = globalThis.crypto as Crypto | undefined;
    if (c?.randomUUID) return c.randomUUID();
  } catch {
    /* fall through to the shim */
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/**
 * Raw Postgres enums were rendered straight at the user: "peer_transfer",
 * "awaiting_payment". Title Case them, the way ROLE_LABEL does for roles.
 */
/* The kinds read the statement's words (2026-10-17): the Trade Record printed
   "Cashout" and "Tournament Buyin" where the statement reads "Cash-Out" and
   "Tournament Buy-In". */
function txLabel(value: string | null | undefined): string {
  return value ? chipKindWord(value) : '';
}

/** The three roles that may read every transaction in the club. */
function isClubStaffRole(role: string | null | undefined): boolean {
  return role === 'owner' || role === 'co_owner' || role === 'admin';
}

/** The agent ranks, who may read their downline's transactions too. */
function isAgentRole(role: string | null | undefined): boolean {
  return role === 'super_agent' || role === 'agent' || role === 'sub_agent';
}

type HistoryBook = 'club' | 'mine' | 'downline';
type HistoryKind = 'all' | 'cashout' | 'transfer' | 'game';
type HistoryRange = 'all' | 'today' | '7d' | '30d';

const HISTORY_KINDS: ReadonlyArray<readonly [HistoryKind, string]> = [
  ['all', 'Chip Movements'],
  ['cashout', 'Cash-Outs'],
  ['transfer', 'Transfers'],
];
const HISTORY_RANGES: ReadonlyArray<readonly [HistoryRange, string]> = [
  ['today', 'Today'],
  ['7d', '7 Days'],
  ['30d', '30 Days'],
  ['all', 'All Dates'],
];

/**
 * What a history filter prints on a phone (Dan 2026-11-13: "TOO MANY WORDS
 * CUT OFF"). The full name stays the button's accessible name; the face
 * prints the short word so every chip fits one line at 320px.
 */
const HISTORY_CHIP_FACE: Readonly<Record<string, string>> = {
  'Club Transactions': 'Club',
  'My Transactions': 'Mine',
  'My Downline': 'Downline',
  'Chip Movements': 'All',
  'All Dates': 'All Time',
  'All Transactions': 'All',
  Incoming: 'In',
  Outgoing: 'Out',
};
const chipFace = (label: string): string => HISTORY_CHIP_FACE[label] ?? label;

/** The start of a date range chip, read at the moment of the request. */
function historyRangeStart(range: HistoryRange, now: Date = new Date()): string | null {
  if (range === 'all') return null;
  if (range === 'today') {
    const midnight = new Date(now);
    midnight.setHours(0, 0, 0, 0);
    return midnight.toISOString();
  }
  const days = range === '7d' ? 7 : 30;
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
}

/** The most rows one Download writes: twenty server pages. */
const HISTORY_EXPORT_CAP = 5000;

/** One Transaction History page; older pages are read by cursor, not offset. */
const HISTORY_PAGE = 50;

/**
 * fn_cashier_history_feed's columns, with the amount again as exact decimal
 * text for display (Dan 2026-11-13: real figures print whole).
 */
const HISTORY_FEED_SELECT = '*,amount_text:amount::text';

/** A row of fn_cashier_history_feed. */
interface HistoryFeedRow {
  id: string;
  created_at: string;
  transaction_type: string | null;
  amount: number | string | null;
  amount_text?: string | null;
  from_user_id: string | null;
  to_user_id: string | null;
  notes: string | null;
  metadata: Record<string, unknown> | null;
  from_name: string | null;
  to_name: string | null;
  request_status?: string | null;
  request_created_at?: string | null;
  invoice_number?: string | null;
}

/**
 * The totals strip. One wallet (the viewer, or the player picked inside a
 * downline), a downline as one group, or the whole club.
 */
type HistorySummary = { filterKey: string } & (
  | { mode: 'wallet' | 'group'; incoming: string; outgoing: string; net: string }
  | { mode: 'club'; entries: number; volume: string; cashoutsPaid: string; complete: boolean }
);

/**
 * A history total as the exact decimal text the RPC returned (`round(x, 2)::text`).
 * It never passes through a JavaScript number, so a total past 15 significant
 * digits prints digit for digit (Dan 2026-11-13: exact figures always).
 * A missing figure is unavailable, never a verified zero.
 */
function historyTotalAmount(value: unknown): string {
  const digits =
    typeof value === 'string' || typeof value === 'number' ? figureDigits(value) : null;
  if (!digits) throw new Error('Invalid history total');
  return `${digits.negative ? '-' : ''}${digits.whole}${digits.fraction ? `.${digits.fraction}` : ''}`;
}

/** A history total's sign, read from its digits, never from a rounded number. */
const totalIsNegative = (amount: string) => amount.startsWith('-');
const totalIsZero = (amount: string) => !/[1-9]/.test(amount);
const totalMagnitude = (amount: string) => amount.replace(/^-/, '');

/** A missing count is unavailable, never a verified zero. */
function historyTotalNumber(value: unknown): number {
  if (
    (typeof value !== 'number' && typeof value !== 'string') ||
    (typeof value === 'string' && value.trim() === '')
  )
    throw new Error('Invalid history total');
  const number = Number(value);
  if (!Number.isFinite(number)) throw new Error('Invalid history total');
  return number;
}

/** True when no read that started later has already painted this figure. */
/** The two ledger-read counters, advanced together. Takes the refs, so a
    cleanup that calls it reads each counter's value at cleanup time. */
function retireRecordReads(seq: { current: number }, filterEpoch: { current: number }): void {
  ++seq.current;
  ++filterEpoch.current;
}

/** The chip wallets a ticket may be paid from, in the order the form lists them. */
const TICKET_CHIP_SOURCES = ['player_wallet', 'agent_wallet'] as const;

function isNewestRead(reads: { applied: number }, started: number): boolean {
  if (started < reads.applied) return false;
  reads.applied = started;
  return true;
}

/**
 * Whether a saved filter still names something on the roster. Absence is only
 * believed from a complete roster, and stays believed while that roster is
 * read again page by page, so a retired choice cannot flicker back.
 */
function useSavedChoiceHeld<T>(choice: T, present: boolean, rosterComplete: boolean): boolean {
  const absent = useRef<{ choice: T } | null>(null);
  if (present) absent.current = null;
  else if (rosterComplete) absent.current = { choice };
  return !(absent.current && absent.current.choice === choice);
}

// Retire dialogs and read/write refs immediately when the account or route changes.
// Pending durable requests keep their original account, club and request identity.
export default function CashierTradePage() {
  const { clubId } = useParams<{ clubId: string }>();
  const { user } = useAuthUser();
  const key = useCashoutScopeKey(user?.id, clubId || '');
  const location = useLocation();
  const query = new URLSearchParams(location.search);
  if (query.has('walletTools')) {
    query.delete('walletTools');
    return (
      <Navigate
        replace
        to={{ pathname: location.pathname, search: query.toString(), hash: location.hash }}
        state={location.state}
      />
    );
  }
  return <CashierTradeWorkspace key={key} />;
}

function CashierTradeWorkspace() {
  const { clubId: clubParam } = useParams<{ clubId: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const tableId = new URLSearchParams(location.search).get('table');
  const { user, isHydrating } = useAuthUser();
  const toast = useToast();

  const [clubUuid, setClubUuid] = useState<string | null>(null);
  const [clubResolveFailed, setClubResolveFailed] = useState(false);
  const [memberships, setMemberships] = useState<Membership[]>([]);
  const [membershipsLoading, setMembershipsLoading] = useState(true);
  const [membershipsError, setMembershipsError] = useState<string | null>(null);
  const [membershipsReload, setMembershipsReload] = useState(0);
  const [pickerOpen, setPickerOpen] = useState(false);
  const clubPickerListboxId =
    pickerOpen && !membershipsLoading && !membershipsError ? 'cashier-club-picker' : undefined;
  const [myRole, setMyRole] = useState<string>('player');
  const [roleResolved, setRoleResolved] = useState(false);
  // A null choice follows the club role. A tap or a ticket link takes precedence,
  // even when it arrives before the first roster page.
  const [chosenTab, setTab] = useState<TabKey | null>(null);
  const defaultTab =
    roleResolved && (isClubStaffRole(myRole) || isAgentRole(myRole)) ? 'trade' : 'wallets';
  const tab = chosenTab ?? defaultTab;
  const preserveHistorySearchOnTabChangeRef = useRef(false);
  const prevCashierTabRef = useRef<TabKey>(tab);
  useEffect(() => {
    if (prevCashierTabRef.current !== tab) {
      prevCashierTabRef.current = tab;
      setSearch('');
      setSentSearch('');
      if (preserveHistorySearchOnTabChangeRef.current) {
        preserveHistorySearchOnTabChangeRef.current = false;
      } else {
        setRecordQuery('');
        setHistorySearch('');
      }
    } else if (preserveHistorySearchOnTabChangeRef.current) {
      preserveHistorySearchOnTabChangeRef.current = false;
    }
  }, [tab]);
  // A ticket notice links to ?tab=tickets (Dan 2026-12-10): open straight on
  // it. Tickets is in every role's tablist, so role resolution keeps it.
  const ticketsDeepLink = new URLSearchParams(location.search).get('tab') === 'tickets';
  useEffect(() => {
    if (ticketsDeepLink) setTab('tickets');
  }, [ticketsDeepLink]);
  const [rosterFiltersOpen, setRosterFiltersOpen] = useState(false);
  const [directoryCount, setDirectoryCount] = useState(0);
  const [walletsFirst, setWalletsFirst] = useState(true);
  const [cashierToolsOpen, setCashierToolsOpen] = useState(false);
  const toggleWallets = () => {
    const open = !walletsFirst || tab !== 'wallets';
    setWalletsFirst(open);
    setTab(open ? 'wallets' : defaultTab);
    setCashierToolsOpen(false);
  };

  /**
   * The viewer's own chips in this club. Null until a read answers, never 0:
   * the strip printed "Club Chips 0" while the club was still loading and
   * after a load that failed (2026-12-22).
   */
  const [myBalance, setMyBalance] = useState<number | null>(null);
  /**
   * agents.agent_wallet_balance for the viewer IN THIS CLUB - the account
   * Send Out actually spends. Null while unknown, never 0: a figure we could
   * not read must not disable a send that is in fact funded, nor authorise one
   * that is not. The pre-flight check below only refuses on a KNOWN shortfall.
   */
  const [agentWallet, setAgentWallet] = useState<number | null>(null);
  /** What a credit agent may send beyond the float; 0 for everyone else. */
  const [downline, setDownline] = useState<DownlineRow[]>([]);
  const [mineOnly, setMineOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [rosterLoadingMore, setRosterLoadingMore] = useState(false);
  const [rosterWarning, setRosterWarning] = useState<string | null>(null);
  // isMounted is an UNMOUNT guard, not a request guard. loadClub fires from
  // three places at once - the effect, every balance bus event, and after each
  // transfer - so without a version the response for the club you just left
  // can land last and paint its balances under the club you are now looking
  // at. On a page that moves chips that is not a cosmetic race.
  const loadVersion = useRef(0);
  // Each own-wallet figure is read by more than one door (the club load, the
  // wallet dialogs, the refresh after a redeem). The read that STARTED last
  // wins, so a slow older answer never repaints a balance that has since moved.
  const myBalanceReads = useRef({ started: 0, applied: 0 });
  const agentWalletReads = useRef({ started: 0, applied: 0 });
  const transferAuthorityEpoch = useRef(0);
  const memberAuthoritySnapshot = useRef<{ clubId: string; role: string; status: string } | null>(
    null
  );
  const pendingCountVersion = useRef(0);
  const heldTicketCountVersion = useRef(0);
  const reqSeqRef = useRef(0);
  const ticketSeqRef = useRef(0);
  const recordSeqRef = useRef(0);
  const recordFilterEpochRef = useRef(0);
  /** The last resolved club whose tab state is on screen (see the club reset effect). */
  const tabClubRef = useRef<string | null>(null);
  const invoiceSeqRef = useRef(0);
  /** Claim Back list guard (launch audit 2026-10-09, P-03): bumped with the rest. */
  const reversibleSeqRef = useRef(0);

  const [search, setSearch] = useState('');
  const rosterSearchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (tab !== 'trade') return;
    const focusRoster = (event: KeyboardEvent) => {
      if (
        event.key !== '/' ||
        event.defaultPrevented ||
        event.isComposing ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.repeat
      )
        return;
      if (
        event.target instanceof HTMLElement &&
        (event.target.isContentEditable ||
          event.target.closest('input, textarea, select, [role="textbox"], [role="combobox"]'))
      )
        return;
      const field = rosterSearchRef.current;
      if (
        !field ||
        !field.getClientRects().length ||
        document.querySelector('[aria-modal="true"]:not([hidden]), dialog[open]')
      )
        return;
      event.preventDefault();
      field.focus();
    };
    window.addEventListener('keydown', focusRoster);
    return () => window.removeEventListener('keydown', focusRoster);
  }, [tab]);
  const [roleFilter, setRoleFilter] = usePlayerPreference('CashierTradePage:roleFilter', 'all');
  const [groupByRole, setGroupByRole] = usePlayerPreference('CashierTradePage:groupByRole', false);
  /* Dan 2026-11-13: the roster opens on Last Transaction every visit; the
  Agent Wallet and Player Wallet buttons beside the result count sort the
  whole roster High To Low on the first tap and flip on the next. */
  const [rosterSort, setRosterSort] = useState<CashierRosterSort>(DEFAULT_CASHIER_ROSTER_SORT);
  const [rosterSortKeys, setRosterSortKeys] = useState<Map<string, CashierRosterSortKeys>>(
    () => new Map()
  );
  /** The roster the sort keys were last answered for, or null before any answer. */
  const [orderedRoster, setOrderedRoster] = useState<DownlineRow[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [visibleCount, setVisibleCount] = useState(25);

  const [records, setRecords] = useState<TradeRecordRow[]>([]);
  const [recordQuery, setRecordQuery] = useState('');
  const [recordDirection, setRecordDirection] = usePlayerPreference<'all' | 'in' | 'out'>(
    'CashierTradePage:recordDirection',
    'all'
  );
  const [recordsHasMore, setRecordsHasMore] = useState(false);
  const [recordsLoadingMore, setRecordsLoadingMore] = useState(false);
  /** Server search by name, invoice number, or exact transaction UUID. */
  const [historySearch, setHistorySearch] = useState('');
  /** One player inside an agent's downline, or null for the whole book. */
  const [historyPerson, setHistoryPerson] = usePlayerPreference<string | null>(
    'CashierTradePage:historyPerson',
    null
  );
  const [recordsReload, setRecordsReload] = useState(0);
  /* TRANSACTION HISTORY (Dan 2026-10-24): owners, co-owners and admins choose
     between every transaction in the club and their own; every other role
     reads only its own. The server enforces the same rule
     (fn_cashier_history_page), so this is a choice, never a grant. */
  const [historyScope, setHistoryScope] = usePlayerPreference<HistoryBook>(
    'CashierTradePage:historyScope',
    'club'
  );
  const [historyKind, setHistoryKind] = usePlayerPreference<HistoryKind>(
    'CashierTradePage:historyKind',
    'all'
  );
  const [historyRange, setHistoryRange] = usePlayerPreference<HistoryRange>(
    'CashierTradePage:historyRange',
    'today'
  );
  const [historyTotals, setHistoryTotals] = useState<HistorySummary | null>(null);
  const [historyTotalsState, setHistoryTotalsState] = useState<'loading' | 'ready' | 'unavailable'>(
    'loading'
  );
  const [historyExporting, setHistoryExporting] = useState(false);
  const [receipt, setReceipt] = useState<TradeRecordRow | null>(null);
  const [receiptHistoryLoading, setReceiptHistoryLoading] = useState(false);
  const receiptHistoryRequest = useRef<object | null>(null);
  const receiptHistoryPanel = useRef<HTMLElement>(null);
  const focusReceiptHistory = useRef(false);
  useLayoutEffect(() => {
    if (tab === 'record' && focusReceiptHistory.current) {
      focusReceiptHistory.current = false;
      receiptHistoryPanel.current?.focus();
    }
  }, [tab, historySearch]);
  const [isOnline, setIsOnline] = useState(readCashierOnlineState);
  /* THE BREAK IS NOT A FAILURE (2026-10-16). Dan pressed Confirm three times
     inside the :55 break, Postgres refused each send, and the page called it
     "Transfer Failed". While the platform is frozen the money controls wait
     and say why; the database stays the authority either way. */
  const { maintenanceBreak } = useMaintenanceBreak();
  const breakFrozen =
    maintenanceBreak.active &&
    ['counting_down', 'finalizing', 'resuming'].includes(maintenanceBreak.phase);
  const [lastVerifiedAt, setLastVerifiedAt] = useState<number | null>(null);
  const [reconciling, setReconciling] = useState(false);
  const reconcilingRef = useRef(false);
  // Dan 2026-08-21: the three tabs/buttons that used to say "coming soon" are
  // real features now (chip_requests + tournament_tickets, migration 20260821).
  const [requests, setRequests] = useState<ChipRequestRow[]>([]);
  const [requestsLoading, setRequestsLoading] = useState(false);
  const [requestsError, setRequestsError] = useState<string | null>(null);
  /** Which request row is mid-RPC. Approving one MOVES CHIPS. */
  const [respondingId, setRespondingId] = useState<string | null>(null);
  const respondingRef = useRef(false);
  const [asking, setAsking] = useState(false);
  const askingRef = useRef(false);
  const [invoices, setInvoices] = useState<InvoiceRow[]>([]);
  const [invoicesLoading, setInvoicesLoading] = useState(false);
  const [invoicesError, setInvoicesError] = useState<string | null>(null);
  /** Bumped by Retry; the invoice fetch lives inline in an effect. */
  const [invoicesReload, setInvoicesReload] = useState(0);
  const weeklyReadScope = useCashoutScope(user?.id, JSON.stringify([clubParam, clubUuid]));
  const invoiceReadScopeRef = useRef<(() => boolean) | null>(null);
  // The Tickets tab (audit 2026-08-26). See TicketRow for why it exists.
  const [tickets, setTickets] = useState<TicketRow[]>([]);
  const [ticketsLoading, setTicketsLoading] = useState(false);
  const [ticketsError, setTicketsError] = useState<string | null>(null);
  /** Which ticket row is mid-RPC. Redeeming or cancelling MOVES CHIPS. */
  const [ticketActingId, setTicketActingId] = useState<string | null>(null);
  const ticketActingRef = useRef(false);
  /** Unredeemed tickets in the viewer's hand. Drives the Tickets tab badge. */
  const [heldTicketCount, setHeldTicketCount] = useState(0);
  /** Chip value of those tickets, shown on the Tickets key. Null = not read. */
  const [heldTicketValue, setHeldTicketValue] = useState<number | null>(null);
  /** The viewer's ticket book (fn_cashier_ticket_book). Null = not read. */
  const [ticketBook, setTicketBook] = useState<TicketBook | null>(null);
  const ticketBookSeqRef = useRef(0);
  /** The issued ticket whose take-back form is open, and its reason. */
  const [takeBackId, setTakeBackId] = useState<string | null>(null);
  const [takeBackReason, setTakeBackReason] = useState('');
  const [sentSearch, setSentSearch] = useState('');
  const [limitDraft, setLimitDraft] = useState('');
  const [limitSaving, setLimitSaving] = useState(false);
  const [askOpen, setAskOpen] = useState(false);
  const [askAmount, setAskAmount] = useState('');
  const [askNote, setAskNote] = useState('');
  const [recordsLoading, setRecordsLoading] = useState(false);
  const [recordsError, setRecordsError] = useState<string | null>(null);
  const [diamondSending, setDiamondSending] = useState(false);
  const [externalClaimMember, setExternalClaimMember] = useState<{
    club: string | null;
    actor?: string;
    row: DownlineRow;
  } | null>(null);
  const [memberClaimSearch, setMemberClaimSearch] = useState('');
  const [claimRecipient, setClaimRecipient] = useState<string | null>(null);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [amountModal, setAmountModal] = useState<'send' | 'ticket' | 'diamonds' | null>(null);
  /**
   * CLAIM BACK IS NO LONGER AN AMOUNT AGAINST A SELECTION.
   *
   * It is anchored on ONE send this agent made inside the last ten minutes, so
   * the modal lists those sends rather than asking for a number. Anything older
   * cannot be clawed back at all - the player has to request a cash out - and
   * the empty state says exactly that instead of offering a control the server
   * would refuse.
   */
  const [claimOpen, setClaimOpen] = useState(false);
  // Event ids survive only for exact replay of previously submitted tickets.
  const [ticketTournamentId, setTicketTournamentId] = useState<string>('');
  const ticketValues = useMemo(
    () => [...new Set<number>([...BUY_IN_LADDER, 40])].sort((a, b) => a - b),
    []
  );
  /* The Club Bank figure, read when a dialog spends or fills it: a self send
     (owner, co owner) and a management claim back (Dan 2026-10-15). */
  const [bankBalance, setBankBalance] = useState<number | null>(null);
  const [mgmtClaimAmount, setMgmtClaimAmount] = useState('');
  const [mgmtClaiming, setMgmtClaiming] = useState(false);
  const [mgmtClaimSource, setMgmtClaimSource] = useState<ClaimSource>('player_wallet');
  const [mgmtClaimDestination, setMgmtClaimDestination] =
    useState<ClaimDestination>('agent_wallet');
  const [claimWalletRead, setClaimWalletRead] = useState<{
    key: string;
    transferable?: number;
    balances: Partial<Record<ClaimSource, number>>;
    error: string | null;
  } | null>(null);
  const [claimWalletReload, setClaimWalletReload] = useState(0);
  const [ownerClaimsAutoExpand, setOwnerClaimsAutoExpand] = useState(0);
  useEffect(() => {
    if (!claimOpen) setOwnerClaimsAutoExpand(0);
  }, [claimOpen, clubUuid]);
  const [openOwnerClaims, setOpenOwnerClaims] = useState<OpenOwnerClaimSummary[]>([]);
  /** The opened member whose claim wallet has been chosen from its balances. */
  const claimSourceSettledFor = useRef<string | null>(null);
  /** Counts openings of Claim Back, so no opening reads another's balances. */
  const [claimOpening, setClaimOpening] = useState(0);
  /* The owner's own choice to also take the rest when chips return to the
     wallet. Off on every opening: a claim never waits unless it is asked to. */
  const [claimWaitsForChips, setClaimWaitsForChips] = useState(false);
  /** Double tap on a roster row opens Player Management (Dan 2026-10-15). */
  const lastRowTapRef = useRef<{ userId: string; at: number; picked: boolean } | null>(null);
  const [reversible, setReversible] = useState<ReversibleSend[]>([]);
  const [reversibleLoading, setReversibleLoading] = useState(false);
  const [reversibleError, setReversibleError] = useState<string | null>(null);
  const [claimingId, setClaimingId] = useState<string | null>(null);
  /**
   * THE COUNTDOWN IS THE SERVER'S, NOT THE PHONE'S (Dan 2026-08-25).
   *
   * `seconds_left` comes off fn_agent_wallet_reversible and was fetched and
   * never read - the countdown here (and the stillClaimable filter beneath it)
   * subtracted `Date.now()` from `reversible_until`, which is the browser wall
   * clock the comment above ReversibleSend promises it is not. A device ten
   * minutes fast showed "Nothing Is Still Inside Its Ten Minute Window" with
   * claimable sends sitting right there; ten minutes slow offered every expired
   * row and each tap collected a refusal from fn_agent_wallet_claim_back.
   *
   * The deadline is anchored ONCE, when the list lands, and only locally
   * measured elapsed time is subtracted from it. performance.now() is
   * monotonic, so a wrong clock, an NTP correction or a DST jump cannot move
   * it. The database still has the final word on every claim.
   */
  const [reversibleAnchor, setReversibleAnchor] = useState<number | null>(null);
  /** Ticks once a second so each countdown in that list re-renders. */
  const [nowTick, setNowTick] = useState(0);
  /**
   * Per-target failures from the last batch, rendered IN the modal. The toast
   * layer sanitises money errors (it strips the player's name off an
   * insufficient-funds refusal) and drops whole error categories, so on a
   * partial failure the user could not tell which recipients missed out.
   * JSX bypasses that sanitiser.
   */
  const [transferFailures, setTransferFailures] = useState<
    Array<{ userId: string; name: string; message: string }>
  >([]);
  // The banner advertises an outstanding receipt for this account and club.
  // It never owns a fresh form. Only an uncertain submission in this form or
  // an explicit, receipt-checked retry can bind its wallets and original keys.
  const [pendingRecovery, setPendingRecovery] = useState<CashierTransferRecovery | null>(null);
  const [transferRecovery, setTransferRecovery] = useState<CashierTransferRecovery | null>(null);
  const receiptReview = useRef(0);
  const openingRecovery = useRef<Promise<void> | null>(null);
  const repeatNotice = useRef<HTMLDivElement>(null);
  const [repeatTicket, setRepeatTicket] = useState<{
    signature: string;
    tickets: string;
    recipients: string;
    approved: boolean;
  } | null>(null);
  const [amount, setAmount] = useState('');
  const [sendSource, setSendSource] = useState<SendSource>('agent_wallet');
  /* Counts the times the send and ticket wallets were put back to their
     defaults: one count is one opening of the form. Each wallet is chosen from
     the viewer's balances once per opening (CLAUDE.md 10.91); a wallet the
     viewer picks, or one a recovery restores, marks its opening as settled. */
  const sendOpening = useRef(0);
  const sendSourceSettledFor = useRef<number | null>(null);
  const ticketSourceSettledFor = useRef<number | null>(null);
  // Tickets can be funded from player_wallet, agent_wallet, or (for owner,
  // co_owner, super_agent, agent, sub_agent) promo_wallet with Play Through.
  const [ticketSource, setTicketSource] = useState<
    'player_wallet' | 'agent_wallet' | 'promo_wallet'
  >('player_wallet');
  /* What the 50 chip promo allowance will answer for each selected downline,
     read from the server before the send (fn_cashier_promo_allowance). null
     means not read (or not capped: staff promo has no allowance). */
  const [promoAllowance, setPromoAllowance] = useState<Record<string, number> | null>(null);
  /** Bumped after every promo send or ticket attempt so the preview is read again. */
  const [promoAllowanceEpoch, setPromoAllowanceEpoch] = useState(0);
  const [promoAllowanceUnread, setPromoAllowanceUnread] = useState(false);
  const [promoBalances, setPromoBalances] = useState<{ own: number | null; club: number | null }>({
    own: null,
    club: null,
  });
  const [targetBalances, setTargetBalances] = useState<
    Record<string, Partial<Record<SendDestination | 'agent_transferable', number>>>
  >({});
  const [walletBalancesError, setWalletBalancesError] = useState<string | null>(null);
  const [recipientWallets, setRecipientWallets] = useState<Record<string, SendDestination>>({});
  const [recipientAmounts, setRecipientAmounts] = useState<Record<string, string>>({});
  const [batchReceipt, setBatchReceipt] = useState<{
    batchId: string;
    intentSignature?: string;
    kind: 'send' | 'ticket';
    source: CashierTransferRecovery['source'];
    tournamentId?: string;
    rows: CashierBatchReceiptRow[];
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ processed: number; total: number } | null>(
    null
  );
  // AUDIT 2026-08-21: the "+" on Available Chips used to punt to the classic
  // cashier, then opened the Chip Mint directly.
  // Dan 2026-08-23: it opens the CLUB BANK CASHIER now. The mint lives inside
  // that, for standalone clubs only - a club in a union has no mint at all.
  const [activeCashier, setActiveCashier] = useState<
    'club_bank' | 'promo_wallet' | 'agent_wallet' | null
  >(null);
  /**
   * THE OWNER FUNDS THEIR OWN PLAYER WALLET (Dan 2026-10-11: "CLUB OWNERS CAN
   * PLAY AND HAVE CHIPS SENT TO THEIR PLAYER WALLETS. THEY CURRENTLY AREN'T
   * SELECTABLE TO RECEIVE CHIPS").
   *
   * Send Out spends the caller's agent wallet through fn_agent_wallet_send,
   * which refuses a self-send and pays a staff recipient into their float, so
   * the owner's own row cannot be a Send Out target. The Club Bank can pay
   * it: fn_club_bank_send has no self guard and credits the player wallet of
   * an owner or co-owner as asked. So the owner's own row opens the Club Bank
   * cashier on their own player wallet - the same audited path, one
   * chip_transactions row, one retry key - rather than a new money route.
   */
  const [cashierPreset, setCashierPreset] = useState<{
    recipientId: string;
    destination: 'player_wallet';
  } | null>(null);
  // Guards a double-submit that beats the re-render `busy` depends on.
  const busyRef = useRef(false);
  /**
   * The idempotency nonce for the batch currently being submitted.
   *
   * ONE NONCE PER INTENT (Dan 2026-08-25). It used to be minted only when null
   * and cleared only on a fully clean batch, so after ANY partial failure it
   * survived into every later submission indefinitely - and the comment beside
   * it claimed "change the amount or the selection and a fresh id is minted",
   * which was simply not what the code did. Concretely: claim 100 from A and B,
   * A commits, B fails, the id is kept; later you deliberately claim 100 from A
   * again, the server matches the retained key, moves nothing, and reports
   * success. Money you believed you took never moved.
   *
   * It is now cleared whenever the amount or the selection changes (see the
   * effect below), so it is retained ONLY for a retry of the identical
   * unchanged batch - which is exactly what it is for.
   */
  const submissionIdRef = useRef<string | null>(null);
  /**
   * ONE op_id PER TARGET, held for the life of one intent.
   *
   * fn_agent_wallet_send is keyed on a single `p_op_id uuid`, not on a composed
   * text key, so a batch cannot reuse one nonce across recipients - the second
   * recipient would match the first's row and be reported as a replay while
   * receiving nothing. The map is minted lazily per target and CLEARED BY THE
   * SAME EFFECT that clears submissionIdRef, so:
   *
   *   retry the identical batch  → same uuids → committed targets replay
   *   change the amount or the selection → fresh uuids → a genuinely new intent
   *
   * This is `opIdRef` from WalletCashierModal, generalised to a batch.
   */
  const opIdsRef = useRef<Map<string, string>>(new Map());
  /** Suppresses the "new intent" reset while a persisted intent is restored. */
  const restoringTransferRecoveryRef = useRef<string | null>(null);
  const transferIntentSignature = JSON.stringify([
    user?.id,
    clubUuid,
    amount,
    sendSource,
    ticketSource,
    Object.entries(recipientWallets).sort(([left], [right]) => left.localeCompare(right)),
    Object.entries(recipientAmounts).sort(([left], [right]) => left.localeCompare(right)),
    [...selected].sort(),
    // A different tournament is a different ticket intent: it must never
    // inherit the retained batch, or the retry would issue into the old one.
    ticketTournamentId,
  ]);
  /** The exact local-storage scope owned by the retained batch nonce. */
  const transferRecoveryScopeRef = useRef<{
    userId: string;
    clubId: string;
    submissionId: string;
  } | null>(null);
  /** One idempotency key per claim intent, retained across an uncertain retry. */
  const claimOpIdsRef = useRef<Map<string, string>>(new Map());
  /** In-memory mirror of the durable journal entry for this request click. */
  const requestOpIdRef = useRef<string | null>(null);
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const entityButtonRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const dialogTriggerRef = useRef<HTMLElement | null>(null);
  const dialogWasOpenRef = useRef(false);
  const transferViewKey = JSON.stringify([user?.id, clubParam, clubUuid]);
  const transferView = useRef({ key: transferViewKey });
  if (transferView.current.key !== transferViewKey) transferView.current = { key: transferViewKey };
  const isMounted = useRef(true);
  const captureCashierActionView = () => {
    const view = transferView.current;
    const authority = transferAuthorityEpoch.current;
    return () =>
      isMounted.current &&
      transferView.current === view &&
      transferAuthorityEpoch.current === authority;
  };
  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);
  useEffect(() => {
    document.title = 'Cashier | Smarter Poker';
  }, []);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    setIsOnline(readCashierOnlineState());
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    if (!isOnline) setActiveCashier(null);
    if (!isOnline) setCashierPreset(null);
  }, [isOnline]);

  // ── Resolve club uuid from the route param ─────────────────────────────────
  useEffect(() => {
    let live = true;
    (async () => {
      if (!clubParam) return;
      setClubResolveFailed(false);
      // Falling back to the raw param put a club CODE into a uuid column
      // filter, so every later query matched nothing and the cashier looked
      // simply empty. A club we cannot identify is an error, not a filter.
      const uuid = await resolveClubUUID(clubParam);
      if (!live) return;
      // isUUID, not truthiness (Dan 2026-08-25). resolveClubUUID is typed
      // Promise<string> and RETURNS THE INPUT UNCHANGED when it cannot resolve,
      // so `if (uuid)` was always true and this whole branch - and the "We
      // Could Not Find That Club" state it drives - was unreachable. What
      // actually happened on a bad slug was a club CODE going into a uuid
      // column filter: 22P02, surfaced as a generic load failure.
      // ClubMembersPage fixed exactly this; the Cashier was left behind.
      if (isUUID(uuid)) {
        setClubUuid(uuid);
      } else {
        setClubUuid(null);
        setClubResolveFailed(true);
        setLoading(false);
      }
    })();
    return () => {
      live = false;
    };
  }, [clubParam]);

  // ── Load every membership (the entity switcher) ────────────────────────────
  useEffect(() => {
    if (!user?.id) {
      setMemberships([]);
      setMembershipsLoading(false);
      setMembershipsError(null);
      return;
    }
    let live = true;
    setMembershipsLoading(true);
    setMembershipsError(null);
    setMemberships([]);
    (async () => {
      try {
        const [membershipResult, ownedUnions] = await Promise.all([
          supabase
            .from('club_members')
            .select(
              'club_id, role, chip_balance, clubs:club_id (name, club_id, slug, logo_url, is_union, owner_id)'
            )
            .eq('user_id', user.id)
            .in('status', MEMBER_IN_CLUB),
          // Union ownership comes from the canonical unions table. An admin
          // membership in a legacy union house-club is not treasury ownership.
          // It is a required half of this directory: a failed ownership read
          // must render the existing retry state, never a successful-looking
          // list that silently omits the user's union treasury.
          UnionService.getOwnedUnions(user.id),
        ]);
        const { data, error } = membershipResult;
        if (error) throw error;
        if (!live) return;
        const clubRows: Membership[] = (data || [])
          .map((r) => {
            const c = (Array.isArray(r.clubs) ? r.clubs[0] : r.clubs) as {
              name?: string;
              club_id?: number;
              slug?: string;
              logo_url?: string;
              is_union?: boolean;
              owner_id?: string;
            } | null;
            return {
              clubUuid: r.club_id as string,
              clubCode: c?.club_id ?? null,
              slug: c?.slug || null,
              name: c?.name || 'Club',
              logoUrl: resolveClubLogoUrl(c?.logo_url),
              role: (r.role as string) || 'player',
              chipBalance: Number(r.chip_balance) || 0,
              entityType: c?.is_union === true ? ('union' as const) : ('club' as const),
              isOwnedUnion: c?.is_union === true && c.owner_id === user.id,
            };
          })
          // Never advertise a union treasury because the viewer merely has a
          // membership/admin role in its companion club.
          .filter((row) => row.entityType === 'club' || row.isOwnedUnion)
          .map(({ isOwnedUnion: _isOwnedUnion, ...row }) => row);
        const unionRows: Membership[] = ownedUnions.map((union) => ({
          clubUuid: union.id,
          clubCode: null,
          slug: union.slug || null,
          name: union.name,
          logoUrl: resolveClubLogoUrl(union.avatarUrl),
          role: 'owner',
          chipBalance: 0,
          entityType: 'union',
        }));
        const byId = new Map<string, Membership>();
        for (const row of [...clubRows, ...unionRows]) byId.set(row.clubUuid, row);
        const rows = Array.from(byId.values()).sort((a, b) => b.chipBalance - a.chipBalance);
        setMemberships(rows);
      } catch (error) {
        reportError(error, 'CashierTradePage.memberships');
        if (live) {
          setMemberships([]);
          setMembershipsError('Could Not Load Your Club Cashiers.');
        }
      } finally {
        if (live) setMembershipsLoading(false);
      }
    })();
    return () => {
      live = false;
    };
  }, [user?.id, membershipsReload]);

  const currentClub = useMemo(
    () => memberships.find((m) => m.clubUuid === clubUuid) || null,
    [memberships, clubUuid]
  );

  const requireOnline = useCallback(() => {
    if (isOnline) return true;
    toast?.error?.('Cashier Is Offline. Reconnect Before Moving Chips');
    return false;
  }, [isOnline, toast]);

  // The club switcher is a real popup control: focus enters it, Escape returns
  // to the trigger, and a click elsewhere closes it. Previously it remained
  // open over every tab until the user selected another club.
  useEffect(() => {
    if (!pickerOpen) return;
    const frame = window.requestAnimationFrame(() => {
      const picker = pickerRef.current;
      (picker?.querySelector<HTMLElement>('[role="option"]') || picker)?.focus();
    });
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (pickerRef.current?.contains(target) || entityButtonRef.current?.contains(target)) return;
      setPickerOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setPickerOpen(false);
      entityButtonRef.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [pickerOpen]);

  // ── Load my role/balance + downline for the selected club ─────────────────
  /**
   * A head-only count, so no rows cross the wire. Runs on every club load and
   * on every bus event that already reloads this page, and is superseded by
   * requests.length the moment the tab is actually opened.
   */
  const loadPendingCount = useCallback(async () => {
    if (!clubUuid) {
      setPendingCount(0);
      return false;
    }
    const requestedClub = clubUuid;
    const version = ++pendingCountVersion.current;
    let q = supabase
      .from('chip_requests')
      .select('id', { count: 'exact', head: true })
      .eq('club_id', clubUuid)
      .in('status', ['pending']);
    // Agent tier can only ANSWER requests addressed to them
    // (fn_respond_chip_request refuses the rest), so their badge counts those
    // plus their own. Counting the whole club advertised work the server
    // would refuse them. Staff still see the whole queue.
    if (user?.id && ['super_agent', 'agent', 'sub_agent'].includes(myRole)) {
      const safeUserId = sanitizePostgrestFilterValue(user.id);
      q = q.or(`approver_id.eq.${safeUserId},requester_id.eq.${safeUserId}`);
    }
    const { count, error } = await q;
    if (!isMounted.current || version !== pendingCountVersion.current || requestedClub !== clubUuid)
      return false;
    // A failed count must not claim zero. Leave the previous value alone.
    if (error) {
      reportError(error, 'CashierTradePage.pendingCount');
      return false;
    }
    setPendingCount(count ?? 0);
    return true;
  }, [clubUuid, myRole, user?.id]);

  /** Unredeemed tickets in this viewer's hand, for the Tickets tab badge. */
  const loadHeldTicketCount = useCallback(async () => {
    if (!clubUuid || !user?.id) {
      setHeldTicketCount(0);
      setHeldTicketValue(null);
      return false;
    }
    const requestedClub = clubUuid;
    const version = ++heldTicketCountVersion.current;
    // Dan 2026-12-10: the Cashier must say where tickets are AND how many you
    // hold, so this read carries each ticket's value as well as the count.
    // Omit `{ count: 'exact' }` on `< 1000`-row inventories and fall back to a
    // lightweight `head: true` count only when the 1,000-row limit is saturated.
    const { data, error } = await supabase
      .from('tournament_tickets')
      .select('value')
      .eq('club_id', clubUuid)
      .eq('holder_id', user.id)
      .eq('status', 'issued')
      .limit(1000);
    if (
      !isMounted.current ||
      version !== heldTicketCountVersion.current ||
      requestedClub !== clubUuid
    )
      return false;
    if (error) {
      reportError(error, 'CashierTradePage.heldTicketCount');
      return false;
    }
    const rows = Array.isArray(data) ? (data as { value: unknown }[]) : null;
    let exactTotalKnown = rows !== null && rows.length < 1000;
    let resolvedCount = rows?.length ?? 0;
    if (rows && rows.length === 1000) {
      const headRes = await supabase
        .from('tournament_tickets')
        .select('id', { count: 'exact', head: true })
        .eq('club_id', clubUuid)
        .eq('holder_id', user.id)
        .eq('status', 'issued');
      if (
        !isMounted.current ||
        version !== heldTicketCountVersion.current ||
        requestedClub !== clubUuid
      )
        return false;
      if (headRes.error) {
        reportError(headRes.error, 'CashierTradePage.heldTicketCount');
        return false;
      }
      if (typeof headRes.count === 'number') {
        resolvedCount = headRes.count;
        exactTotalKnown = true;
      }
    }
    setHeldTicketCount(resolvedCount);
    // A capped REST page is not a total. The aggregate book supplies the full value.
    setHeldTicketValue(
      rows && exactTotalKnown && resolvedCount === rows.length
        ? rows.reduce((sum, row) => sum + (Number(row.value) || 0), 0)
        : null
    );
    return true;
  }, [clubUuid, user?.id]);

  const loadClub = useCallback(
    async (silent = false) => {
      // Bail-before-try left `loading` true forever, because the finally that
      // clears it is inside the try: a signed-out moment or an unresolvable club
      // gave a permanent "Loading members...". Clear it here instead.
      if (!user?.id || !clubUuid) {
        setLoading(false);
        return false;
      }
      const myVersion = ++loadVersion.current;
      const stale = () => loadVersion.current !== myVersion;
      if (!silent) setLoading(true);
      setLoadError(null);
      setRosterWarning(null);
      setRosterLoadingMore(false);
      let complete = true;
      const balanceRead = ++myBalanceReads.current.started;
      const agentRead = ++agentWalletReads.current.started;
      try {
        const [meRes, floatRes] = await Promise.all([
          supabase
            .from('club_members')
            .select('role, chip_balance, status')
            .eq('club_id', clubUuid)
            .eq('user_id', user.id)
            .maybeSingle(),
          // The account Send Out spends. An owner has one of these too - the
          // Club Bank funds it, and fn_agent_wallet_send refuses every role
          // that has not been funded, staff included.
          supabase
            .from('agents')
            .select('agent_wallet_balance, status, is_prepaid, credit_limit, credit_used')
            .eq('club_id', clubUuid)
            .eq('user_id', user.id)
            .maybeSingle(),
        ]);
        if (!isMounted.current || stale()) return false;
        // Swallowing this error rendered an owner as a `player` with a 0.00
        // balance and silently flipped the downline into agent scope. A failure
        // has to look like a failure.
        if (meRes.error) throw meRes.error;
        if (floatRes.error) {
          complete = false;
          reportError(floatRes.error, 'CashierTradePage.agentWallet');
        }
        memberAuthoritySnapshot.current = {
          clubId: clubUuid,
          role: String(meRes.data?.role || 'player'),
          status: meRes.data?.status || 'active',
        };
        let role =
          meRes.data && (!meRes.data.status || MEMBER_IN_CLUB.includes(meRes.data.status))
            ? String(meRes.data.role || 'player')
            : 'player';
        if (
          ['super_agent', 'agent', 'sub_agent'].includes(role) &&
          floatRes.data?.status !== undefined &&
          floatRes.data.status !== 'active'
        )
          role = 'player';
        const bal = meRes.data?.chip_balance ? Number(meRes.data.chip_balance) : 0;
        // A row that does not exist is a float of zero. A row we could not READ
        // is unknown, and stays null so the pre-flight check does not refuse a
        // send the server would have allowed.
        const float = floatRes.error
          ? null
          : floatRes.data
            ? Number(floatRes.data.agent_wallet_balance) || 0
            : 0;

        /**
         * WHO THIS PAGE MAY TRANSACT WITH — asked in the database.
         *
         * This used to page club_members by hand and scope it from
         * ca_club_my_downline, in three different ways depending on the role, with
         * a super_agent branch that also swept up every UNASSIGNED member of the
         * club. None of that agreed with the server: fn_agent_wallet_send refuses
         * on fn_club_cashier_can_transact, which walks the recursive
         * club_members.agent_id edge and nothing else. A list that offers someone
         * the RPC will reject is a dead end nobody can diagnose from the screen.
         *
         * fn_club_cashier_members IS that edge: everyone for an owner, co owner or
         * admin; the recursive downline for a super agent, agent or sub agent;
         * nobody for a plain player. It also carries `depth`, so "Assigned To Me"
         * is a direct hop rather than a second query for agent_id.
         */
        const dl: CashierRosterRpcRow[] = [];
        if (role !== 'player') {
          // Paint page one instead of holding the whole workspace hostage while
          // a large club downloads. The cursor is deterministic and avoids the
          // repeated OFFSET walk; later pages enrich the same authoritative list.
          const rosterPageSize = 500;
          let afterRoleRank: number | null = null;
          let afterUserId: string | null = null;
          let pageNumber = 0;
          for (;;) {
            const rosterPageStartedAt = Date.now();
            const { data: memberRows, error: dlErr } = await selectTextTwins(
              supabase.rpc('fn_club_cashier_members_page_v3', {
                p_club_id: clubUuid,
                p_after_role_rank: afterRoleRank,
                p_after_user_id: afterUserId,
                p_limit: rosterPageSize,
              }),
              CASHIER_ROSTER_SELECT
            );
            if (dlErr) {
              complete = false;
              recordCashierOperation({
                userId: user.id,
                clubId: clubUuid,
                event: 'roster_page_failed',
                operation: 'roster',
                durationMs: Date.now() - rosterPageStartedAt,
                pageNumber,
                itemCount: dl.length,
                reasonCode: cashierReasonCode(dlErr),
              });
              if (pageNumber === 0) throw dlErr;
              reportError(dlErr, 'CashierTradePage.rosterContinuation');
              if (isMounted.current && !stale()) {
                setRosterWarning(
                  `Loaded ${dl.length.toLocaleString()} Members. The Rest Could Not Be Reached.`
                );
              }
              break;
            }
            if (stale()) return false;
            const page = (memberRows || []) as CashierRosterRpcRow[];
            dl.push(...page);
            recordCashierOperation({
              userId: user.id,
              clubId: clubUuid,
              event: 'roster_page_succeeded',
              operation: 'roster',
              durationMs: Date.now() - rosterPageStartedAt,
              pageNumber,
              itemCount: page.length,
            });
            pageNumber++;

            if (isMounted.current && !stale()) {
              setMyRole(role);
              setRoleResolved(true);
              if (isNewestRead(myBalanceReads.current, balanceRead)) setMyBalance(bal);
              if (isNewestRead(agentWalletReads.current, agentRead)) setAgentWallet(float);
              // During a silent post-transaction refresh, keep the already-painted
              // full roster stable until all pages land so back-to-back row taps are
              // not silently blocked by intermediate partial-page loads.
              if (!silent) {
                setDownline(mapCashierRoster(dl, user.id));
                setLoading(false);
                setRosterLoadingMore(page.length === rosterPageSize);
              }
            }
            if (page.length < rosterPageSize) break;
            const cursor = page[page.length - 1];
            afterRoleRank = Number(cursor.role_rank);
            afterUserId = String(cursor.user_id);
          }
        }

        if (!isMounted.current || stale()) return false;
        const nextDownline = mapCashierRoster(dl, user.id);
        let silentSortKeys: Map<string, CashierRosterSortKeys> | null = null;
        if (silent && role !== 'player' && nextDownline.length > 0) {
          try {
            const { data: sortData, error: sortErr } = await supabase.rpc(
              'fn_cashier_roster_sort_keys',
              { p_club_id: clubUuid }
            );
            if (!isMounted.current || stale()) return false;
            if (sortErr || !Array.isArray(sortData)) {
              throw sortErr ?? new Error('Roster Sort Keys Missing');
            }
            silentSortKeys = mapCashierRosterSortKeys(sortData as Array<Record<string, unknown>>);
          } catch (sortError) {
            if (isMounted.current && !stale()) {
              reportError(sortError, 'CashierTradePage.rosterSortKeys');
            }
          }
        }
        if (!isMounted.current || stale()) return false;
        setMyRole(role);
        setRoleResolved(true);
        if (isNewestRead(myBalanceReads.current, balanceRead)) setMyBalance(bal);
        if (isNewestRead(agentWalletReads.current, agentRead)) setAgentWallet(float);
        if (silentSortKeys) setRosterSortKeys(silentSortKeys);
        setDownline(nextDownline);
        // Commit orderedRoster alongside downline on silent refreshes so
        // checkboxes never briefly lock while a separate sort-key effect runs.
        if (silent && role !== 'player' && nextDownline.length > 0) {
          setOrderedRoster(nextDownline);
        }
        setRosterLoadingMore(false);
        if (complete) setLastVerifiedAt(Date.now());
        return complete;
      } catch (e) {
        reportError(e, 'CashierTradePage.loadClub');
        // An empty list used to be the only symptom of a failed load, so the
        // owner of a 588-member club was told they had no downline.
        if (isMounted.current && !stale()) {
          setDownline([]);
          setRosterLoadingMore(false);
          setLoadError('Could Not Load This Club. Check Your Connection And Try Again.');
        }
        return false;
      } finally {
        if (isMounted.current && !stale()) setLoading(false);
      }
    },
    [user?.id, clubUuid]
  );

  /**
   * The viewer's own player and agent wallet, and nothing else.
   *
   * A balance event used to reload this whole page. That was removed so a
   * background event can never move the working roster, and the viewer's own
   * figures went with it: after a redeemed ticket, a taken-back ticket, an
   * approved chip request or a Club Bank visit the page went on quoting the old
   * balance, and Send Ticket refused chips the wallet really held (2026-12-22).
   */
  const loadMyWallets = useCallback(async () => {
    if (!clubUuid || !user?.id) return;
    const owningView = transferView.current;
    const balanceRead = ++myBalanceReads.current.started;
    const agentRead = ++agentWalletReads.current.started;
    const [me, float] = await Promise.all([
      supabase
        .from('club_members')
        .select('chip_balance')
        .eq('club_id', clubUuid)
        .eq('user_id', user.id)
        .maybeSingle(),
      supabase
        .from('agents')
        .select('agent_wallet_balance')
        .eq('club_id', clubUuid)
        .eq('user_id', user.id)
        .maybeSingle(),
    ]);
    if (!isMounted.current || transferView.current !== owningView) return;
    if (me.error) reportError(me.error, 'CashierTradePage.myPlayerWallet');
    if (float.error) reportError(float.error, 'CashierTradePage.myAgentWallet');
    // The figure on screen is known to be out of date: unread is unknown.
    if (isNewestRead(myBalanceReads.current, balanceRead))
      setMyBalance(me.error ? null : Number(me.data?.chip_balance) || 0);
    if (isNewestRead(agentWalletReads.current, agentRead))
      setAgentWallet(float.error ? null : Number(float.data?.agent_wallet_balance) || 0);
  }, [clubUuid, user?.id]);

  // Every door that moves chips announces it here, the wallet dialogs included.
  // A hidden tab waits: it reads again when it returns (the wake effect below).
  // Coalesce our own post-transaction emissions because loadClub(true) already
  // reads both player and agent wallets in the same refresh cycle.
  useEffect(
    () =>
      masterBus.subscribeDebounced(
        'BALANCE_UPDATED',
        (busEvent) => {
          if (document.visibilityState === 'hidden') return;
          const moved = (
            busEvent as { payload?: { clubId?: string; userId?: string; source?: string } } | null
          )?.payload;
          if (
            moved?.source === 'cashier_trade' ||
            moved?.source === 'cashier_trade_self' ||
            moved?.source === 'cashier_trade_claim' ||
            moved?.source === 'cashier_trade_bank_claim'
          ) {
            return;
          }
          if (moved?.clubId && clubUuid && moved.clubId !== clubUuid) return;
          if (moved?.userId && moved.userId !== user?.id) return;
          void loadMyWallets();
        },
        300
      ),
    [clubUuid, user?.id, loadMyWallets]
  );

  // Keep the working page stable. Mutations still validate authority in the
  // server transaction; explicit role changes invalidate controls immediately.
  useEffect(() => {
    const events = ['MEMBER_ROLE_CHANGED', 'MEMBER_UPDATED', 'AGENT_UPDATED'] as const;
    const unsubs = events.map((eventName) =>
      masterBus.subscribe(eventName, (busEvent) => {
        const changed = (
          busEvent && typeof busEvent === 'object' && 'payload' in busEvent
            ? (busEvent as { payload?: unknown }).payload
            : busEvent
        ) as {
          clubId?: string;
          userId?: string;
          agentId?: string;
          newRole?: string;
        } | null;
        if (changed?.clubId && clubUuid && changed.clubId !== clubUuid) return;
        const targetId = changed?.userId ?? changed?.agentId;
        if (targetId && targetId !== user?.id) return;
        if (!targetId && !changed?.clubId) return;
        ++loadVersion.current;
        transferAuthorityEpoch.current++;
        setLoading(false);
        setRosterLoadingMore(false);
        setLoadError('Cashier Access Changed. Refresh To Verify Your Current Access.');
        setRoleResolved(false);
        setDownline([]);
        setSelected(new Set());
        setActionsOpen(false);
        setAmountModal(null);
        setClaimOpen(false);
        setActiveCashier(null);
        setCashierPreset(null);
        setShowCashoutQueue(false);
        if (changed?.newRole) setMyRole(changed.newRole);
      })
    );
    return () => unsubs.forEach((unsubscribe) => unsubscribe());
  }, [clubUuid, user?.id]);

  const refreshAuthority = (payload: {
    eventType?: string;
    new?: { club_id?: string; role?: string; status?: string | null };
    old?: { club_id?: string };
  }) => {
    const changedClub = payload.new?.club_id || payload.old?.club_id;
    if (changedClub && changedClub !== clubUuid) return;
    const prior = memberAuthoritySnapshot.current;
    if (
      payload.eventType === 'UPDATE' &&
      prior?.clubId === clubUuid &&
      payload.new?.role === prior.role &&
      (payload.new.status || 'active') === prior.status
    )
      return;
    ++loadVersion.current;
    transferAuthorityEpoch.current++;
    setLoading(false);
    setRosterLoadingMore(false);
    setLoadError('Cashier Access Changed. Refresh To Verify Your Current Access.');
    setRoleResolved(false);
    // Revoked access retires protected rows and any open intent immediately.
    // This is authority invalidation, never a background directory reload.
    setDownline([]);
    setSelected(new Set());
    setActionsOpen(false);
    setAmountModal(null);
    setClaimOpen(false);
    setActiveCashier(null);
    setCashierPreset(null);
    setShowCashoutQueue(false);
    if (payload.new?.role) setMyRole(payload.new.role);
  };
  const cashierMemberAuthorityChannel =
    user?.id && clubUuid ? `cashier-member-authority:${user.id}:${clubUuid}` : null;
  const cashierMemberAuthoritySubRef = useRef<{
    channelName: string | null;
    hasSubscribedOnce: boolean;
    hadRealtimeDisconnect: boolean;
  }>({ channelName: null, hasSubscribedOnce: false, hadRealtimeDisconnect: false });
  if (cashierMemberAuthoritySubRef.current.channelName !== cashierMemberAuthorityChannel) {
    cashierMemberAuthoritySubRef.current = {
      channelName: cashierMemberAuthorityChannel,
      hasSubscribedOnce: false,
      hadRealtimeDisconnect: false,
    };
  }
  useMasterBusChannel({
    channelName: cashierMemberAuthorityChannel,
    table: 'club_members',
    filter: user?.id ? `user_id=eq.${user.id}` : null,
    event: '*',
    enabled: !!user?.id && !!clubUuid,
    onPayload: refreshAuthority,
    onSubscriptionStatus: (status) => {
      const subState = cashierMemberAuthoritySubRef.current;
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        subState.hadRealtimeDisconnect = true;
        return;
      }
      if (status !== 'SUBSCRIBED' || !clubUuid || !user?.id) return;
      const isInitialCleanSubscribe =
        !subState.hasSubscribedOnce && !subState.hadRealtimeDisconnect;
      subState.hasSubscribedOnce = true;
      subState.hadRealtimeDisconnect = false;
      if (isInitialCleanSubscribe) return;
      // Read just the authority after reconnecting. Starting a second roster
      // load here invalidated page one while its continuation was pending.
      const owningView = transferView.current;
      void (async () => {
        const { data, error } = await supabase
          .from('club_members')
          .select('role, status')
          .eq('club_id', clubUuid)
          .eq('user_id', user.id)
          .maybeSingle();
        if (error) {
          reportError(error, 'CashierTradePage.subscribedAuthority');
          if (isMounted.current && transferView.current === owningView) {
            transferAuthorityEpoch.current++;
            setRoleResolved(false);
            // An unverified authority keeps every money action locked, so it
            // must say so and offer Retry (which re-reads it through
            // loadClub). Before this the cashier locked silently while the
            // status line still read "Balances Synchronized", and History sat
            // on "Loading Transactions..." until a full page reload (History
            // now shows this message instead; see historyAuthorityUnverified).
            setLoadError(
              'Cashier Access Could Not Be Verified. Check Your Connection And Try Again.'
            );
          }
          return;
        }
        if (!isMounted.current || transferView.current !== owningView) return;
        const prior = memberAuthoritySnapshot.current;
        if (
          prior?.clubId === clubUuid &&
          (String(data?.role || 'player') !== prior.role ||
            (data?.status || 'active') !== prior.status)
        )
          refreshAuthority({
            eventType: 'UPDATE',
            new: {
              club_id: clubUuid,
              role: String(data?.role || 'player'),
              status: data?.status,
            },
          });
      })();
    },
  });
  // ── Trade record tab data ──────────────────────────────────────────────────
  // Cleared BEFORE every club load: the previous club's trades used to stay on
  // screen until the new query landed.
  //
  // This reset used to be a later effect than `loadClub()`. React runs passive
  // effects in source order, so the load took version N and this effect
  // immediately advanced `loadVersion` to N + 1. The successful response and
  // its finally block were both discarded as stale, leaving the first tab on
  // "Loading Members..." forever. Reset and start now form one ordered effect:
  // invalidate the old club, clear every club-scoped view, then give the new
  // request the next version.
  useEffect(() => {
    ++loadVersion.current;
    ++pendingCountVersion.current;
    ++heldTicketCountVersion.current;
    ++reqSeqRef.current;
    ++ticketSeqRef.current;
    ++recordSeqRef.current;
    ++invoiceSeqRef.current;
    ++reversibleSeqRef.current;
    // Only a change of club resets the viewer's choice. A /clubs/<slug>
    // link first renders with no club while the slug resolves; a History tap
    // in that window used to be sent back to Trade when the lookup landed.
    // The same club reloading keeps the viewer's tab as well.
    // Remember the last REAL club, so club A -> resolving -> club B still resets.
    if (clubUuid) {
      if (tabClubRef.current && tabClubRef.current !== clubUuid) {
        setTab(null);
        setWalletsFirst(true);
        setCashierToolsOpen(false);
      }
      tabClubRef.current = clubUuid;
    }
    setRoleResolved(false);
    setRecords([]);
    setRecordsError(null);
    // Chips are PER CLUB. These were left at the previous club's values for the
    // whole load, so club B's header sat above club A's totals with A's members
    // still in the list - on the screen that moves the chips.
    setMyBalance(null);
    setAgentWallet(null);
    setBankBalance(null);
    setPromoBalances({ own: null, club: null });
    setTargetBalances({});
    sendOpening.current += 1;
    setSendSource('agent_wallet');
    setTicketSource('player_wallet');
    setDownline([]);
    setRosterLoadingMore(false);
    setRosterWarning(null);
    setSelected(new Set());
    setClaimRecipient(null);
    setVisibleCount(25);
    setActionsOpen(false);
    setAmountModal(null);
    setAmount('');
    setActiveCashier(null);
    setClubMinCashout(null);
    setCashierPreset(null);
    setTransferFailures([]);
    setTransferRecovery(null);
    setPendingRecovery(null);
    submissionIdRef.current = null;
    opIdsRef.current = new Map();
    transferRecoveryScopeRef.current = null;
    setBatchProgress(null);
    setReceipt(null);
    setLastVerifiedAt(null);
    // The claimable list belongs to the club it was read from. Leaving it up
    // would offer a claim against a send made in a DIFFERENT club, which the
    // server refuses - after the user has already tapped it.
    setReversible([]);
    setReversibleError(null);
    claimOpIdsRef.current = new Map();
    setClaimOpen(false);
    // Was NOT reset. The checkbox is disabled when mineCount is 0, so switching
    // to a club where you have no assigned players left the filter stuck ON
    // with the only control that clears it greyed out - reload was the way out.
    setMineOnly(false);
    setRecordsHasMore(false);
    setRequests([]);
    setRequestsError(null);
    setPendingCount(0);
    setTickets([]);
    setTicketsError(null);
    setHeldTicketCount(0);
    setHeldTicketValue(null);
    ++ticketBookSeqRef.current;
    setTicketBook(null);
    setTakeBackId(null);
    setTakeBackReason('');
    setSentSearch('');
    setLimitDraft('');
    setInvoices([]);
    setInvoicesError(null);
    requestOpIdRef.current = null;
    void loadClub();
  }, [clubUuid, loadClub]);

  /**
   * The book the Transaction History reads: the whole club for staff who chose
   * it, an agent's downline when he chose it, otherwise the viewer's own. The
   * server applies the same rule, so this is a choice, never a grant.
   */
  const historyBook: HistoryBook = !roleResolved
    ? 'mine'
    : isClubStaffRole(myRole) && historyScope === 'club'
      ? 'club'
      : isAgentRole(myRole) && historyScope !== 'mine'
        ? 'downline'
        : 'mine';

  /** Every roster page has landed, so a total or an absence read off it is true. */
  const rosterComplete =
    roleResolved && !loading && !loadError && !rosterLoadingMore && !rosterWarning;
  /**
   * The saved player filter, while it still names someone this book can show.
   * It outlives the visit, and a player who left the downline was still sent
   * to the server, which answers nothing for him: an empty history under a
   * picker reading "Whole Downline" (2026-12-22). The saved choice itself is
   * the player's and is never rewritten.
   */
  const historyPersonHeld = useSavedChoiceHeld(
    historyPerson,
    downline.some(
      (row) => row.userId === historyPerson && row.depth >= 1 && row.userId !== user?.id
    ),
    rosterComplete
  );
  const activeHistoryPerson =
    historyBook === 'downline' && historyPersonHeld ? historyPerson : null;

  /** A feed row as the Transaction History shows it, read from the viewer's side. */
  const toTradeRecord = useCallback((raw: HistoryFeedRow, viewer: string): TradeRecordRow => {
    // A HORSE IS NEVER NAMED (cashier launch round 3, contract 2). A
    // treasury-funded seat is presented as the Club Bank send it is
    // BEFORE anything reads its kind, note or metadata, so its label,
    // route, sentence, receipt, search and copied text are a human
    // send's. Never dropped: its amount counts in every total.
    const r = presentChipTransaction(raw);
    // Read by the wallet that moved, not by the row's two sides: a
    // cash-out lands in the agent wallet of WHOEVER ACCEPTED it, and the
    // request itself never paid the agent it was sent to.
    const direction = ledgerDirection(r, viewer);
    const out = direction === 'out';
    const managed = direction === 'managed';
    const nameOf = new Map<string, string>();
    if (r.from_user_id && r.from_name) nameOf.set(r.from_user_id, r.from_name);
    if (r.to_user_id && r.to_name) nameOf.set(r.to_user_id, r.to_name);
    const otherName = out ? r.to_name : r.from_name;
    return {
      id: r.id,
      createdAt: r.created_at,
      type: (r.transaction_type as string) || 'transfer',
      amount: Number(r.amount) || 0,
      ...(exactDecimalText(r.amount_text) !== undefined
        ? { amountText: exactDecimalText(r.amount_text) }
        : {}),
      direction,
      // A third party reads a Club Bank send by the pot that paid,
      // never its operator: a send nobody pressed reads the same.
      // An entry with no recipient (a tournament buy-in) is not a
      // transfer to a member: it reads as what it is instead of
      // "Transfer X To A Member". A send whose sender is the Club Bank
      // still reads as the pot that paid.
      counterparty: managed
        ? r.to_user_id
          ? `${thirdPartySender(r, r.from_name)} To ${r.to_name || 'A Member'}`
          : `${txLabel(r.transaction_type)} By ${thirdPartySender(r, r.from_name)}`
        : otherName || 'Club',
      twoSided: Boolean(r.to_user_id),
      route: walletRoute(r),
      title: ledgerRowTitle(r, r.from_name, r.to_name, viewer),
      sign: ledgerDisplaySign(r, viewer),
      // The receipt's summary prints the receipt's own exact figure, so
      // the sentence and the headline above it never disagree (C1-14).
      narrative: describeChipTransaction(r, nameOf, viewer, (figure) =>
        exactChipFigure(Number(figure) || 0)
      ),
      requestStatus: r.request_status ?? null,
      requestCreatedAt: r.request_created_at ?? null,
      invoiceNumber: r.invoice_number ?? null,
    };
  }, []);

  /** The filters a page was read under; a refresh keeps older pages only when they match. */
  const historyFilterKey = `${clubUuid}|${historyBook}|${historyKind}|${historyRange}|${activeHistoryPerson ?? ''}|${historySearch}`;
  const recordsKeyRef = useRef<string | null>(null);

  // Retire the prior book before paint, including its in-flight older page.
  // The new filter must never label the old book's rows or receipt as its own.
  useLayoutEffect(() => {
    retireRecordReads(recordSeqRef, recordFilterEpochRef);
    recordsKeyRef.current = null;
    setRecords([]);
    setRecordsHasMore(false);
    setRecordsLoading(true);
    setRecordsLoadingMore(false);
    setRecordsError(null);
    setReceipt(null);
    // The counters as they stand when the book is retired, not as they stood
    // when it opened: every read in between has advanced them.
    return () => retireRecordReads(recordSeqRef, recordFilterEpochRef);
  }, [historyFilterKey]);

  const loadRecords = useCallback(async () => {
    if (!user?.id || !clubUuid || !roleResolved) return false;
    const seq = ++recordSeqRef.current;
    const viewer = user.id;
    const key = historyFilterKey;
    setRecordsLoading(true);
    setRecordsError(null);
    try {
      // One server-owned door for every viewer. The browser never filters
      // chip_transactions itself; it asks for a book, a type, a date range, a
      // player and a search, and the server answers with the club's rows only
      // to an owner, co-owner or admin, a downline's only to its agent, and
      // otherwise the viewer's own.
      const { data, error } = await selectTextTwins(
        supabase.rpc('fn_cashier_history_feed', {
          p_club_id: clubUuid,
          p_scope: historyBook,
          p_kind: historyKind,
          p_from: historyRangeStart(historyRange),
          p_to: null,
          p_person: activeHistoryPerson,
          p_search: historySearch || null,
          p_before_at: null,
          p_before_id: null,
          // One sentinel row says whether an older page exists.
          p_limit: HISTORY_PAGE + 1,
        }),
        HISTORY_FEED_SELECT
      );
      if (!isMounted.current || seq !== recordSeqRef.current) return false;
      // A discarded error rendered as "No trades recorded yet", which is a
      // different statement from "we could not read them".
      if (error) throw error;
      const exactReference = cashierLedgerUuid(historySearch);
      const candidates = (data || []) as HistoryFeedRow[];
      // A receipt link may only display its own ledger row, including while an
      // older serving schema still interprets the UUID as an ordinary name.
      const rows = exactReference
        ? candidates.filter((row) => row.id === exactReference)
        : candidates;
      const firstPage = rows.slice(0, HISTORY_PAGE).map((raw) => toTradeRecord(raw, viewer));
      const sameFilters = recordsKeyRef.current === key;
      recordsKeyRef.current = key;
      setRecords((previous) => {
        // A refresh under the same filters keeps the older pages already read
        // below the newest one; a new filter starts again.
        if (!sameFilters || firstPage.length < HISTORY_PAGE) return firstPage;
        const last = firstPage[firstPage.length - 1];
        const seen = new Set(firstPage.map((row) => row.id));
        const older = previous.filter(
          (row) =>
            !seen.has(row.id) &&
            (row.createdAt < last.createdAt ||
              (row.createdAt === last.createdAt && row.id < last.id))
        );
        return [...firstPage, ...older];
      });
      if (!sameFilters || rows.length <= HISTORY_PAGE)
        setRecordsHasMore(rows.length > HISTORY_PAGE);
      return true;
    } catch (e) {
      reportError(e, 'CashierTradePage.records');
      if (isMounted.current && seq === recordSeqRef.current) {
        // An emptied list is no longer the book an older page continues.
        // Retire any pending older page with it, and forget the filter key so
        // Retry starts from page one: otherwise the late older page landed on
        // the empty list and Retry merged it back below a fresh first page,
        // silently dropping every row between the two.
        ++recordFilterEpochRef.current;
        recordsKeyRef.current = null;
        setRecords([]);
        setRecordsHasMore(false);
        setRecordsLoadingMore(false);
        setRecordsError('Could Not Load Your Transaction History.');
      }
      return false;
    } finally {
      if (isMounted.current && seq === recordSeqRef.current) setRecordsLoading(false);
    }
  }, [
    user?.id,
    clubUuid,
    roleResolved,
    historyBook,
    historyKind,
    historyRange,
    activeHistoryPerson,
    historySearch,
    historyFilterKey,
    toTradeRecord,
  ]);

  /** The next older page, read from the last row on screen (an index range, never an offset). */
  const loadOlderRecords = useCallback(async () => {
    if (!user?.id || !clubUuid || !roleResolved || recordsLoadingMore) return;
    const last = records[records.length - 1];
    if (!last) return;
    // A head refresh keeps the same immutable older book. Only changing the
    // filters or leaving this view retires its pending older-page request.
    const filterEpoch = recordFilterEpochRef.current;
    const viewer = user.id;
    setRecordsLoadingMore(true);
    try {
      const { data, error } = await selectTextTwins(
        supabase.rpc('fn_cashier_history_feed', {
          p_club_id: clubUuid,
          p_scope: historyBook,
          p_kind: historyKind,
          p_from: historyRangeStart(historyRange),
          p_to: null,
          p_person: activeHistoryPerson,
          p_search: historySearch || null,
          p_before_at: last.createdAt,
          p_before_id: last.id,
          p_limit: HISTORY_PAGE + 1,
        }),
        HISTORY_FEED_SELECT
      );
      if (!isMounted.current || filterEpoch !== recordFilterEpochRef.current) return;
      if (error) throw error;
      const rows = (data || []) as HistoryFeedRow[];
      const page = rows.slice(0, HISTORY_PAGE).map((raw) => toTradeRecord(raw, viewer));
      setRecords((previous) => {
        const seen = new Set(previous.map((row) => row.id));
        return [...previous, ...page.filter((row) => !seen.has(row.id))];
      });
      setRecordsHasMore(rows.length > HISTORY_PAGE);
    } catch (e) {
      reportError(e, 'CashierTradePage.recordsOlder');
      if (isMounted.current && filterEpoch === recordFilterEpochRef.current)
        toast?.error?.('Older Transactions Could Not Be Loaded');
    } finally {
      if (isMounted.current && filterEpoch === recordFilterEpochRef.current)
        setRecordsLoadingMore(false);
    }
  }, [
    user?.id,
    clubUuid,
    roleResolved,
    recordsLoadingMore,
    records,
    historyBook,
    historyKind,
    historyRange,
    activeHistoryPerson,
    historySearch,
    toTradeRecord,
    toast,
  ]);

  useEffect(() => {
    if (tab === 'record') void loadRecords();
  }, [tab, loadRecords, recordsReload]);

  /* SERVER SEARCH (Dan 2026-10-24): a name or an invoice number searches the
     whole history, not only the rows already on screen. Debounced so a typed
     name is one request. */
  useEffect(() => {
    const typed = recordQuery.trim();
    const timer = setTimeout(() => setHistorySearch(typed), 350);
    return () => clearTimeout(timer);
  }, [recordQuery]);

  /* TRUE TOTALS (Dan 2026-10-24). From the server over the WHOLE filtered
     book, never the sum of the rows on screen: one wallet's In, Out and Net
     (the viewer's, or the player picked inside a downline), a downline's as
     one group, or the whole club's entries, chips moved and cash-outs paid.
     Read after the rows, on its own sequence, so a slow total never holds the
     list back and an older filter's total never lands beside newer rows. A
     total that could not be read says so; it is never shown as 0. Club
     totals count each closed day once; while days are still being counted
     the answer says so and is asked again. */
  const totalsSeqRef = useRef(0);
  const historySummaryKey = JSON.stringify([
    clubUuid,
    historyBook,
    historyKind,
    historyRange,
    activeHistoryPerson,
    historySearch,
  ]);
  useEffect(() => {
    if (tab !== 'record' || !user?.id || !clubUuid || !roleResolved) return;
    const seq = ++totalsSeqRef.current;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    setHistoryTotalsState('loading');
    const ask = async (attempt: number) => {
      try {
        const filters = {
          p_club_id: clubUuid,
          p_scope: historyBook,
          p_kind: historyKind,
          p_from: historyRangeStart(historyRange),
          p_to: null,
          p_person: activeHistoryPerson,
        };
        // A searched list has its own total, over every entry the search finds.
        const { data, error } = historySearch
          ? await supabase.rpc('fn_cashier_history_search_summary', {
              ...filters,
              p_search: historySearch,
            })
          : await supabase.rpc('fn_cashier_history_summary', filters);
        if (!active || !isMounted.current || seq !== totalsSeqRef.current) return;
        if (error) throw error;
        const t = (data ?? null) as Record<string, unknown> | null;
        if (!t || !['club', 'wallet', 'group'].includes(String(t.mode)))
          throw new Error('Invalid history summary');
        if (t?.mode === 'club') {
          const entries = historyTotalNumber(t.entries);
          const volume = historyTotalAmount(t.volume);
          const cashoutsPaid = historyTotalAmount(t.cashouts_paid);
          if (typeof t.complete !== 'boolean') throw new Error('Invalid history summary');
          const complete = t.complete === true;
          setHistoryTotals({
            filterKey: historySummaryKey,
            mode: 'club',
            entries,
            volume,
            cashoutsPaid,
            complete,
          });
          setHistoryTotalsState('ready');
          if (!complete && attempt < 40) {
            const scheduleNext = () => {
              timer = setTimeout(() => {
                if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
                  const resume = () => {
                    if (document.visibilityState === 'hidden') return;
                    document.removeEventListener('visibilitychange', resume);
                    if (active && isMounted.current && seq === totalsSeqRef.current) {
                      void ask(attempt + 1);
                    }
                  };
                  document.addEventListener('visibilitychange', resume);
                  return;
                }
                void ask(attempt + 1);
              }, 1200);
            };
            scheduleNext();
          }
          return;
        }
        const incoming = historyTotalAmount(t.incoming);
        const outgoing = historyTotalAmount(t.outgoing);
        const net = historyTotalAmount(t.net);
        setHistoryTotals({
          filterKey: historySummaryKey,
          mode: t?.mode === 'group' ? 'group' : 'wallet',
          incoming,
          outgoing,
          net,
        });
        setHistoryTotalsState('ready');
      } catch (e) {
        if (!active || !isMounted.current || seq !== totalsSeqRef.current) return;
        reportError(e, 'CashierTradePage.historyTotals');
        setHistoryTotals(null);
        setHistoryTotalsState('unavailable');
      }
    };
    void ask(0);
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [
    tab,
    user?.id,
    clubUuid,
    roleResolved,
    historyBook,
    historyKind,
    historyRange,
    activeHistoryPerson,
    historySummaryKey,
    historySearch,
    recordsReload,
  ]);

  /** Download the filtered book as a CSV, every page the server will give. */
  const exportHistory = useCallback(async () => {
    if (!user?.id || !clubUuid || !roleResolved || historyExporting) return;
    const owningView = transferView.current;
    const authorityEpoch = transferAuthorityEpoch.current;
    const isCurrentExport = () =>
      isMounted.current &&
      transferView.current === owningView &&
      transferAuthorityEpoch.current === authorityEpoch;
    const viewer = user.id;
    const club = clubUuid;
    setHistoryExporting(true);
    try {
      const pageSize = 250;
      const from = historyRangeStart(historyRange);
      const rows: unknown[][] = [];
      let truncated = false;
      let before: { at: string; id: string } | null = null;
      while (rows.length < HISTORY_EXPORT_CAP) {
        if (!isCurrentExport()) return;
        const { data, error } = await selectTextTwins(
          supabase.rpc('fn_cashier_history_feed', {
            p_club_id: club,
            p_scope: historyBook,
            p_kind: historyKind,
            p_from: from,
            p_to: null,
            p_person: activeHistoryPerson,
            p_search: historySearch || null,
            p_before_at: before?.at ?? null,
            p_before_id: before?.id ?? null,
            p_limit: pageSize + 1,
          }),
          HISTORY_FEED_SELECT
        );
        if (!isCurrentExport()) return;
        if (error) throw error;
        const page = (data || []) as HistoryFeedRow[];
        for (const raw of page.slice(0, pageSize)) {
          const r = presentChipTransaction(raw);
          const direction = ledgerDirection(r, viewer);
          rows.push([
            new Date(r.created_at).toISOString(),
            txLabel(r.transaction_type),
            direction === 'in' ? 'In' : direction === 'out' ? 'Out' : 'Transfer',
            r.from_name || (r.from_user_id ? 'A Member' : 'Club'),
            r.to_name || (r.to_user_id ? 'A Member' : ''),
            exactDecimalText(r.amount_text) ??
              (Math.round((Number(r.amount) || 0) * 100) / 100).toFixed(2),
            walletRoute(r) ?? '',
            ledgerRowTitle(r, r.from_name, r.to_name, viewer) ?? r.notes ?? '',
            r.invoice_number ?? '',
            cashoutStatusLabel(r.request_status) ?? '',
            r.id,
          ]);
        }
        if (page.length <= pageSize) break;
        const last = page[pageSize - 1];
        before = { at: last.created_at, id: last.id };
        if (rows.length >= HISTORY_EXPORT_CAP) truncated = true;
      }
      if (!isCurrentExport()) return;
      const csv = toCsv(
        [
          'Date',
          'Type',
          'Direction',
          'From',
          'To',
          'Chips',
          'Route',
          'Detail',
          'Invoice',
          'Cash-Out Status',
          'Entry',
        ],
        rows
      );
      const stamp = new Date().toISOString().slice(0, 10);
      const book =
        historyBook === 'club' ? 'club' : historyBook === 'downline' ? 'downline' : 'mine';
      const saved = await downloadCsv(
        `transaction-history-${book}-${historyKind}-${historyRange}-${stamp}.csv`,
        csv,
        isCurrentExport
      );
      if (!isCurrentExport()) return;
      if (!saved) toast?.error?.('This Device Could Not Save The File');
      else if (truncated)
        toast?.success?.(`Downloaded The Newest ${HISTORY_EXPORT_CAP.toLocaleString()} Entries`);
      else toast?.success?.(`Downloaded ${rows.length.toLocaleString()} Entries`);
    } catch (e) {
      if (!isCurrentExport()) return;
      reportError(e, 'CashierTradePage.historyExport');
      if (isMounted.current) toast?.error?.('The Transaction History Could Not Be Downloaded');
    } finally {
      if (isMounted.current) setHistoryExporting(false);
    }
  }, [
    user?.id,
    clubUuid,
    roleResolved,
    historyExporting,
    historyBook,
    historyKind,
    historyRange,
    activeHistoryPerson,
    historySearch,
    toast,
  ]);

  /* A cash-out accepted (or a send made) while the Transaction History is open
     lands in it without a manual refresh: the accept writes the row the
     history reads, and the bus says a balance moved. A burst collapses into
     one read, exactly as useClubPendingCashouts does. */
  useEffect(() => {
    if (tab !== 'record') return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let missedWhileHidden = false;
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => setRecordsReload((value) => value + 1), 500);
    };
    const soon = (busEvent?: { payload?: unknown }) => {
      const payload = busEvent?.payload as { clubId?: string; userId?: string } | undefined;
      if (payload?.clubId && clubUuid && payload.clubId !== clubUuid) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        missedWhileHidden = true;
        return;
      }
      schedule();
    };
    const onVisibility = () => {
      if (document.visibilityState !== 'hidden' && missedWhileHidden) {
        missedWhileHidden = false;
        schedule();
      }
    };
    const offBalance = masterBus.subscribe('BALANCE_UPDATED', soon);
    const offMutation = masterBus.subscribe('DATA_MUTATED', soon);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      if (timer) clearTimeout(timer);
      offBalance?.();
      offMutation?.();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [tab, clubUuid]);

  // ── Chip requests (Chip Request tab) ───────────────────────────────────────
  /** Open chip requests in this club. Drives the tab badge. */
  const [pendingCount, setPendingCount] = useState(0);

  const loadRequests = useCallback(async () => {
    if (!user?.id || !clubUuid) return false;
    const seq = ++reqSeqRef.current;
    let complete = true;
    setRequestsLoading(true);
    setRequestsError(null);
    try {
      let query = supabase
        .from('chip_requests')
        .select('id, requester_id, approver_id, amount, note, status, created_at')
        .eq('club_id', clubUuid)
        .in('status', ['pending']);
      const agentTier = ['super_agent', 'agent', 'sub_agent'].includes(myRole);
      if (agentTier) {
        const safeUserId = sanitizePostgrestFilterValue(user.id);
        query = query.or(`requester_id.eq.${safeUserId},approver_id.eq.${safeUserId}`);
      }
      const { data, error } = await query.order('created_at', { ascending: false }).limit(100);
      if (error) throw error;
      // NEVER OFFER AN APPROVE THE SERVER WILL REFUSE (audit 2026-08-26).
      // fn_respond_chip_request lets agent-tier roles answer only requests
      // ADDRESSED to them, but this list showed an agent every pending
      // request in the club with live Approve buttons - each tap a
      // guaranteed "this request is not addressed to you". Staff keep the
      // whole queue; agents see their own requests and their own inbox.
      const visible = (data || []).filter(
        (r) => !agentTier || r.requester_id === user.id || r.approver_id === user.id
      );
      const ids = [...new Set(visible.map((r) => r.requester_id as string))];
      const names = new Map<string, string>();
      if (ids.length > 0) {
        const { data: profs, error: profilesError } = await supabase
          .from('profiles')
          .select(`id, ${PLAYER_NAME_COLUMNS}`)
          .in('id', ids);
        if (profilesError) {
          complete = false;
          reportError(profilesError, 'CashierTradePage.requestProfiles');
        }
        for (const pr of profs || []) names.set(pr.id as string, playerDisplayName(pr as any));
      }
      if (!isMounted.current || seq !== reqSeqRef.current) return false;
      // The head count is exact; this page is capped at 100. A full page says
      // "at least 100", so it may only RAISE the badge; a short page is the
      // whole queue and is the truth (launch audit 2026-10-09, P-17).
      const pageComplete = (data || []).length < 100;
      setPendingCount((held) => (pageComplete ? visible.length : Math.max(held, visible.length)));
      setRequests(
        visible.map((r) => ({
          id: r.id as string,
          requesterId: r.requester_id as string,
          requesterName: names.get(r.requester_id as string) || 'Player',
          amount: Number(r.amount) || 0,
          note: (r.note as string) || null,
          status: (r.status as string) || 'pending',
          createdAt: r.created_at as string,
          mine: r.requester_id === user.id,
        }))
      );
      return complete;
    } catch (e) {
      reportError(e, 'CashierTradePage.loadRequests');
      // Silent before: a pending request the user has to answer was invisible
      // behind "No Open Chip Requests."
      if (isMounted.current && seq === reqSeqRef.current)
        setRequestsError('Could Not Load Chip Requests.');
      return false;
    } finally {
      if (isMounted.current && seq === reqSeqRef.current) setRequestsLoading(false);
    }
  }, [user?.id, clubUuid, myRole]);

  useEffect(() => {
    if (tab === 'request') loadRequests();
  }, [tab, loadRequests]);

  // ── Tickets tab data (audit 2026-08-26) ────────────────────────────────────
  const loadTickets = useCallback(async () => {
    if (!user?.id || !clubUuid) return false;
    const seq = ++ticketSeqRef.current;
    let complete = true;
    setTicketsLoading(true);
    setTicketsError(null);
    try {
      // RLS already scopes reads; this narrows to the rows the viewer can ACT
      // on - tickets in their hand and tickets they issued.
      // Keep the recent history window, but never let closed or newer sent
      // tickets push an actionable ticket out of the vault. Page by unique
      // UUID, then restore chronological order for display.
      const vault = () =>
        supabase
          .from('tournament_tickets')
          .select('id, holder_id, issued_by, value, note, status, redemption_mode, created_at')
          .eq('club_id', clubUuid)
          .or(
            `holder_id.eq.${sanitizePostgrestFilterValue(user.id)},issued_by.eq.${sanitizePostgrestFilterValue(user.id)}`
          );
      const { data: history, error } = await vault()
        .in('status', ['cancelled', 'redeemed'])
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(100);
      if (error || !history) throw error || new Error('Ticket History Unavailable');
      const data = [...history];
      let cursor: string | undefined;
      while (isMounted.current && seq === ticketSeqRef.current) {
        let query = vault().eq('status', 'issued').order('id', { ascending: false }).limit(100);
        if (cursor) query = query.lt('id', cursor);
        const { data: active, error: activeError } = await query;
        if (activeError || !active) throw activeError || new Error('Open Tickets Unavailable');
        data.push(...active);
        if (active.length < 100) break;
        const next = cashierLedgerUuid(active[active.length - 1].id);
        if (!next || (cursor && next >= cursor)) throw new Error('Invalid Ticket Cursor');
        cursor = next;
      }
      if (!isMounted.current || seq !== ticketSeqRef.current) return false;
      data.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
      const ids = new Set<string>();
      for (const t of data || []) {
        if (t.holder_id) ids.add(t.holder_id as string);
        if (t.issued_by) ids.add(t.issued_by as string);
      }
      const names = new Map<string, string>();
      const people = Array.from(ids);
      for (let offset = 0; offset < people.length; offset += 75) {
        if (!isMounted.current || seq !== ticketSeqRef.current) return false;
        const { data: profs, error: profilesError } = await supabase
          .from('profiles')
          .select(`id, ${PLAYER_NAME_COLUMNS}`)
          .in('id', people.slice(offset, offset + 75));
        if (profilesError) {
          complete = false;
          reportError(profilesError, 'CashierTradePage.ticketProfiles');
        }
        for (const pr of profs || []) names.set(pr.id as string, playerDisplayName(pr as any));
      }
      if (!isMounted.current || seq !== ticketSeqRef.current) return false;
      setTickets(
        (data || []).map((t) => {
          const held = t.holder_id === user.id;
          return {
            id: t.id as string,
            value: Number(t.value) || 0,
            note: (t.note as string) || null,
            status: (t.status as string) || 'issued',
            redemptionMode: (t.redemption_mode as string) || 'wallet_chips',
            createdAt: t.created_at as string,
            holderId: t.holder_id as string,
            issuedById: t.issued_by as string,
            held,
            promo: t.note === PROMO_TICKET_NOTE,
            otherName:
              names.get(held ? (t.issued_by as string) : (t.holder_id as string)) || 'Member',
          };
        })
      );
      // The full ticket book and the dedicated holder read own the badge.
      return complete;
    } catch (e) {
      reportError(e, 'CashierTradePage.loadTickets');
      // "No Tickets" is a different statement from "we could not read them".
      if (isMounted.current && seq === ticketSeqRef.current)
        setTicketsError('Could Not Load Your Tickets.');
      return false;
    } finally {
      if (isMounted.current && seq === ticketSeqRef.current) setTicketsLoading(false);
    }
  }, [user?.id, clubUuid]);

  /** The ticket book: counts, values, the club's outstanding, the limit, reasons. */
  const loadTicketBook = useCallback(async () => {
    if (!user?.id || !clubUuid) return false;
    const seq = ++ticketBookSeqRef.current;
    try {
      const book = await readTicketBook(clubUuid);
      if (!isMounted.current || seq !== ticketBookSeqRef.current) return false;
      setTicketBook(book);
      if (book) {
        // An earlier capped holder read must not replace the aggregate.
        ++heldTicketCountVersion.current;
        setHeldTicketCount(book.heldCount);
        setHeldTicketValue(book.heldValue);
      }
      if (book?.dailyLimit != null) setLimitDraft((draft) => draft || String(book.dailyLimit));
      return book !== null;
    } catch (e) {
      // An older database has no book yet; the vault still lists every ticket.
      reportError(e, 'CashierTradePage.loadTicketBook');
      if (isMounted.current && seq === ticketBookSeqRef.current) setTicketBook(null);
      return false;
    }
  }, [user?.id, clubUuid]);

  useEffect(() => {
    if (tab === 'tickets') void loadTicketBook();
  }, [tab, loadTicketBook]);

  /** The owner sets (or clears, with an empty field) the club's daily ticket limit. */
  const saveTicketLimit = async (clear = false) => {
    if (!clubUuid || limitSaving) return;
    if (!requireOnline()) return;
    const raw = clear ? '' : limitDraft.trim();
    const parsed = raw === '' ? null : Number(raw.replace(/,/g, ''));
    if (parsed !== null && (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1e9)) {
      toast?.error?.('Enter A Positive Chip Amount, Or Clear The Limit');
      return;
    }
    setLimitSaving(true);
    try {
      const res = await setTicketSendLimit(clubUuid, parsed);
      if (!res.success) throw new Error(res.error || 'The Limit Could Not Be Saved');
      if (clear) setLimitDraft('');
      toast?.success?.(
        parsed === null
          ? 'Daily Ticket Limit Cleared'
          : `Daily Ticket Limit Set To ${formatWalletChips(parsed)} Chips`
      );
      void loadTicketBook();
    } catch (e) {
      reportError(e, 'CashierTradePage.saveTicketLimit');
      toast?.error?.((e as Error).message || 'The Limit Could Not Be Saved');
    } finally {
      if (isMounted.current) setLimitSaving(false);
    }
  };

  /* A ticket waits for days: re-read the counts when the player comes back to
     this tab instead of holding a subscription open (Dan 2026-12-10). */
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      void loadMyWallets();
      void loadHeldTicketCount();
      if (tab === 'tickets') {
        void loadTickets();
        void loadTicketBook();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [tab, loadMyWallets, loadHeldTicketCount, loadTickets, loadTicketBook]);

  useEffect(() => {
    if (tab === 'tickets') void loadTickets();
  }, [tab, loadTickets]);

  /**
   * Redeem (holder) or cancel (issuer) one ticket. Both RPCs MOVE CHIPS -
   * redeem credits the holder's playing balance, cancel refunds the escrow to
   * the issuer - so this carries the same double-tap guard as every other
   * money action on this page. The server holds every rule either way:
   * fn_redeem refuses a ticket that is not yours or not issued, fn_cancel
   * refuses a non-issuer and (since the 2026-08-26 migration) refuses to
   * burn an escrow whose refund has nowhere to land.
   */
  const actOnTicket = async (row: TicketRow, action: 'redeem' | 'cancel', reason = '') => {
    // Entry-only tickets remain noncash instruments for their full lifetime.
    // Keep this guard behind the hidden buttons as defense in depth against a
    // stale render or a future caller invoking this handler directly.
    if (row.redemptionMode !== 'wallet_chips') {
      toast?.error?.('Tournament Entry Tickets Can Only Be Used When Registering For An Event.');
      return;
    }
    if (!requireOnline()) return;
    if (ticketActingRef.current) return;
    // Dan 2026-12-10: a take-back always tells the holder why.
    const reasonError = action === 'cancel' ? ticketReasonError(reason) : null;
    if (reasonError) {
      toast?.error?.(reasonError);
      return;
    }
    const current = captureCashierActionView();
    ticketActingRef.current = true;
    setTicketActingId(row.id);
    try {
      const { data, error, reasonKept } =
        action === 'redeem'
          ? {
              ...(await supabase.rpc('fn_redeem_tournament_ticket', { p_ticket_id: row.id })),
              reasonKept: true,
            }
          : await cancelTicketDoor(row.id, reason);
      if (!current()) return;
      if (error) throw error;
      const res = data as { success?: boolean; error?: string; refund_wallet?: string } | null;
      if (!res || typeof res.success !== 'boolean')
        throw new Error('Ticket Outcome Needs Verification');
      if (!res.success) throw new Error(res.error || 'The Ticket Could Not Be Updated');
      toast?.success?.(
        action === 'redeem'
          ? `Redeemed A Ticket Worth ${fmt(row.value)} Chips`
          : res.refund_wallet === 'promo_wallet'
            ? `Cancelled The Ticket. ${fmt(row.value)} Chips Are Back In Your Promo Wallet`
            : `Cancelled The Ticket. ${fmt(row.value)} Chips Are Back In Your Balance`
      );
      if (!reasonKept)
        toast?.info?.('The Reason Could Not Be Saved, So The Player Was Not Told Why');
      if (action === 'cancel') {
        setTakeBackId(null);
        setTakeBackReason('');
      }
      masterBus.emit('BALANCE_UPDATED', { source: 'tournament_ticket', userId: user?.id || '' });
      announceTicketsChanged();
      // A cancelled promo ticket lands back in the promo wallet.
      void loadBankBalance();
      void loadHeldTicketCount();
      void loadTickets();
      void loadTicketBook();
    } catch (e) {
      reportError(e, 'CashierTradePage.actOnTicket');
      if (current()) toast?.error?.((e as Error).message || 'The Ticket Could Not Be Updated');
    } finally {
      ticketActingRef.current = false;
      if (isMounted.current) setTicketActingId(null);
    }
  };

  useEffect(() => {
    void loadPendingCount();
  }, [loadPendingCount]);

  useEffect(() => {
    void loadHeldTicketCount();
  }, [loadHeldTicketCount]);

  const respondToRequest = async (id: string, action: 'approve' | 'decline' | 'cancel') => {
    if (!requireOnline()) return;
    // Approving a chip request performs the same conserved ledger move as a
    // Send Out. The row's three buttons were never disabled and there was no
    // busy state, so a double-tap fired two RPCs and the second's refusal
    // surfaced as a sanitised toast - or was dropped entirely.
    if (respondingRef.current) return;
    const current = captureCashierActionView();
    respondingRef.current = true;
    setRespondingId(id);
    try {
      const { data, error } = await supabase.rpc('fn_respond_chip_request', {
        p_request_id: id,
        p_action: action,
      });
      if (!current()) return;
      if (error) throw error;
      const res = data as { success?: boolean; error?: string } | null;
      if (!res || typeof res.success !== 'boolean')
        throw new Error('Request Outcome Needs Verification');
      if (!res.success) throw new Error(res.error || 'Refused');
      toast?.success?.(
        action === 'approve'
          ? 'Request Approved'
          : action === 'decline'
            ? 'Request Declined'
            : 'Request Cancelled'
      );
      // The bus event re-reads this viewer's own wallets (loadMyWallets), which
      // an approval pays out of. The roster stays put (launch audit P-18).
      masterBus.emit('BALANCE_UPDATED', { source: 'chip_request', userId: user?.id || '' });
      loadRequests();
    } catch (e) {
      reportError(e, 'CashierTradePage.respondToRequest');
      if (current()) toast?.error?.((e as Error).message || 'Could Not Answer That Request');
    } finally {
      respondingRef.current = false;
      if (isMounted.current) setRespondingId(null);
    }
  };

  const askForChips = async () => {
    if (!requireOnline()) return;
    if (!user?.id || !clubUuid) {
      toast?.error?.('Choose A Club Cashier');
      return;
    }
    const parsedAsk = parseTradeAmount(askAmount);
    if (!parsedAsk.ok) {
      toast?.error?.(parsedAsk.error);
      return;
    }
    const raw = parsedAsk.value;
    const v = Math.round(raw * 100) / 100;
    if (v !== raw) {
      toast?.error?.('Chips Go To Two Decimal Places');
      return;
    }
    if (askingRef.current) return;
    const current = captureCashierActionView();
    askingRef.current = true;
    setAsking(true);
    try {
      const canonicalNote = askNote.trim() || null;
      const recovery = await reserveCashierChipRequestOperation(
        { userId: user.id, clubId: clubUuid, amount: v, note: canonicalNote },
        newOpId
      );
      if (!current()) return;
      if (!recovery) {
        toast?.error?.('Cashier Safety Storage Is Unavailable');
        return;
      }
      requestOpIdRef.current = recovery.operationId;
      const { data, error } = await supabase.rpc('fn_request_chips', {
        p_club_id: clubUuid,
        p_amount: v,
        p_note: canonicalNote,
        p_op_id: requestOpIdRef.current,
      });
      if (!current()) return;
      if (error) throw error;
      const res = data as { success?: boolean; error?: string; replayed?: boolean } | null;
      if (!res || typeof res.success !== 'boolean') {
        throw new Error('Request Outcome Needs Verification');
      }
      if (!res.success) {
        clearCashierChipRequestOperation(recovery);
        requestOpIdRef.current = null;
        throw new Error(res.error || 'Refused');
      }
      clearCashierChipRequestOperation(recovery);
      if (res.replayed === true) {
        // The key was held from an earlier request whose answer was lost, and
        // the server returned THAT request. Nothing was filed just now, and the
        // earlier one may have been answered days ago. The key is retired, so
        // the form left open can ask again.
        requestOpIdRef.current = null;
        toast?.warning?.('That Request Was Already Sent Earlier. No New Request Was Filed');
        loadRequests();
        return;
      }
      toast?.success?.('Chip Request Sent');
      setAskOpen(false);
      setAskAmount('');
      setAskNote('');
      requestOpIdRef.current = null;
      loadRequests();
    } catch (e) {
      reportError(e, 'CashierTradePage.askForChips');
      if (current()) toast?.error?.((e as Error).message || 'Could Not Send That Request');
    } finally {
      askingRef.current = false;
      if (isMounted.current) setAsking(false);
    }
  };

  useEffect(() => {
    requestOpIdRef.current = null;
  }, [askAmount, askNote, clubUuid]);

  // ── Settlement invoices: club weekly statements only ───────────────────────
  const loadInvoices = useCallback(async () => {
    if (!clubUuid || !user?.id || isHydrating) return false;
    const seq = ++invoiceSeqRef.current;
    const readCurrent = weeklyReadScope;
    invoiceReadScopeRef.current = readCurrent;
    setInvoices([]);
    setInvoicesLoading(true);
    setInvoicesError(null);
    try {
      const { rows } = await readClubWeeklyStatements({
        clubId: clubUuid,
        userId: user.id,
        limit: CLUB_WEEKLY_STATEMENT_LIMIT,
        isCurrent: readCurrent,
      });
      if (!isMounted.current || seq !== invoiceSeqRef.current) return false;
      if (!readCurrent()) throw new Error('Weekly Statement Account Or Club Changed');
      setInvoices(rows);
      return true;
    } catch (error) {
      reportError(error, 'CashierTradePage.loadInvoices');
      if (isMounted.current && seq === invoiceSeqRef.current) {
        setInvoicesError('Weekly Statements Are Unavailable.');
        setInvoices([]);
      }
      return false;
    } finally {
      if (isMounted.current && seq === invoiceSeqRef.current) setInvoicesLoading(false);
    }
  }, [clubUuid, user?.id, isHydrating, weeklyReadScope]);

  useEffect(() => {
    if (tab === 'leaderboard') void loadInvoices();
    // invoicesReload, so Retry has something to change. The button used to call
    // setTab('leaderboard') from inside the leaderboard tab, which is a no-op:
    // deps never changed, no refetch happened, and the error banner sat there
    // with a button that did nothing.
  }, [tab, loadInvoices, invoicesReload]);
  const visibleInvoices = invoiceReadScopeRef.current?.() === true ? invoices : [];
  const weeklyStatementsUnavailable =
    invoicesError ||
    (!weeklyReadScope() ? 'Weekly Statements Are Unavailable For This Account.' : null);

  // ── Derived list ───────────────────────────────────────────────────────────
  /* Everyone the viewer can SEND to: the roster minus the viewer's own row. */
  const recipients = useMemo(() => downline.filter((r) => !r.isSelf), [downline]);
  const mineCount = useMemo(() => downline.filter((r) => r.isMine).length, [downline]);
  /** What the reader's own assigned players are holding, for the strip. */
  const mineTotal = useMemo(
    () => sumChips(downline.filter((r) => r.isMine).map((r) => r.chipBalance)),
    [downline]
  );

  const { addRecipient } = useRecentRecipients(user?.id, clubUuid, 'cashier');
  // Request Cashout is a page of the Cashier with its own address (Dan
  // 2026-12-24), so the phone's Back returns here and a reload stays on it.
  const cashoutPageRequested = new URLSearchParams(location.search).get('view') === 'cashout';
  const openCashoutPage = () => {
    const query = new URLSearchParams(location.search);
    query.set('view', 'cashout');
    navigate(
      { pathname: location.pathname, search: query.toString() },
      { state: { cashoutFromCashier: true } }
    );
  };
  const closeCashoutPage = useCallback(() => {
    if ((location.state as { cashoutFromCashier?: boolean } | null)?.cashoutFromCashier) {
      navigate(-1);
      return;
    }
    const query = new URLSearchParams(location.search);
    query.delete('view');
    navigate({ pathname: location.pathname, search: query.toString() }, { replace: true });
  }, [location.pathname, location.search, location.state, navigate]);
  const [clubMinCashout, setClubMinCashout] = useState<number | null>(null);
  useEffect(() => {
    if (!cashoutPageRequested || !clubUuid || !user?.id) return;
    let alive = true;
    void readClubMinCashoutSetting(clubUuid).then((setting) => {
      if (alive) setClubMinCashout(setting ? setting.minCashout : null);
    });
    return () => {
      alive = false;
    };
  }, [cashoutPageRequested, clubUuid, user?.id]);

  const rosterById = useMemo(() => new Map(downline.map((row) => [row.userId, row])), [downline]);

  const rosterRoles = useMemo(
    () =>
      Array.from(new Set(downline.map((row) => row.role))).sort(
        (a, b) => roleRank(b as ClubRole) - roleRank(a as ClubRole)
      ),
    [downline]
  );
  /** The saved role filter, while somebody on the roster still holds that role. */
  const roleFilterHeld = useSavedChoiceHeld(
    roleFilter,
    roleFilter === 'all' || rosterRoles.includes(roleFilter),
    rosterComplete
  );
  const activeRoleFilter = roleFilterHeld ? roleFilter : 'all';

  // Only subscribe to the visible, authorized cashier page. Observer actions
  // stay independent of the recipient selection and the transaction dock.
  const cardClub =
    tab === 'trade' && roleResolved && myRole !== 'player' && !loading && !loadError
      ? clubUuid
      : null;
  const cardSeats = useClubLiveSeats(cardClub);
  /* Where each listed member is (2026-12-31): it rides in the live answer
     this page already watches for its table strips, so it costs no request.
     A club that hides locations answers none. */
  const [cardLocations, setCardLocations] = useState<OnlineLocations>(NO_CARD_LOCATIONS);
  /* True once the live answer says this club shows locations. */
  const [cardLocationsShown, setCardLocationsShown] = useState(false);
  useEffect(() => {
    setCardLocations(NO_CARD_LOCATIONS);
    setCardLocationsShown(false);
    if (!cardClub) return;
    return watchClubOnlineLocations(cardClub, (answer, showLocations) => {
      setCardLocations(showLocations ? answer : NO_CARD_LOCATIONS);
      setCardLocationsShown(showLocations);
    });
  }, [cardClub]);

  const rosterList = useMemo(() => {
    let rows = downline;
    // "the players assigned to me" - the question an agent actually asks, and
    // one an owner could not ask at all before, because an owner sees the whole
    // club and nothing on the row said which of them were theirs.
    if (mineOnly) rows = rows.filter((r) => r.isMine);
    if (activeRoleFilter !== 'all') rows = rows.filter((r) => r.role === activeRoleFilter);
    const bySort = compareCashierRoster(rosterSort, rosterSortKeys);
    // A search is a question about a NAME. Answer it by match quality first
    // (rosterMatchRank), and only then by the chosen sort - a balance sort on
    // a search put the owner, at 0.00, twenty-first behind twenty horses
    // whose handles happened to contain the same four letters.
    const q = search.trim();
    rows = sortCashierRosterMatches(rows, search, bySort);
    if (groupByRole && !q) {
      // ROLE_RANK from types/clubRoles, not a local map. The local one listed
      // super_agent/agent/sub_agent/admin/player and OMITTED owner and
      // co_owner, so both fell to the `?? 9` default and sorted BELOW every
      // player - on the control called "Group By Role". That module exists
      // because there were once three role types and no two agreed.
      rows = [...rows].sort((a, b) => roleRank(b.role as ClubRole) - roleRank(a.role as ClubRole));
    }
    return rows;
  }, [downline, search, rosterSort, rosterSortKeys, groupByRole, mineOnly, activeRoleFilter]);

  /* THE DESK'S LIVE KEYS AND TAGS (2027-01-01). Player Management's own
     readings (src/lib/deskLiveView.ts), from the live answer this page already
     watches: nothing is requested, sent or saved. No key is pressed until the
     cashier presses one, so the list is the roster's own until then; a pressed
     key narrows `list` itself, so a selection it hides is caught by the same
     hidden-selection guard as a search or a role filter. */
  const deskStates = useMemo(
    () => deskLiveStates(rosterList, cardSeats.byUser, cardLocations),
    [rosterList, cardSeats.byUser, cardLocations]
  );
  const deskNow = useJustSatClock(cardSeats.seats);
  const deskFlags = useMemo(
    () =>
      deskAttention(rosterList, deskStates, cardLocations, deskNow, (row) =>
        holdsPlayerWallet(row.role)
      ),
    [rosterList, deskStates, cardLocations, deskNow]
  );
  const [deskLiveFilter, setDeskLiveFilter] = useState<LiveFilter | null>(null);
  useEffect(() => {
    setDeskLiveFilter(null);
  }, [clubUuid]);
  const activeLiveFilter = cardClub ? deskLiveFilter : null;
  const deskLiveCounts = useMemo(
    () => liveFilterCountsBy(rosterList, deskRowId, deskStates, deskFlags),
    [rosterList, deskStates, deskFlags]
  );
  const list = useMemo(
    () => filterByLiveBy(rosterList, deskRowId, activeLiveFilter, deskStates, deskFlags),
    [rosterList, activeLiveFilter, deskStates, deskFlags]
  );

  /* Sort keys for the WHOLE roster (fn_cashier_roster_sort_keys): the agent
  wallet, player wallet and last cashier transaction of every member in the
  viewer's scope. Re-read whenever the roster is re-read (after every send,
  claim or refresh), once its last page has landed. */
  useEffect(() => {
    setRosterSortKeys(new Map());
  }, [clubUuid]);
  useEffect(() => {
    if (!clubUuid || !roleResolved || myRole === 'player' || rosterLoadingMore) return;
    if (downline.length === 0 || orderedRoster === downline) return;
    let live = true;
    void (async () => {
      try {
        const { data, error } = await supabase.rpc('fn_cashier_roster_sort_keys', {
          p_club_id: clubUuid,
        });
        if (!live) return;
        if (error || !Array.isArray(data)) throw error ?? new Error('Roster Sort Keys Missing');
        setRosterSortKeys(mapCashierRosterSortKeys(data as Array<Record<string, unknown>>));
      } catch (error) {
        if (live) reportError(error, 'CashierTradePage.rosterSortKeys');
      } finally {
        // Without the keys the rows keep the order they have: that is final too.
        if (live) setOrderedRoster(downline);
      }
    })();
    return () => {
      live = false;
    };
  }, [clubUuid, roleResolved, myRole, rosterLoadingMore, downline, orderedRoster]);

  /* A MEMBER IS PICKED WHERE THEY STAND (2026-12-25). The rows are on screen
  while later pages and the sort keys are still arriving, and each arrival
  re-orders them, so a tap could land on a different member than the one under
  the finger. No row can be picked until the order it stands in is final. */
  const rosterOrderFinal = !rosterLoadingMore && orderedRoster === downline;

  const [rosterWalletBalances, setRosterWalletBalances] = useState<
    Record<string, Partial<Record<SendDestination, number>>>
  >({});
  const visibleIds = useMemo(
    () => list.slice(0, visibleCount).map((row) => row.userId),
    [list, visibleCount]
  );
  const visibleWalletIds = JSON.stringify(visibleIds);
  const { openMessage, composer } = usePlayerMessage(user?.id, clubUuid);
  const cardPresence = useLoadedPresence(cardClub ? visibleIds : []);
  const showCardResults = !!cardClub && !!user?.id && rosterOrderFinal;
  const cardWeek = useScopedRosterWinLoss(
    cardClub,
    visibleIds,
    'week',
    showCardResults,
    loadVersion.current,
    user?.id
  );
  const cardToday = useScopedRosterWinLoss(
    cardClub,
    visibleIds,
    'today',
    showCardResults,
    loadVersion.current,
    user?.id
  );
  // Spectating uses the signed-in roster and server watch access. A cash-out
  // identity may be unavailable even while the roster is ready to use.
  const watching = useRef<symbol | null>(null);
  useLayoutEffect(() => {
    return () => {
      watching.current = null;
    };
  }, [user?.id, clubParam, cardClub, tab]);
  const watchRecipient = async (
    table: Pick<LiveSeat, 'table_id' | 'tournament_id'>,
    row: Pick<DownlineRow, 'userId' | 'name'>,
    leftMessage: string = WATCH_LEFT_MESSAGE
  ) => {
    if (!cardClub || !user?.id) {
      toast.error(WATCH_ERROR_MESSAGE);
      return;
    }
    if (watching.current) {
      toast.warning('Checking Table Access');
      return;
    }
    const request = Symbol();
    watching.current = request;
    const watchCurrent = () => watching.current === request;
    lastRowTapRef.current = null;
    try {
      const result = await watchMemberTable(
        navigate,
        table,
        { userId: row.userId, name: row.name },
        watchCurrent
      );
      if (!watchCurrent()) return;
      if (result.status === 'left') {
        toast.error(leftMessage);
        recheckClubLiveSeats(cardClub);
      } else if (result.status === 'refused') toast.error(result.message);
      else if (result.status === 'error') toast.error(WATCH_ERROR_MESSAGE);
    } finally {
      if (watchCurrent()) watching.current = null;
    }
  };
  const ticketInventory = useRecipientTickets(cardClub, user?.id, visibleWalletIds, downline);
  useEffect(() => {
    if (!clubUuid || !roleResolved || myRole === 'player') return;
    let live = true;
    setRosterWalletBalances({});
    void (async () => {
      const ids = JSON.parse(visibleWalletIds) as string[];
      const balances: Record<string, Partial<Record<SendDestination, number>>> = {};
      try {
        const chunks: string[][] = [];
        for (let offset = 0; offset < ids.length; offset += 25) {
          chunks.push(ids.slice(offset, offset + 25));
        }
        const CONCURRENCY = 3;
        for (let start = 0; start < chunks.length; start += CONCURRENCY) {
          const responses = await Promise.all(
            chunks.slice(start, start + CONCURRENCY).map((chunk) =>
              supabase.rpc('fn_cashier_recipient_wallet_balances', {
                p_club_id: clubUuid,
                p_user_ids: chunk,
              })
            )
          );
          if (!live) return;
          for (const { data, error } of responses) {
            if (error) throw error;
            if (!Array.isArray(data)) throw new Error('Recipient Balance Response Missing');
            for (const row of data) {
              balances[row.user_id] = {};
              for (const wallet of ['player_wallet', 'agent_wallet'] as const) {
                if (row[wallet] != null && Number.isFinite(Number(row[wallet])))
                  balances[row.user_id][wallet] = Number(row[wallet]);
              }
            }
          }
        }
        if (live) setRosterWalletBalances(balances);
      } catch (error) {
        reportError(error, 'CashierTradePage.rosterWalletBalances');
      }
    })();
    return () => {
      live = false;
    };
  }, [clubUuid, roleResolved, myRole, visibleWalletIds, downline]);

  const agencyBalance = useMemo(() => sumChips(recipients.map((r) => r.chipBalance)), [recipients]);

  /* The search runs on the server over the whole history; the direction
     chips narrow the rows already read. */
  const filteredRecords = useMemo(
    () => records.filter((row) => recordDirection === 'all' || row.direction === recordDirection),
    [records, recordDirection]
  );

  /** The players an agent may pick inside his downline (never anyone outside it). */
  const downlinePeople = useMemo(
    () =>
      downline
        .filter((row) => row.depth >= 1 && row.userId !== user?.id)
        .map((row) => ({ id: row.userId, name: row.name || row.username || 'A Member' }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [downline, user?.id]
  );
  const historyPersonName =
    activeHistoryPerson != null
      ? (downlinePeople.find((p) => p.id === activeHistoryPerson)?.name ?? 'This Player')
      : null;

  const visibleTabs = useMemo<[TabKey, string][]>(() => {
    const all: [TabKey, string][] = [
      ['trade', 'Trade'],
      ['record', 'Transaction History'],
      ['leaderboard', 'Settlement Record'],
      ['request', 'Chip Requests'],
      ['tickets', 'Tickets'],
    ];
    return roleResolved && myRole === 'player'
      ? all.filter(([key]) => key === 'record' || key === 'request' || key === 'tickets')
      : all;
  }, [roleResolved, myRole]);

  /**
   * The active tab must always exist in the resolved role's tablist. This is a
   * generic invariant rather than a player/Trade special case, so a role change
   * or a future role-scoped tab cannot leave an invisible second-tab state.
   * Discard a choice the viewer lost access to and follow the new role.
   */
  useEffect(() => {
    if (tab === 'wallets' || !roleResolved || visibleTabs.length === 0) return;
    if (!visibleTabs.some(([key]) => key === tab)) setTab(null);
  }, [roleResolved, tab, visibleTabs]);

  useEffect(() => {
    setVisibleCount(25);
  }, [clubUuid, search, mineOnly, groupByRole, rosterSort, activeRoleFilter, activeLiveFilter]);

  // Search and filters can hide a selection. Track those IDs separately and
  // require the cashier to reveal or remove them before opening a form.
  const visibleRosterIds = useMemo(() => new Set(list.map((row) => row.userId)), [list]);
  const selectedRows = useMemo(
    () => Array.from(selected, (id) => rosterById.get(id)).filter((row) => row !== undefined),
    [selected, rosterById]
  );
  const hiddenSelectionIds = useMemo(
    () => Array.from(selected).filter((id) => !visibleRosterIds.has(id)),
    [selected, visibleRosterIds]
  );
  const picked = useMemo(
    () => selectedRows.filter((row) => visibleRosterIds.has(row.userId)),
    [selectedRows, visibleRosterIds]
  );

  /**
   * A changed amount or a changed selection is a NEW intent, so the retained
   * nonces must not carry into it. Retry the same batch unchanged and the ids
   * survive; touch either input and the next submission mints fresh ones.
   */
  useEffect(() => {
    // Equivalent rerenders (including roster refreshes) keep the restored
    // operation identity. Only an actual change to its inputs starts a new one.
    if (restoringTransferRecoveryRef.current === transferIntentSignature) return;
    restoringTransferRecoveryRef.current = null;
    submissionIdRef.current = null;
    opIdsRef.current = new Map();
    transferRecoveryScopeRef.current = null;
    // Editing the form retires its in-memory nonce, never an unresolved
    // remote outcome. Keep that journal available for explicit recovery.
    setTransferRecovery(null);
    if (user?.id && clubUuid) {
      setPendingRecovery(readCashierTransferRecovery(user.id, clubUuid));
    } else {
      setPendingRecovery(null);
    }
  }, [transferIntentSignature, user?.id, clubUuid]);

  useEffect(() => {
    setRecipientAmounts({});
    setRecipientWallets({});
    setBatchReceipt(null);
  }, [user?.id, clubUuid]);

  /* The toast this render holds, for the recovery effect below: it reads it
     when it starts, so it still runs only when the viewer or the club changes. */
  const recoveryToast = useRef(toast);
  recoveryToast.current = toast;
  useEffect(() => {
    if (!user?.id || !clubUuid) return;
    let live = true;
    const notify = recoveryToast.current;
    const view = transferView.current;
    setPendingRecovery(readCashierTransferRecovery(user.id, clubUuid));
    const current = () => live && isMounted.current && transferView.current === view;
    const confirmed = new Set<string>();
    let closed = false;
    let refusedCount = 0;
    const opening = restoreDurableCashierTransfers(user.id, clubUuid, async (saved) => {
      if (!current()) throw new Error('Cashier View Changed');
      try {
        const refused = new Set<string>();
        const receipts = await readOriginalReceipts(saved, current, refused);
        if (
          receipts === 'closed_without_send' ||
          (receipts.size === 0 &&
            Date.now() - saved.createdAt >= CASHIER_SEND_REVIEW_MS &&
            (await closeSingleSend(saved, 'aged')))
        ) {
          closed = true;
          return true;
        }
        if (!saved.failures.every(({ userId }) => receipts.has(userId) || refused.has(userId)))
          return false;
        if (refused.size) refusedCount += refused.size;
        else confirmed.add(saved.submissionId);
        return true;
      } catch (error) {
        if (current()) reportError(error, 'CashierTradePage.Recovery_receipts');
        throw error;
      }
    })
      .then((rows) => {
        if (!current()) return;
        setPendingRecovery(rows[0] ?? null);
        if (closed) notify?.info?.('A Previous Send Was Closed Without Sending Chips');
        if (refusedCount)
          notify?.info?.(
            `Previous Transfers Refused: ${refusedCount}. No Chips Were Sent For Those Requests`
          );
        if (confirmed.size) {
          if (rows.some((row) => confirmed.has(row.submissionId)))
            notify?.warning?.('Original Receipts Confirmed. Could Not Close Review. Do Not Resend');
          else notify?.success?.('Original Receipts Confirmed. No New Transfer Was Submitted');
        }
      })
      .catch((error) => {
        reportError(error, 'CashierTradePage.Recovery_read');
      });
    openingRecovery.current = opening;
    return () => {
      live = false;
      openingRecovery.current = null;
    };
  }, [user?.id, clubUuid]);

  /** Chips the selected players are holding right now. */
  const pickedHeld = useMemo(
    () => sumChips(selectedRows.map((row) => row.chipBalance)),
    [selectedRows]
  );
  /** The tournament a Send Ticket is bound to; its price is every ticket's value. */
  /* A retained ticket batch names its tournament even after that tournament
     stops taking entries. The retry must go to the SAME tournament with the
     same keys, so the server can replay what committed (or refuse it plainly);
     it is offered as its own locked choice rather than silently dropped. */
  const retainedTicketTournament = useMemo<TicketableTournament | null>(() => {
    const saved = transferRecovery;
    if (!saved || saved.kind !== 'ticket' || !saved.tournamentId) return null;
    return {
      tournamentId: saved.tournamentId,
      name: 'Original Tournament (Retry Only)',
      startTime: null,
      status: 'RETAINED',
      lateRegistration: false,
      price: Number(saved.amount),
      entryPrize: 0,
      entryBounty: 0,
      entryFee: 0,
      isUnionEvent: false,
      currentPlayers: null,
      maxPlayers: null,
    } as TicketableTournament;
  }, [transferRecovery]);
  const ticketTournament =
    retainedTicketTournament?.tournamentId === ticketTournamentId ? retainedTicketTournament : null;
  const ticketValue = ticketValues.includes(Number(amount)) ? Number(amount) : null;
  const batchPlan = useMemo(() => {
    if (amountModal === 'ticket') {
      // Every recipient receives the selected entry value. Previously submitted
      // event-bound tickets retain their original price for exact retry.
      if (!ticketTournament && !ticketValue) {
        return {
          ok: false as const,
          userId: picked[0]?.userId ?? '',
          error: 'Choose A Ticket Value',
        };
      }
      const amounts = Object.fromEntries(
        picked.map((row) => [row.userId, ticketTournament?.price ?? ticketValue!])
      ) as Record<string, number>;
      return {
        ok: true as const,
        amounts,
        total: sumChips(Object.values(amounts)),
      };
    }
    return cashierBatchAmounts(
      picked.map((row) => row.userId),
      amount,
      recipientAmounts
    );
  }, [picked, amount, recipientAmounts, amountModal, ticketTournament, ticketValue]);
  const previewTotal = batchPlan.ok ? batchPlan.total : 0;
  const uniformAmountValue =
    picked.length === 1 ? (recipientAmounts[picked[0].userId] ?? amount) : amount;
  const uniformAmountInvalid =
    uniformAmountValue.trim() !== '' &&
    !batchPlan.ok &&
    (picked.length === 1 || recipientAmounts[batchPlan.userId] === undefined);

  useEffect(() => {
    if (amountModal === null) {
      // Closing a recovery is not an acknowledgement. Leave it available for
      // Review And Retry, but never prefill the next send with its amounts.
      if (transferRecovery) {
        setTransferRecovery(null);
        setAmount('');
        setRecipientAmounts({});
        setTicketTournamentId('');
        restoringTransferRecoveryRef.current = null;
        submissionIdRef.current = null;
        opIdsRef.current = new Map();
        transferRecoveryScopeRef.current = null;
      }
      sendOpening.current += 1;
      setSendSource('agent_wallet');
      setTicketSource('player_wallet');
      setRecipientWallets({});
    }
  }, [amountModal, transferRecovery]);

  const pickedWalletKey = JSON.stringify(picked.map((row) => row.userId).sort());
  useEffect(() => {
    if (amountModal !== 'send' || !clubUuid || !user?.id) return;
    let live = true;
    setTargetBalances({});
    setWalletBalancesError(null);
    const ids = [...new Set([...(JSON.parse(pickedWalletKey) as string[]), user.id])];
    const balanceRead = ++myBalanceReads.current.started;
    void (async () => {
      const result: Record<
        string,
        Partial<Record<SendDestination | 'agent_transferable', number>>
      > = {};
      try {
        const chunks: string[][] = [];
        for (let offset = 0; offset < ids.length; offset += 25) {
          chunks.push(ids.slice(offset, offset + 25));
        }
        const CONCURRENCY = 3;
        for (let start = 0; start < chunks.length; start += CONCURRENCY) {
          const responses = await Promise.all(
            chunks.slice(start, start + CONCURRENCY).map((chunk) =>
              supabase.rpc('fn_cashier_recipient_wallet_balances', {
                p_club_id: clubUuid,
                p_user_ids: chunk,
              })
            )
          );
          if (!live) return;
          for (const { data, error } of responses) {
            if (error) throw error;
            if (!Array.isArray(data)) throw new Error('Recipient Balance Response Missing');
            for (const row of data) {
              result[row.user_id] = {};
              for (const wallet of [
                'player_wallet',
                'agent_wallet',
                'promo_wallet',
                'agent_transferable',
              ] as const) {
                if (
                  row[wallet] !== null &&
                  row[wallet] !== undefined &&
                  Number.isFinite(Number(row[wallet]))
                )
                  result[row.user_id][wallet] = Number(row[wallet]);
              }
            }
          }
        }
        if (live) {
          setTargetBalances(result);
          if (
            result[user.id]?.player_wallet !== undefined &&
            isNewestRead(myBalanceReads.current, balanceRead)
          )
            setMyBalance(result[user.id].player_wallet!);
        }
      } catch (error) {
        reportError(error, 'CashierTradePage.recipientWalletBalances');
        if (live) setWalletBalancesError('Recipient Balances Could Not Be Verified');
      }
    })();
    return () => {
      live = false;
    };
  }, [amountModal, clubUuid, user?.id, pickedWalletKey]);

  const promoSourceSelected =
    (amountModal === 'ticket' && ticketSource === 'promo_wallet') ||
    (amountModal === 'send' && sendSource === 'promo_wallet');
  const promoTargetIds =
    amountModal === 'send'
      ? picked
          .filter((target) => {
            if (target.userId === user?.id) return false;
            const recovered =
              transferRecovery?.submissionId === submissionIdRef.current
                ? transferRecovery.destinations?.[target.userId]
                : undefined;
            return (recovered ?? recipientWallets[target.userId]) === 'promo_wallet';
          })
          .map((target) => target.userId)
      : [];
  const promoDestinationSelected = promoTargetIds.length > 0;
  const promoAnyDestinationSelected =
    amountModal === 'send' &&
    picked.some((target) => {
      const recovered =
        transferRecovery?.submissionId === submissionIdRef.current
          ? transferRecovery.destinations?.[target.userId]
          : undefined;
      return (recovered ?? recipientWallets[target.userId]) === 'promo_wallet';
    });
  const promoCappedSelected = promoSourceSelected || promoDestinationSelected;
  const promoTargetKey = JSON.stringify(promoTargetIds);
  useEffect(() => {
    setPromoAllowance(null);
    setPromoAllowanceUnread(false);
    if (!promoCappedSelected || !clubUuid || !user?.id || !isAgentRole(myRole)) return;
    const ids = promoSourceSelected
      ? (JSON.parse(pickedWalletKey) as string[]).filter((id) => id !== user.id)
      : (JSON.parse(promoTargetKey) as string[]);
    if (ids.length === 0) return;
    let live = true;
    void (async () => {
      try {
        const remaining: Record<string, number> = {};
        const chunks: string[][] = [];
        for (let offset = 0; offset < ids.length; offset += 100) {
          chunks.push(ids.slice(offset, offset + 100));
        }
        const CONCURRENCY = 3;
        for (let start = 0; start < chunks.length; start += CONCURRENCY) {
          const responses = await Promise.all(
            chunks.slice(start, start + CONCURRENCY).map((chunk) =>
              supabase.rpc('fn_cashier_promo_allowance', {
                p_club_id: clubUuid,
                p_user_ids: chunk,
              })
            )
          );
          if (!live) return;
          for (const { data, error } of responses) {
            if (error) throw error;
            const res = data as {
              success?: boolean;
              capped?: boolean;
              allowances?: Array<{ user_id?: string; remaining_chips?: number | string }>;
            } | null;
            if (!res || res.success !== true || !Array.isArray(res.allowances))
              throw new Error('Promo Allowance Response Missing');
            if (res.capped !== true) return;
            for (const row of res.allowances) {
              const left = Number(row.remaining_chips);
              if (typeof row.user_id === 'string' && Number.isFinite(left))
                remaining[row.user_id] = left;
            }
          }
        }
        if (live) setPromoAllowance(remaining);
      } catch (error) {
        // The server still enforces the limit; only the preview is missing.
        reportError(error, 'CashierTradePage.promoAllowance');
        if (live) setPromoAllowanceUnread(true);
      }
    })();
    return () => {
      live = false;
    };
  }, [
    promoCappedSelected,
    promoSourceSelected,
    clubUuid,
    user?.id,
    pickedWalletKey,
    promoTargetKey,
    myRole,
    promoAllowanceEpoch,
  ]);
  /** The smallest remaining allowance among the selected downlines, if read. */
  const promoAllowanceFloor = (() => {
    if (!promoAllowance) return null;
    const known = picked
      .filter((target) => promoSourceSelected || promoTargetIds.includes(target.userId))
      .map((target) => promoAllowance[target.userId])
      .filter((left): left is number => typeof left === 'number');
    return known.length > 0 ? Math.min(...known) : null;
  })();
  /* Which selected players the allowance holds back, by name. Send Out
     compares each player's own amount. Send Ticket compares the chosen value,
     or, because a value above the lowest allowance cannot stay chosen, the
     smallest ticket value that allowance refuses. */
  const promoShortfallValue =
    amountModal !== 'ticket'
      ? null
      : (ticketTournament?.price ??
        ticketValue ??
        (promoAllowanceFloor === null
          ? null
          : (ticketValues.find((value) => value > promoAllowanceFloor) ?? null)));
  const promoShortfalls =
    (promoSourceSelected && promoAllowance && picked.length > 1) ||
    (promoDestinationSelected && promoAllowance && picked.length > 1)
      ? picked.flatMap((target) => {
          if (!promoSourceSelected && !promoTargetIds.includes(target.userId)) return [];
          const left = promoAllowance[target.userId];
          const wanted =
            amountModal === 'ticket'
              ? promoShortfallValue
              : batchPlan.ok
                ? batchPlan.amounts[target.userId]
                : null;
          return typeof left === 'number' && typeof wanted === 'number' && left < wanted
            ? [{ userId: target.userId, name: target.name, left }]
            : [];
        })
      : [];

  const selfSelected = picked.some((target) => target.userId === user?.id);
  // A promo wallet never funds its own holder, only authorized roles may send
  // promo tickets, and a value above the read allowance is not left selected
  // behind a disabled option.
  useEffect(() => {
    if (
      (selfSelected || !canSendPromoTicket(myRole) || Boolean(ticketTournament)) &&
      ticketSource === 'promo_wallet' &&
      !transferRecovery
    )
      setTicketSource('player_wallet');
  }, [selfSelected, myRole, ticketTournament, ticketSource, transferRecovery]);
  useEffect(() => {
    if (
      amountModal === 'ticket' &&
      ticketSource === 'promo_wallet' &&
      !transferRecovery &&
      promoAllowanceFloor !== null &&
      amount.trim() !== '' &&
      Number(amount) > promoAllowanceFloor
    )
      setAmount('');
  }, [amountModal, ticketSource, transferRecovery, promoAllowanceFloor, amount]);
  const availableSendSources: SendSource[] = [
    ...(canSeeClubBank(myRole)
      ? (['agent_wallet', 'club_bank', 'promo_wallet', 'club_promo_wallet'] as const)
      : (['agent_wallet', 'promo_wallet'] as const)),
    ...(holdsPlayerWallet(myRole) ? (['player_wallet'] as const) : []),
  ].filter((source) => !selfSelected || source !== 'promo_wallet');
  const sourceBalanceFor = (source: SendSource): number | null =>
    source === 'player_wallet'
      ? myBalance
      : source === 'agent_wallet'
        ? agentWallet
        : source === 'club_bank'
          ? bankBalance
          : source === 'promo_wallet'
            ? promoBalances.own
            : promoBalances.club;
  /* SEND FROM FOLLOWS THE CHIPS (CLAUDE.md 10.91). The form used to open on
     the Agent Wallet whatever it held, so a viewer with an empty Agent Wallet
     and a funded Main Bank was refused and had to switch wallets first. Once
     the viewer's own balances are read, each opening settles its wallet once:
     the default stays when it holds chips, otherwise the allowed chip wallet
     holding the most. Never a promo wallet, never a restored transfer, and a
     wallet the viewer picks is never moved. */
  const sendSettleAllowed = useRef(availableSendSources);
  sendSettleAllowed.current = availableSendSources;
  useEffect(() => {
    if (amountModal !== 'send' || transferRecovery) return;
    if (sendSourceSettledFor.current === sendOpening.current) return;
    const balances = {
      player_wallet: myBalance,
      agent_wallet: agentWallet,
      club_bank: bankBalance,
    };
    const allowed = sendSettleAllowed.current;
    if (!sendSourceBalancesRead(balances, sendSource, allowed)) return;
    sendSourceSettledFor.current = sendOpening.current;
    const next = preferredSendSource(balances, sendSource, allowed);
    if (next !== sendSource) setSendSource(next);
  }, [amountModal, transferRecovery, sendSource, myBalance, agentWallet, bankBalance]);
  /* A ticket is paid from the Player Wallet or the Agent Wallet, and its form
     opened on the Player Wallet whatever it held: the same defect, the same
     rule. The Promo Wallet is only ever the viewer's own choice. */
  useEffect(() => {
    if (amountModal !== 'ticket' || transferRecovery) return;
    if (ticketSourceSettledFor.current === sendOpening.current) return;
    if (ticketSource === 'promo_wallet') return;
    const balances = { player_wallet: myBalance, agent_wallet: agentWallet };
    if (!sendSourceBalancesRead(balances, ticketSource, TICKET_CHIP_SOURCES)) return;
    ticketSourceSettledFor.current = sendOpening.current;
    const next = preferredSendSource(balances, ticketSource, TICKET_CHIP_SOURCES);
    if (next !== ticketSource) setTicketSource(next);
  }, [amountModal, transferRecovery, ticketSource, myBalance, agentWallet]);
  // Keep the user's choice even if a refresh removes its authority or balance.
  // A different wallet must never be substituted for a blocked send.
  const sourceAllowed = availableSendSources.includes(sendSource);
  const selectedSourceBalance = sourceAllowed ? sourceBalanceFor(sendSource) : null;
  const recipientWalletControl = (target: DownlineRow) => (
    <select
      className={styles.walletSelect}
      aria-label={`Recipient Wallet For ${target.name}`}
      value={transferDestination(target)}
      disabled={busy || Boolean(transferRecovery)}
      onChange={(event) => {
        setRecipientWallets((previous) => ({
          ...previous,
          [target.userId]: event.target.value as SendDestination,
        }));
        setTransferFailures([]);
      }}
    >
      {recipientSendWallets(target.role)
        .filter((wallet) => target.userId !== user?.id || wallet !== sendSource)
        .map((wallet) => (
          <option key={wallet} value={wallet}>
            {SEND_DESTINATION_LABELS[wallet]}:{' '}
            {targetBalances[target.userId]?.[wallet] === undefined
              ? 'Unavailable'
              : formatWalletChips(targetBalances[target.userId][wallet]!)}
          </option>
        ))}
    </select>
  );

  const transferDestination = (target: DownlineRow): SendDestination => {
    const recovered =
      transferRecovery?.submissionId === submissionIdRef.current
        ? transferRecovery?.destinations?.[target.userId]
        : undefined;
    if (recovered) return recovered;
    const validWallets = recipientSendWallets(target.role).filter(
      (wallet) => target.userId !== user?.id || wallet !== sendSource
    );
    const chosen = recipientWallets[target.userId];
    if (chosen && validWallets.includes(chosen)) return chosen;
    if (
      target.userId === user?.id &&
      sendSource === 'agent_wallet' &&
      validWallets.includes('player_wallet')
    ) {
      return 'player_wallet';
    }
    if (validWallets.length > 0) return validWallets[0];
    return canHoldAgentWallet(target.role) ? 'agent_wallet' : 'player_wallet';
  };

  const selfRow = picked.find((row) => row.userId === user?.id);
  const selfBalances = selfRow && targetBalances[selfRow.userId];
  const sendLimit =
    amountModal === 'send' &&
    sendSource === 'player_wallet' &&
    selfRow &&
    ['agent_wallet', 'promo_wallet'].includes(transferDestination(selfRow)) &&
    !transferRecovery
      ? agentTransferLimit(
          selfBalances?.player_wallet ?? null,
          selfBalances?.agent_transferable,
          batchPlan.ok ? batchPlan.amounts[selfRow.userId] : 0
        )
      : null;

  const sendKindNote = (target: DownlineRow) => {
    const line = sendKindLine({
      source: sendSource,
      destination: transferDestination(target),
      toSelf: target.userId === user?.id,
    });
    return line ? (
      <p className={styles.modalHint} data-testid="send-kind">
        {line}
      </p>
    ) : null;
  };

  // ── Money actions ──────────────────────────────────────────────────────────
  // A confirmed transaction is finished. Leave history in the ledger and
  // return the working cashier to its unselected starting state. Uncertain
  // outcomes never call this: their original inputs and retry keys survive.
  const resetCompletedTransfer = () => {
    setAmountModal(null);
    setAmount('');
    setSelected(new Set());
    setSearch('');
    setRecipientAmounts({});
    setRecipientWallets({});
    sendOpening.current += 1;
    setSendSource('agent_wallet');
    setTicketSource('player_wallet');
    setTicketTournamentId('');
    setTransferFailures([]);
    submissionIdRef.current = null;
    opIdsRef.current = new Map();
    transferRecoveryScopeRef.current = null;
    restoringTransferRecoveryRef.current = null;
  };

  const resetCompletedClaim = () => {
    setClaimOpen(false);
    setClaimRecipient(null);
    setMemberClaimSearch('');
    setSelected(new Set());
    setSearch('');
  };

  const batchNeedsReview = (kind: 'send' | 'ticket' | 'diamonds') =>
    batchReceipt?.kind === kind &&
    batchReceipt.batchId === submissionIdRef.current &&
    (!batchReceipt.intentSignature || batchReceipt.intentSignature === transferIntentSignature) &&
    restoringTransferRecoveryRef.current !== transferIntentSignature;

  // Approval belongs only to these exact recipients, value, wallet and ticket IDs.
  useEffect(() => setRepeatTicket(null), [transferIntentSignature, amountModal]);
  const repeatReview =
    amountModal === 'ticket' && repeatTicket?.signature === transferIntentSignature
      ? repeatTicket
      : null;

  useEffect(() => {
    if (repeatReview && !repeatReview.approved)
      repeatNotice.current?.scrollIntoView?.({ block: 'nearest' });
  }, [repeatReview]);

  const runTransfers = async (kind: 'send' | 'ticket') => {
    if (!user?.id || !clubUuid) return;
    if (!requireOnline()) return;
    if (loading || !roleResolved || loadError) {
      recordCashierBlockedSubmit({
        userId: user.id,
        clubId: clubUuid,
        operation: kind,
        itemCount: picked.length || 1,
        reason: 'not_synchronized',
      });
      toast?.error?.('Cashier Is Still Synchronizing. Try Again In A Moment');
      return;
    }
    if (hiddenSelectionIds.length > 0) {
      recordCashierBlockedSubmit({
        userId: user.id,
        clubId: clubUuid,
        operation: kind,
        itemCount: hiddenSelectionIds.length,
        reason: 'hidden_selection',
      });
      toast?.error?.('Review The Selection And Remove Or Reveal Hidden Players');
      return;
    }
    if (picked.length === 0) {
      recordCashierBlockedSubmit({
        userId: user.id,
        clubId: clubUuid,
        operation: kind,
        itemCount: 1,
        reason: 'empty_selection',
      });
      toast?.error?.('Selection Changed. Pick The Players Again');
      setAmountModal(null);
      return;
    }
    if (batchNeedsReview(kind)) {
      recordCashierBlockedSubmit({
        userId: user.id,
        clubId: clubUuid,
        operation: kind,
        itemCount: picked.length,
        reason: 'batch_needs_review',
      });
      toast?.error?.('Review The Batch Receipt Before Continuing');
      return;
    }
    const parsedAmount = batchPlan;
    if (!parsedAmount.ok) {
      toast?.error?.(parsedAmount.error);
      return;
    }
    const raw = parsedAmount.amounts[picked[0]?.userId];
    // QUANTIZE. NaN, negative and zero were covered; 10.005 was not. It passed
    // straight through to club_members.chip_balance while fmt() rendered it as
    // "10.01" in the modal total AND in the receipt, and `value * targets`
    // compounded the drift across a batch. Chips go to two decimals: refuse
    // anything finer rather than silently rounding the user's money.
    const value = Math.round(raw * 100) / 100;
    if (value !== raw) {
      toast?.error?.('Chips Go To Two Decimal Places');
      return;
    }
    if (value > 1e9) {
      toast?.error?.('That Amount Is Too Large');
      return;
    }
    // Only recipients visible under the current filters are valid write targets.
    let targets = picked;
    if (targets.length === 0) {
      // loadClub() clears `selected` unconditionally and six bus events fire
      // it, so a balance event landing while this modal was open emptied the
      // selection without closing it. Confirm then did NOTHING - no toast, no
      // close, no error - on a modal still titled "Send Out".
      toast?.error?.('Selection Changed. Pick The Players Again');
      setAmountModal(null);
      return;
    }
    /**
     * GUARD AGAINST THE POT EACH ACTION ACTUALLY SPENDS. These are two
     * different accounts and quoting the wrong one is how a user is told they
     * have money this action cannot reach:
     *
     *   Send Out    → agents.agent_wallet_balance  (fn_agent_wallet_send)
     *   Send Ticket → the selected player, agent or promo wallet
     *
     * `availableChips` is the CLUB BANK for staff and is deliberately not used
     * here: an owner with a large treasury and an unfunded agent wallet sailed
     * past the old check and collected N server refusals instead.
     */
    const selfTargeted = targets.some((target) => target.isSelf || target.userId === user.id);
    if (
      selfTargeted &&
      (kind !== 'send' ||
        !['club_promo_wallet', 'player_wallet', 'agent_wallet'].includes(sendSource))
    ) {
      /* SENDING TO YOURSELF (Dan 2026-10-15: "INCLUDING OWNERS, I CURRENTLY
         CAN'T SEND CHIPS TO MYSELF"). An agent wallet now funds its holder's player
         wallet directly. When the chosen source is Club Bank, the owner's
         own player wallet is funded from the Club Bank, the account that
         already pays them through Fund Me. On its own, so a batch never
         mixes two funding accounts. */
      if (
        kind === 'send' &&
        targets.length === 1 &&
        selfCanFundPlayerWallet &&
        sendSource === 'club_bank'
      ) {
        await sendToSelf();
        return;
      }
      toast?.error?.(
        kind === 'send' && selfCanFundPlayerWallet
          ? 'Send To Yourself On Its Own, Then Send To The Others'
          : 'Choose Another Active Member'
      );
      return;
    }
    if (kind === 'ticket' && !ticketTournament && !ticketValue) {
      toast?.error?.('Choose A Ticket Value');
      return;
    }
    if (!canHoldAgentWallet(myRole)) {
      toast?.error?.('Your Cashier Authority Is No Longer Active');
      return;
    }
    if (kind === 'send' && !availableSendSources.includes(sendSource)) {
      toast?.error?.('Your Cashier Authority Is No Longer Active');
      return;
    }
    if (kind === 'send' && selectedSourceBalance === null) {
      toast?.error?.('Selected Wallet Could Not Be Verified');
      return;
    }
    if (kind === 'send' && sendLimit?.over) {
      toast?.error?.(sendLimit.message);
      return;
    }
    const total = parsedAmount.total;
    if (kind === 'send' && selectedSourceBalance !== null && total > selectedSourceBalance) {
      toast?.error?.(
        `Insufficient Chips: Sending ${exactChipFigure(total)} Needs More Than ${SEND_SOURCE_LABELS[sendSource]} Holds, ${exactChipFigure(selectedSourceBalance)}`
      );
      return;
    }
    if (kind === 'ticket' && ticketSource === 'promo_wallet') {
      if (ticketTournament || transferRecovery?.tournamentId) {
        toast?.error?.('Verify The Original Ticket Receipt Before Sending Again');
        return;
      }
      if (!canSendPromoTicket(myRole)) {
        toast?.error?.('Only Owners, Co-Owners, And Agents May Send Promo Tickets');
        return;
      }
      const overLimit = promoAllowance
        ? targets.find(
            (target) =>
              typeof promoAllowance[target.userId] === 'number' &&
              parsedAmount.amounts[target.userId] > promoAllowance[target.userId]
          )
        : undefined;
      if (overLimit) {
        toast?.error?.(
          `Promo Limit: ${overLimit.name} Can Receive Only ${exactChipFigure(promoAllowance![overLimit.userId])} More Promo Chips In This 7 Day Window`
        );
        return;
      }
      if (promoBalances.own === null) {
        toast?.error?.('Selected Wallet Could Not Be Verified');
        return;
      }
      if (total > promoBalances.own) {
        toast?.error?.(
          `Insufficient Chips: Sending ${exactChipFigure(total)} Needs More Than ${SEND_SOURCE_LABELS.promo_wallet} Holds, ${exactChipFigure(promoBalances.own)}`
        );
        return;
      }
    } else if (kind === 'ticket') {
      const held = ticketSource === 'agent_wallet' ? agentWallet : myBalance;
      if (held === null) {
        toast?.error?.('Selected Wallet Could Not Be Verified');
        return;
      }
      if (total > held) {
        toast?.error?.(
          `Insufficient Chips: Sending ${exactChipFigure(total)} Needs More Than ${exactChipFigure(held)}`
        );
        return;
      }
    }
    if (busyRef.current) return; // a fast double-tap must not send twice
    // A different wallet, ordering or subset can otherwise mint fresh keys for
    // an unresolved payment. Only the explicit recovery form owns those keys.
    const overlaps = (row: CashierTransferRecovery) => {
      if (
        row.kind !== kind ||
        (kind === 'ticket' && row.tournamentId !== ticketTournament?.tournamentId)
      )
        return false;
      const outstanding = new Set(row.failures.map((failure) => failure.userId));
      const matches = (target: DownlineRow) =>
        outstanding.has(target.userId) &&
        parsedAmount.amounts[target.userId] === (row.targetAmounts?.[target.userId] ?? row.amount);
      return kind === 'ticket' ? targets.some(matches) : targets.every(matches);
    };
    if (!transferRecovery) {
      const pending = readCashierTransferRecoveries(user.id, clubUuid).find(overlaps);
      if (pending) {
        setPendingRecovery(pending);
        toast?.error?.('Review The Original Receipt Before Sending This Amount Again');
        return;
      }
    }
    let activeTargets = targets;
    if (kind === 'send' && !transferRecovery) {
      const dupView = transferView.current;
      const dupEpoch = transferAuthorityEpoch.current;
      busyRef.current = true;
      setBusy(true);
      let decision: Awaited<ReturnType<typeof confirmDuplicateCashierBatchSend>> = {
        action: 'cancel',
        duplicateIds: new Set(),
        confirmedDuplicate: false,
      };
      let duplicateCheckFailed = false;
      try {
        decision = await confirmDuplicateCashierBatchSend({
          clubId: clubUuid,
          senderId: user.id,
          senderRole: myRole,
          targets: targets.map((target) => ({
            recipientId: target.userId,
            recipientName: target.name,
            amount: parsedAmount.amounts[target.userId],
            targetWallet: transferDestination(target),
            currentBalance: target.chipBalance,
          })),
        });
      } catch (error) {
        duplicateCheckFailed = true;
        reportError(error, 'CashierTradePage.duplicateSendGuard');
      } finally {
        busyRef.current = false;
        if (isMounted.current) setBusy(false);
      }
      if (duplicateCheckFailed) {
        recordCashierBlockedSubmit({
          userId: user.id,
          clubId: clubUuid,
          operation: 'send',
          itemCount: targets.length,
          reason: 'duplicate_guard_error',
        });
        if (isMounted.current && transferView.current === dupView) {
          toast?.error?.('Could Not Verify Recent Transfers. Try Again');
        }
        return;
      }
      if (
        decision.action === 'cancel' ||
        !isMounted.current ||
        transferView.current !== dupView ||
        transferAuthorityEpoch.current !== dupEpoch
      ) {
        return;
      }
      if (decision.action === 'skip_duplicates') {
        activeTargets = targets.filter((target) => !decision.duplicateIds.has(target.userId));
        if (activeTargets.length === 0) return;
      }
    } else if (kind === 'ticket' && !transferRecovery) {
      const dupView = transferView.current;
      const dupEpoch = transferAuthorityEpoch.current;
      busyRef.current = true;
      setBusy(true);
      let allowTickets = true;
      let ticketCheckFailed = false;
      try {
        for (const target of targets) {
          const ok = await confirmDuplicateScopedMovement({
            scopeId: clubUuid,
            senderId: user.id,
            recipientId: target.userId,
            recipientName: target.name,
            amount: parsedAmount.amounts[target.userId],
            direction: 'ticket',
            walletLabel: 'Tournament Ticket',
          });
          if (!ok) {
            allowTickets = false;
            break;
          }
        }
      } catch (error) {
        ticketCheckFailed = true;
        reportError(error, 'CashierTradePage.duplicateTicketGuard');
      } finally {
        busyRef.current = false;
        if (isMounted.current) setBusy(false);
      }
      if (ticketCheckFailed) {
        recordCashierBlockedSubmit({
          userId: user.id,
          clubId: clubUuid,
          operation: 'ticket',
          itemCount: targets.length,
          reason: 'ticket_guard_error',
        });
        if (isMounted.current && transferView.current === dupView) {
          toast?.error?.('Could Not Verify Recent Tickets. Try Again');
        }
        return;
      }
      if (
        !allowTickets ||
        !isMounted.current ||
        transferView.current !== dupView ||
        transferAuthorityEpoch.current !== dupEpoch
      ) {
        return;
      }
    }
    targets = activeTargets;
    // Hold our own reservation while checking the other sessions and the live
    // ticket book. A competing issue is then either still reserved or committed.
    const checkTicketIssue = async (ownId: string) => {
      const current = captureCashierActionView();
      try {
        const journal = await readReservedCashierTransfers(user.id, clubUuid);
        if (!current()) return false;
        const conflict = journal.find((row) => row.submissionId !== ownId && overlaps(row));
        if (conflict && !transferRecovery) {
          setPendingRecovery(conflict);
          toast?.error?.('Review The Original Ticket Receipt Before Sending Again');
          return false;
        }
        const matches: string[] = [];
        const holders = new Set<string>();
        for (let offset = 0; offset < targets.length; offset += 25) {
          const { data, error } = await supabase
            .from('tournament_tickets')
            .select('id, holder_id')
            .eq('club_id', clubUuid)
            .eq('issued_by', user.id)
            .eq('status', 'issued')
            .eq('redemption_mode', 'wallet_chips')
            .eq('value', value)
            .in(
              'holder_id',
              targets.slice(offset, offset + 25).map((target) => target.userId)
            );
          if (!current()) return false;
          if (error || !Array.isArray(data)) throw error || new Error('Ticket History Unavailable');
          for (const row of data) {
            matches.push(row.id);
            holders.add(row.holder_id);
          }
        }
        const tickets = JSON.stringify(matches.sort());
        if (matches.length && (!repeatReview?.approved || repeatReview.tickets !== tickets)) {
          setRepeatTicket({
            signature: transferIntentSignature,
            tickets,
            recipients: targets
              .filter((target) => holders.has(target.userId))
              .map((target) => target.name)
              .join(', '),
            approved: false,
          });
          return false;
        }
        return true;
      } catch (error) {
        reportError(error, 'CashierTradePage.Existing_tickets');
        if (current()) toast?.error?.('Could Not Check Existing Tickets. Nothing Was Sent');
        return false;
      }
    };
    /**
     * IDEMPOTENCY (2026-08-24). busyRef stops a double-TAP, but it cannot stop
     * a double-CHARGE. The dangerous shape is a claim that COMMITTED on the
     * server and then failed on the way back - a dropped connection, a proxy
     * timeout. To this code that is indistinguishable from a claim that never
     * ran: it reports an error, and the natural next step, retrying, takes the
     * chips a second time.
     *
     * So the retry has to be recognisable as the SAME intent. This id is minted
     * once per submission and deliberately SURVIVES a failure - it is cleared
     * when the batch fully succeeds, AND whenever the amount or the selection
     * changes (the effect beside submissionIdRef). Retry the failed batch
     * unchanged and the server matches the key, replays the original outcome
     * and moves nothing; change either input and a fresh id is minted, because
     * that is a genuinely new intent and must be allowed through.
     */
    // A different action is a new intent even when its amount and players
    // match. Retain the unresolved original journal, but never reuse a Send
    // Out submission identity for a ticket (or the reverse).
    const retainedIntent = submissionIdRef.current
      ? readCashierTransferRecoveryBySubmission(user.id, clubUuid, submissionIdRef.current)
      : null;
    if (retainedIntent && retainedIntent.kind !== kind) {
      submissionIdRef.current = null;
      opIdsRef.current = new Map();
      transferRecoveryScopeRef.current = null;
    }
    if (!submissionIdRef.current) {
      submissionIdRef.current = newOpId();
    }
    let submissionId = submissionIdRef.current;
    transferRecoveryScopeRef.current = { userId: user.id, clubId: clubUuid, submissionId };
    /** The op_id for one target, minted once and reused by every retry. */
    const opIdFor = (userId: string) => {
      const held = opIdsRef.current.get(userId);
      if (held) return held;
      const fresh = newOpId();
      opIdsRef.current.set(userId, fresh);
      return fresh;
    };
    // Persist BEFORE the first round trip. A refresh after the server commits
    // but before the response reaches this tab is the exact uncertain outcome
    // idempotency exists to make safe. Mint every send key up front so the
    // reloaded page can replay the identical intent even if this component
    // never reaches its finally block.
    if (kind === 'send') targets.forEach((target) => opIdFor(target.userId));
    const recoveryCreatedAt =
      transferRecovery?.submissionId === submissionId ? transferRecovery.createdAt : Date.now();
    let uncertainRecovery: CashierTransferRecovery = {
      version: 1,
      userId: user.id,
      clubId: clubUuid,
      kind,
      amount: transferRecovery?.submissionId === submissionId ? transferRecovery.amount : value,
      targetAmounts:
        transferRecovery?.submissionId === submissionId
          ? transferRecovery.targetAmounts
          : parsedAmount.amounts,
      targetIds:
        transferRecovery?.submissionId === submissionId
          ? transferRecovery.targetIds
          : targets.map((target) => target.userId),
      failures: targets.map((target) => ({
        userId: target.userId,
        name: target.name,
        message: 'Outcome Not Yet Confirmed',
      })),
      submissionId,
      opIds: Object.fromEntries(opIdsRef.current),
      ticketNote:
        transferRecovery?.submissionId === submissionId
          ? transferRecovery.ticketNote
          : 'Cashier Ticket',
      ...(kind === 'ticket' && ticketTournament
        ? {
            tournamentId:
              transferRecovery?.submissionId === submissionId && transferRecovery.tournamentId
                ? transferRecovery.tournamentId
                : ticketTournament.tournamentId,
          }
        : {}),
      source:
        transferRecovery?.submissionId === submissionId
          ? transferRecovery.source
          : kind === 'ticket'
            ? ticketSource
            : sendSource,
      destinations:
        transferRecovery?.submissionId === submissionId
          ? transferRecovery.destinations
          : Object.fromEntries(
              targets.map((target) => [target.userId, transferDestination(target)])
            ),
      createdAt: recoveryCreatedAt,
    };
    // Own the click before the durable reservation awaits. Another tab receives
    // the original envelope; it never allocates a second set of money keys.
    busyRef.current = true;
    setBusy(true);
    const reservationView = transferView.current;
    const reservationEpoch = transferAuthorityEpoch.current;
    try {
      uncertainRecovery = await reserveDurableCashierTransfer(uncertainRecovery);
      if (
        !isMounted.current ||
        transferView.current !== reservationView ||
        transferAuthorityEpoch.current !== reservationEpoch
      ) {
        busyRef.current = false;
        if (isMounted.current) setBusy(false);
        return;
      }
      if (submissionId !== uncertainRecovery.submissionId) {
        // Another tab has reserved this intent. Do not silently substitute
        // its payment keys or turn a retry into a new issue.
        setPendingRecovery(uncertainRecovery);
        busyRef.current = false;
        setBusy(false);
        toast?.error?.('Review The Original Receipt Before Sending Again');
        return;
      }
      if (
        kind === 'ticket' &&
        !ticketTournament &&
        (!(await checkTicketIssue(submissionId)) ||
          !isMounted.current ||
          transferView.current !== reservationView ||
          transferAuthorityEpoch.current !== reservationEpoch ||
          submissionIdRef.current !== submissionId)
      ) {
        // Only this fresh, never-submitted reservation can be released here.
        if (!transferRecovery) await clearDurableCashierTransfer(uncertainRecovery);
        busyRef.current = false;
        if (isMounted.current) setBusy(false);
        if (
          !transferRecovery &&
          transferView.current === reservationView &&
          submissionIdRef.current === submissionId
        ) {
          submissionIdRef.current = null;
          transferRecoveryScopeRef.current = null;
        }
        return;
      }
      submissionId = uncertainRecovery.submissionId;
      submissionIdRef.current = submissionId;
      opIdsRef.current = new Map(Object.entries(uncertainRecovery.opIds));
      transferRecoveryScopeRef.current = { userId: user.id, clubId: clubUuid, submissionId };
    } catch (error) {
      busyRef.current = false;
      if (isMounted.current) setBusy(false);
      reportError(error, 'CashierTradePage.Transfer_recovery_reserve_failed');
      if (isMounted.current && transferView.current === reservationView)
        toast?.error?.('Cashier Recovery Is Unavailable. Try Again');
      return;
    }
    setBatchProgress({ processed: 0, total: targets.length });
    let ok = 0;
    const receiptRows: CashierBatchReceiptRow[] = targets.map((target) => ({
      userId: target.userId,
      name: target.name,
      amount: parsedAmount.amounts[target.userId],
      destination:
        kind === 'ticket'
          ? uncertainRecovery.source === 'promo_wallet'
            ? 'Tournament Ticket · Promo Chip Play'
            : 'Tournament Ticket'
          : SEND_DESTINATION_LABELS[
              uncertainRecovery.destinations?.[target.userId] ?? 'player_wallet'
            ],
      outcome: 'Not Submitted',
      reference:
        kind === 'send' ? opIdFor(target.userId) : savedTicketKey(uncertainRecovery, target.userId),
      ...(kind === 'send'
        ? { destinationWallet: uncertainRecovery.destinations?.[target.userId] }
        : { ticketKey: savedTicketKey(uncertainRecovery, target.userId) }),
    }));
    const boundTournamentId = uncertainRecovery.tournamentId ?? null;
    const receiptById = new Map(receiptRows.map((row) => [row.userId, row]));
    const failed: Array<{ userId: string; name: string; message: string }> = [];
    const uncertain: Array<{ userId: string; name: string; message: string }> = [];
    const owningView = transferView.current;
    const owningAuthorityEpoch = transferAuthorityEpoch.current;
    const batchStartedAt = Date.now();
    let batchFailureReason: string | undefined;
    try {
      // The server processes one bounded chunk in one round trip. Every item
      // still owns a retry key, and the response names every recipient, so a
      // partial refusal remains retryable and auditable without six browser
      // lanes fighting for the same club wallet lock.
      const batchSize = 25;
      for (let offset = 0; offset < targets.length; offset += batchSize) {
        const chunk = targets.slice(offset, offset + batchSize);
        if (
          !isMounted.current ||
          transferView.current !== owningView ||
          transferAuthorityEpoch.current !== owningAuthorityEpoch
        ) {
          failed.push(
            ...targets.slice(offset).map((target) => ({
              userId: target.userId,
              name: target.name,
              message: 'Not Submitted After Cashier Access Or View Changed',
            }))
          );
          break;
        }
        try {
          for (const target of chunk)
            receiptById.get(target.userId)!.outcome = 'Outcome Needs Verification';
          const items = chunk.map((target) =>
            kind === 'ticket' && boundTournamentId
              ? // The tournament item carries its own user_id and amount (the
                // price the cashier saw); spreading it under them would name
                // both twice.
                buildTournamentTicketItem({
                  clubId: clubUuid,
                  submissionId,
                  userId: target.userId,
                  tournament: {
                    tournamentId: boundTournamentId,
                    price: parsedAmount.amounts[target.userId],
                  },
                  note: uncertainRecovery.ticketNote,
                })
              : {
                  user_id: target.userId,
                  amount: parsedAmount.amounts[target.userId],
                  ...(kind === 'send'
                    ? {
                        source: uncertainRecovery.source ?? 'agent_wallet',
                        destination:
                          uncertainRecovery.destinations?.[target.userId] ||
                          (canHoldAgentWallet(target.role) ? 'agent_wallet' : 'player_wallet'),
                        // The server's replay fingerprint includes the reason, so it
                        // cannot change between an uncertain send and its retry -
                        // never a display name (S-06). A constant is stable; op_id
                        // is the identity (regression review G-07).
                        reason: CASHIER_SEND_OUT_REASON,
                        op_id: opIdFor(target.userId),
                      }
                    : {
                        source:
                          uncertainRecovery.source === 'agent_wallet'
                            ? 'agent_wallet'
                            : 'player_wallet',
                        note: uncertainRecovery.ticketNote || `Cashier ticket for ${target.name}`,
                        idempotency_key: `ticket:${clubUuid}:${submissionId}:${target.userId}:${parsedAmount.amounts[target.userId]}`,
                      }),
                }
          );
          /* Promo-funded cashier tickets enter through fn_cashier_promo_ticket_batch
             (owner, co_owner, super_agent, agent, sub_agent). Exact receipt replay
             is preserved on retries, and redemption attaches Promo Play Through. */
          const promoTicket =
            kind === 'ticket' && !boundTournamentId && uncertainRecovery.source === 'promo_wallet';
          let data: unknown;
          if (promoTicket) {
            const { data: promoBatch, error: promoError } = await supabase.rpc(
              'fn_cashier_promo_ticket_batch',
              {
                p_club_id: clubUuid,
                p_items: chunk.map((target) => ({
                  user_id: target.userId,
                  amount: parsedAmount.amounts[target.userId],
                  idempotency_key: `ticket:${clubUuid}:${submissionId}:${target.userId}:${parsedAmount.amounts[target.userId]}`,
                })),
                p_batch_id: submissionId,
              }
            );
            // An unanswered call is an unknown outcome: retry replays by key.
            if (promoError) throw promoError;
            data = promoBatch;
          } else if (kind === 'ticket' && uncertainRecovery.source === 'agent_wallet') {
            // A distinct RPC refuses safely on an older server; its legacy
            // ticket batch would otherwise ignore source and debit player chips.
            const { data: agentBatch, error: agentError } = await supabase.rpc(
              'fn_cashier_agent_ticket_batch',
              { p_club_id: clubUuid, p_kind: kind, p_items: items, p_batch_id: submissionId }
            );
            if (agentError) throw agentError;
            data = agentBatch;
          } else {
            const { data: batch, error } = await supabase.rpc('fn_cashier_batch_transfer', {
              p_club_id: clubUuid,
              p_kind: kind,
              p_items: items,
              p_batch_id: submissionId,
            });
            if (error) throw error;
            data = batch;
          }
          const envelope = data as {
            success?: boolean;
            batch_id?: string;
            error?: string;
            results?: Array<{ user_id?: string; success?: boolean; error?: string }>;
          } | null;
          if (
            envelope?.success !== true ||
            !Array.isArray(envelope.results) ||
            (envelope.batch_id !== undefined && envelope.batch_id !== submissionId)
          ) {
            throw new Error(envelope?.error || 'Batch Was Refused');
          }

          for (const target of chunk) {
            const result = cashierBatchAcknowledgement(
              envelope.results,
              target.userId,
              promoTicket
            );
            if (result.outcome === 'Refused' && result.message === 'Transfer Failed') {
              // The batch rolled this item back. The photographed refusal was
              // inside the recorded maintenance freeze; name that authoritative
              // state instead of treating a definite refusal as a lost outcome.
              const { data: frozen, error: freezeError } = await supabase.rpc('fn_platform_frozen');
              if (freezeError) reportError(freezeError, 'CashierTradePage.refusalMaintenanceState');
              else if (frozen === true)
                result.message =
                  'Paused For Maintenance. No Chips Were Moved. Try Again When Play Resumes';
            }
            const receiptRow = receiptById.get(target.userId)!;
            receiptRow.outcome = result.outcome;
            if (result.reference) receiptRow.reference = result.reference;
            if (result.transactionId) receiptRow.transactionId = result.transactionId;
            if (result.outcome === 'Confirmed') {
              ok++;
              if (kind === 'send') {
                recordRecentCashierSend({
                  clubId: clubUuid,
                  senderId: user.id,
                  recipientId: target.userId,
                  amount: parsedAmount.amounts[target.userId],
                  destination:
                    uncertainRecovery.destinations?.[target.userId] ||
                    (canHoldAgentWallet(target.role) ? 'agent_wallet' : 'player_wallet'),
                  direction: 'send',
                });
              } else if (kind === 'ticket') {
                recordRecentCashierSend({
                  clubId: clubUuid,
                  senderId: user.id,
                  recipientId: target.userId,
                  amount: parsedAmount.amounts[target.userId],
                  destination: 'tournament_ticket',
                  direction: 'ticket',
                });
              }
            } else {
              const failure = {
                userId: target.userId,
                name: target.name,
                message: result.message || 'Outcome Needs Verification',
              };
              failed.push(failure);
              // A refusal is definitive: the item rolled back and moved nothing,
              // so only an unknown outcome is kept for verification.
              if (result.outcome !== 'Refused') uncertain.push(failure);
            }
          }
        } catch (e) {
          batchFailureReason ||= cashierReasonCode(e);
          if (
            !isPlatformFrozenError(e) &&
            (await closeSingleSend(uncertainRecovery, (e as { code?: unknown } | null)?.code))
          ) {
            const target = chunk[0];
            receiptById.get(target.userId)!.outcome = 'Refused';
            failed.push({
              userId: target.userId,
              name: target.name,
              message: 'Send Closed. No Chips Were Sent',
            });
            if (transferView.current === owningView) {
              submissionIdRef.current = null;
              opIdsRef.current = new Map();
            }
            continue;
          }
          if (isPlatformFrozenError(e)) {
            /* The maintenance break, not a lost connection (2026-10-16). The
               retry keys are kept all the same: a repeat after the break can
               only replay or run fresh. */
            for (const target of chunk) {
              const failure = {
                userId: target.userId,
                name: target.name,
                message: PLATFORM_FROZEN_MESSAGE,
              };
              failed.push(failure);
              uncertain.push(failure);
            }
            continue;
          }
          for (const target of chunk) {
            const failure = {
              userId: target.userId,
              name: target.name,
              // A raw transport message ("Failed to fetch", "JWT expired") is
              // not shown: the request may have committed, so say exactly that.
              message: 'Connection Lost. Outcome Needs Verification',
            };
            failed.push(failure);
            uncertain.push(failure);
          }
        }
        if (isMounted.current && transferView.current === owningView) {
          setBatchProgress({
            processed: Math.min(offset + chunk.length, targets.length),
            total: targets.length,
          });
        }
      }
      if (failed.length > 0) {
        batchFailureReason ||= 'item_refused';
        // Diagnostics receive counts and a bounded reason code only. Player
        // UUIDs, names and raw database messages remain in the operator UI and
        // must not be copied into console/error reporting payloads.
        reportError(
          new Error(
            `${kind} batch: ${failed.length}/${targets.length} failed; reason=${batchFailureReason}`
          ),
          `CashierTradePage.${kind}Batch`
        );
      }
    } finally {
      recordCashierOperation({
        userId: user?.id,
        clubId: clubUuid,
        event: failed.length === 0 ? 'batch_succeeded' : ok > 0 ? 'batch_partial' : 'batch_failed',
        operation: kind,
        durationMs: Date.now() - batchStartedAt,
        itemCount: targets.length,
        successCount: ok,
        failureCount: failed.length,
        reasonCode: batchFailureReason,
      });
      // A throw between here and the end used to leave `busy` true forever,
      // and both Confirm and Cancel are disabled on it - the modal became a
      // trap that only a page reload could escape.
      // Retire the nonces ONLY when every target went through. If any one of
      // them failed, keeping them is the whole point: the retry carries the
      // same op_id per target, so whichever targets already committed replay
      // instead of being charged a second time.
      if (ok === targets.length) {
        await clearDurableCashierTransfer(uncertainRecovery);
        if (transferView.current === owningView) {
          submissionIdRef.current = null;
          opIdsRef.current = new Map();
          if (isMounted.current) setPendingRecovery(readCashierTransferRecovery(user.id, clubUuid));
        }
      }
      const recovery: CashierTransferRecovery | null =
        uncertain.length > 0
          ? {
              ...uncertainRecovery,
              failures: uncertain,
            }
          : null;
      if (recovery) await updateDurableCashierTransfer(recovery);
      else if (ok !== targets.length) {
        // Every item that did not go through was refused outright. Nothing is
        // left to verify, so the journal closes instead of offering a retry
        // that can only be refused again (and eventually filling storage).
        await clearDurableCashierTransfer(uncertainRecovery);
        if (isMounted.current && transferView.current === owningView)
          setPendingRecovery(readCashierTransferRecovery(user.id, clubUuid));
      }
      busyRef.current = false;
      if (isMounted.current) {
        setBusy(false);
        setBatchProgress(null);
      }
      if (isMounted.current && transferView.current === owningView) {
        if (failed.length === 0 && ok === targets.length) resetCompletedTransfer();
        else setTransferFailures(failed);
        setBatchReceipt((previous) => ({
          batchId: submissionId,
          intentSignature: transferIntentSignature,
          kind,
          source: uncertainRecovery.source,
          tournamentId: uncertainRecovery.tournamentId,
          rows:
            previous?.batchId === submissionId
              ? mergeCashierBatchReceiptRows(previous.rows, receiptRows)
              : receiptRows,
        }));
        setTransferRecovery(recovery);
        if (recovery) setPendingRecovery(recovery);
      }
    }

    if (!isMounted.current || transferView.current !== owningView) return;
    // A refused or uncertain item leaves the dialog open: its allowance preview
    // must be read again, whatever the outcome was.
    setPromoAllowanceEpoch((epoch) => epoch + 1);
    if (ok > 0) {
      for (const row of receiptRows) if (row.outcome === 'Confirmed') addRecipient(row.userId);
      // Name the counterparty on a single-target move. The Toast layer bars an
      // identical type+text for 60s, so "Sent 100.00 To 1 Player" twice in a
      // minute confirmed only the FIRST real chip movement - a receipt must
      // never be the thing that dedupes.
      const who = targets.length === 1 ? targets[0].name : `${ok} Player${ok === 1 ? '' : 's'}`;
      toast?.success?.(
        kind === 'send'
          ? `Sent ${exactChipFigure(sumChips(receiptRows.filter((row) => row.outcome === 'Confirmed').map((row) => row.amount)))} Total To ${who} From ${SEND_SOURCE_LABELS[sendSource]}`
          : `Issued ${ok} Ticket${ok === 1 ? '' : 's'} To ${who}${uncertainRecovery.source === 'promo_wallet' && !boundTournamentId ? ` From ${SEND_SOURCE_LABELS.promo_wallet}` : ''}`,
        undefined,
        undefined,
        `${submissionId}:${receiptRows
          .filter((row) => row.outcome === 'Confirmed')
          .map((row) => row.reference)
          .sort()
          .join(',')}`
      );
      // Read back this completed command without a loading reset. Background
      // balance events never reload the working directory.
      void loadClub(true);
      // The promo and bank figures an open dialog quotes are read again too.
      void loadBankBalance();
      if (kind === 'ticket') {
        announceTicketsChanged();
        void loadHeldTicketCount();
        void loadTicketBook();
        if (tab === 'tickets') void loadTickets();
      }
      // Keep the operator's wallet refresh and tell open chats which members to reread.
      masterBus.emit('BALANCE_UPDATED', {
        source: 'cashier_trade',
        userId: user.id,
        clubId: clubUuid,
        affectedUserIds:
          kind === 'send'
            ? receiptRows.filter((row) => row.outcome === 'Confirmed').map((row) => row.userId)
            : [],
      });
    }
    if (failed.length > 0) {
      // The one branch that did not exist. A batch where every target failed
      // produced no summary at all.
      if (failed.some((failure) => failure.message === PLATFORM_FROZEN_MESSAGE))
        toast?.error?.(PLATFORM_FROZEN_MESSAGE);
      else
        toast?.error?.(
          uncertain.length > 0
            ? `Transfer Outcomes Need Verification For ${uncertain.length} Recipients`
            : `${failed.length} Transfers Were Refused. No Chips Were Moved For Those Recipients`
        );
    }
  };

  /**
   * ── CLAIM BACK: THE TEN MINUTE MISTAKE ERASER, AND NOTHING WIDER ──────────
   *
   * Dan 2026-08-25: "THE CLAWBACK IS ONLY IN EFFECT FOR THE FIRST 10 MINUTES
   * WHEN CHIPS ARE SENT, AND AGENT CAN ONLY REMOVE CHIPS IF REQUESTED BY THE
   * PLAYER AFTER THAT."
   *
   * So this is not "type an amount against a selection" any more. It is
   * anchored on ONE send this agent made, and the list of what is still
   * claimable is computed by the database (fn_agent_wallet_reversible) rather
   * than from created_at on the client - a phone with a skewed clock must not
   * offer a claim the server will refuse.
   */
  const loadReversible = useCallback(async () => {
    if (!clubUuid) return;
    // Every other loader on this page drops a stale response by sequence; this
    // one checked only the unmount guard, so club A's slow list could land
    // over club B's and offer A's sends against B's club id (P-03).
    const seq = ++reversibleSeqRef.current;
    const requestedClub = clubUuid;
    setReversibleLoading(true);
    setReversibleError(null);
    try {
      const { data, error } = await supabase.rpc('fn_agent_wallet_reversible', {
        p_club_id: requestedClub,
      });
      if (!isMounted.current || seq !== reversibleSeqRef.current) return;
      if (error) throw error;
      setReversible(((data || []) as ReversibleSend[]).map((r) => ({ ...r })));
      // Anchor the server's countdown against a monotonic local stopwatch.
      setReversibleAnchor(performance.now());
    } catch (error) {
      if (!isMounted.current || seq !== reversibleSeqRef.current) return;
      reportError(error, 'CashierTradePage.loadReversible');
      // An unreadable result is not an empty list of claimable sends.
      setReversible([]);
      setReversibleAnchor(null);
      setReversibleError('Could Not Read Your Recent Sends.');
    } finally {
      if (isMounted.current && seq === reversibleSeqRef.current) setReversibleLoading(false);
    }
  }, [clubUuid]);

  const claimBack = async (row: ReversibleSend) => {
    if (!clubUuid || claimingId || busyRef.current) return;
    if (!requireOnline()) return;
    const owningView = transferView.current;
    const owningAuthority = transferAuthorityEpoch.current;
    const current = () =>
      isMounted.current &&
      transferView.current === owningView &&
      transferAuthorityEpoch.current === owningAuthority;
    busyRef.current = true;
    setClaimingId(row.transaction_id);
    const returnWallets = claimReturnWallets(row.destination, myRole);
    const returnWallet = returnWallets.includes(mgmtClaimDestination)
      ? mgmtClaimDestination
      : returnWallets[0];
    const returnLabel = CLAIM_DESTINATION_LABELS[returnWallet];
    let reservedOperationId: string | null = null;
    try {
      const operation = await reserveCashierWalletOperation(
        user?.id || '',
        clubUuid,
        'fn_club_wallet_claim_back',
        {
          p_club_id: clubUuid,
          p_transaction_id: row.transaction_id,
          p_from_user_id: row.to_user_id,
          p_source: row.destination,
          p_destination: returnWallet,
          p_amount: null,
          p_reason: 'Claimed Back From The Trade Grid',
        }
      );
      if (!operation) throw new Error('Cashier Safety Storage Is Unavailable. Try Again');
      reservedOperationId = operation.operationId;
      if (!current()) return;
      const heldOpId = operation.operationId;
      claimOpIdsRef.current.set(row.transaction_id, heldOpId);
      const { data, error } = await supabase.rpc('fn_club_wallet_claim_back', {
        p_club_id: clubUuid,
        p_transaction_id: row.transaction_id,
        p_from_user_id: row.to_user_id,
        p_source: row.destination,
        p_destination: returnWallet,
        // Ask the database for the maximum whole-cent remainder. Historical
        // rows can contain a sub-cent claimed_back value from the pre-Phase-1
        // RPC; echoing that fractional remainder would now be refused. Null is
        // the explicit "all safely claimable cents" contract.
        p_amount: null,
        p_reason: 'Claimed Back From The Trade Grid',
        // Retain the key when the response is uncertain. If the server committed
        // and the response was lost, retrying replays the receipt instead of
        // turning a successful claim into "already claimed" ambiguity.
        p_op_id: heldOpId,
      });
      if (error) throw error;
      const res = (Array.isArray(data) ? data[0] : data) as {
        success?: boolean;
        error?: string;
        replayed?: boolean;
        amount?: number;
      } | null;
      if (res && res.success === false) {
        // A definitive refusal moved nothing, so its journal entry is closed.
        await clearCashierWalletOperation(operation);
        claimOpIdsRef.current.delete(row.transaction_id);
      }
      if (!res?.success) throw new Error(res?.error || 'Those Chips Could Not Be Claimed Back');
      await clearCashierWalletOperation(operation);
      if (!current()) return;
      addRecipient(row.to_user_id);
      void loadClub(true);
      const claimedAmount = Number(res.amount) || 0;
      toast?.success?.(
        res.replayed
          ? `That Claim Had Already Gone Through. ${fmt(claimedAmount)} Chips Are Back In ${returnLabel}`
          : `Claimed ${fmt(claimedAmount)} Back From ${row.to_name}`,
        undefined,
        undefined,
        operation.operationId
      );
      claimOpIdsRef.current.delete(row.transaction_id);
      masterBus.emit('BALANCE_UPDATED', {
        source: 'cashier_trade_claim',
        userId: user?.id || '',
        clubId: clubUuid,
        affectedUserIds: [row.to_user_id],
      });
      void loadReversible();
      // A confirmed claim toasts, closes its sheet, and clears the completed
      // selection/search so the next back-to-back transaction is never locked
      // behind a stale hidden selection.
      resetCompletedClaim();
    } catch (e) {
      if (!current()) return;
      reportError(e, 'CashierTradePage.claimBack');
      toast?.error?.(safeErrorMessage(e, 'Claim Back Failed'));
    } finally {
      if (reservedOperationId) releaseCashierWalletOperationInFlight(reservedOperationId);
      busyRef.current = false;
      if (isMounted.current) setClaimingId(null);
    }
  };

  /**
   * ── CLUB BANK MOVES FROM THIS PAGE (Dan 2026-10-15) ──────────────────────
   *
   * Two moves the Trade grid could not make, both on the Club Bank's own
   * audited RPCs (the same ones the Club Bank cashier and Fund Me use):
   *
   *   Send Out to yourself  -> fn_club_bank_send      bank -> own player wallet
   *   Claim Back, any time  -> fn_club_bank_claim_back selected wallet -> bank
   *
   * "OWNERS, CO OWNERS AND ADMIN'S HAVE THE ABILITY TO CLAIM BACK CHIPS AT
   * ANY POINT". Every other role keeps the ten minute reversal anchored on
   * one of its own sends. Both are keyed by a reserved operation id, so a
   * retry after a lost response replays rather than moving chips twice.
   */
  const managementClaims = myRole === 'owner' || myRole === 'co_owner' || myRole === 'admin';
  /* CASH OUT REQUESTS FOR MANAGEMENT (Dan 2026-10-23): "OWNERS, CO OWNERS OR
     ADMINS SHOULD BE ABLE TO SEE ALL CASH OUT REQUESTS AND PULL THOSE CHIPS
     ... THERE SHOULD BE AN ICON ON THE CASHIER THAT MANAGEMENT AND OWNERS CAN
     SEE, BELOW THE CURRENT 'REQUEST CASH OUT'". The queue is fn_cashout_queue's
     scope (every request in a club this viewer runs); pulling the chips is
     AgentCashoutPanel's approval, which moves the verified hold into the
     approver's agent wallet. No notification is involved: the request's
     message goes to the player's own agent only. */
  const pendingCashouts = useClubPendingCashouts(clubUuid, roleResolved && managementClaims);
  const cashoutQueueStatus = pendingCashouts.unavailable
    ? 'Queue Unavailable'
    : !pendingCashouts.loaded
      ? 'Loading'
      : pendingCashouts.requests.length
        ? `${pendingCashouts.requests.length.toLocaleString()} Pending`
        : 'None Pending';
  const [showCashoutQueue, setShowCashoutQueue] = useState(false);
  /** A decision is on the wire: the dialog stays until its outcome is shown. */
  const [cashoutQueueBusy, setCashoutQueueBusy] = useState(false);
  /** Losing the management role closes the queue, and with it the scroll lock. */
  const cashoutQueueOpen = showCashoutQueue && managementClaims && !!clubUuid;
  // Staff may reclaim from eligible members; every agent may reclaim their own
  // personal chips without an original send or a ten-minute deadline.
  const claimCandidate = claimRecipient
    ? (rosterById.get(claimRecipient) ??
      (externalClaimMember?.club === clubUuid &&
      externalClaimMember?.actor === user?.id &&
      externalClaimMember?.row.userId === claimRecipient
        ? externalClaimMember?.row
        : null) ??
      (claimRecipient === user?.id
        ? {
            userId: user.id,
            name: 'My Account',
            username: '',
            avatarUrl: null,
            role: myRole,
            chipBalance: myBalance ?? 0,
            depth: 0,
            isMine: false,
            playerNumber: null,
            isSelf: true,
          }
        : null))
    : picked.length === 1
      ? picked[0]
      : null;
  const managementClaimTarget: DownlineRow | null =
    claimCandidate &&
    (managementClaims || (claimCandidate.userId === user?.id && canHoldAgentWallet(myRole)))
      ? claimCandidate
      : null;
  const personalClaim = managementClaimTarget?.userId === user?.id;

  const managementClaimAction = memberClaimRpc(myRole);
  const ownerQueuedClaim = managementClaimAction === 'fn_owner_wallet_claim_back';
  const requestedClaim = parseTradeAmount(mgmtClaimAmount);
  const extendedClaimSearch = useOwnerClaimMemberSearch(
    myRole === 'owner' && claimOpen && !managementClaimTarget ? clubUuid : null,
    user?.id,
    memberClaimSearch
  );
  const memberSearchResults = useMemo(
    () =>
      claimOpen && managementClaims && !managementClaimTarget && memberClaimSearch.trim()
        ? sortCashierRosterMatches(
            [
              ...downline,
              ...mapCashierRoster(
                extendedClaimSearch.rows
                  .filter((r) => !rosterById.has(r.user_id))
                  .map((r) => ({
                    ...r,
                    name: playerDisplayName(r),
                    chip_balance: r.player_wallet,
                    role_rank: 0,
                  })),
                user?.id || ''
              ),
            ],
            memberClaimSearch,
            compareCashierRoster(rosterSort, rosterSortKeys)
          ).slice(0, 25)
        : [],
    [
      claimOpen,
      managementClaims,
      managementClaimTarget,
      memberClaimSearch,
      extendedClaimSearch.rows,
      rosterById,
      user?.id,
      downline,
      rosterSort,
      rosterSortKeys,
    ]
  );

  /* The wallets this viewer may claim from on this member. One list feeds the
     picker and the opening choice, so the form can never open on a wallet the
     picker does not offer. */
  const claimSourceOptions = OWNER_CLAIM_SOURCES.filter(
    (wallet) =>
      (wallet !== 'member_promo_wallet' || ownerQueuedClaim) &&
      (!personalClaim || managementClaims || wallet !== 'promo_wallet') &&
      (!personalClaim || wallet !== 'player_wallet' || holdsPlayerWallet(myRole))
  );
  const claimDestinations = claimReturnWallets(mgmtClaimSource, myRole).filter(
    (wallet) => !personalClaim || wallet !== mgmtClaimSource
  );
  const claimDestination = claimDestinations.includes(mgmtClaimDestination)
    ? mgmtClaimDestination
    : claimDestinations[0];
  const claimDestinationLabel = CLAIM_DESTINATION_LABELS[claimDestination];

  const claimWalletKey = JSON.stringify([
    /* Each opening is its own read. Without this, reopening Claim Back on the
       same member rebuilt the same key, and the form chose its wallet from the
       balances of the PREVIOUS opening before the fresh read landed. */
    claimOpening,
    clubUuid,
    user?.id,
    claimOpen,
    managementClaims,
    managementClaimTarget?.userId,
    myRole,
  ]);
  const claimWalletBalance =
    claimWalletRead?.key === claimWalletKey
      ? (claimWalletRead.balances[mgmtClaimSource] ?? null)
      : null;
  const claimLimit =
    personalClaim &&
    mgmtClaimSource === 'player_wallet' &&
    ['agent_wallet', 'promo_wallet'].includes(claimDestination)
      ? agentTransferLimit(
          claimWalletBalance,
          claimWalletRead?.transferable,
          requestedClaim.ok ? requestedClaim.value : 0
        )
      : null;
  const claimAllBalance = claimLimit?.available ?? claimWalletBalance;
  const activeOpenClaim = useMemo(
    () =>
      ownerQueuedClaim && managementClaimTarget
        ? findOpenOwnerClaim(openOwnerClaims, {
            clubId: clubUuid,
            holderId: managementClaimTarget.userId,
            source: mgmtClaimSource,
          })
        : null,
    [ownerQueuedClaim, openOwnerClaims, clubUuid, managementClaimTarget, mgmtClaimSource]
  );
  const claimWalletError = claimWalletRead?.key === claimWalletKey ? claimWalletRead.error : null;

  /* What each opening resets to, as this render holds it. The effect below
     reads it when it starts, so it still runs only when the opening changes. */
  const claimResetInputs = useRef({ personalClaim, myRole });
  claimResetInputs.current = { personalClaim, myRole };
  useEffect(() => {
    const { personalClaim: personal, myRole: role } = claimResetInputs.current;
    claimSourceSettledFor.current = null;
    setClaimWaitsForChips(false);
    setMgmtClaimSource(personal && !holdsPlayerWallet(role) ? 'agent_wallet' : 'player_wallet');
    setMgmtClaimAmount('');
  }, [claimWalletKey]);

  /* THE CLAIM FOLLOWS THE CHIPS (incident 2026-12-31). The form used to stay on
     Player Wallet whatever the member held, so an owner claim was queued on an
     empty wallet while the chips sat in the Agent Wallet. Once the balances are
     read, the form opens on the wallet that holds the chips. It decides once
     per opened member: a wallet the viewer picks is never moved. */
  const claimSettleInputs = useRef({
    options: claimSourceOptions,
    targetId: managementClaimTarget?.userId,
    reversible,
  });
  claimSettleInputs.current = {
    options: claimSourceOptions,
    targetId: managementClaimTarget?.userId,
    reversible,
  };
  useEffect(() => {
    if (!claimWalletRead || claimWalletRead.key !== claimWalletKey || claimWalletRead.error) return;
    if (claimSourceSettledFor.current === claimWalletKey) return;
    claimSourceSettledFor.current = claimWalletKey;
    const { options, targetId, reversible: sends } = claimSettleInputs.current;
    const recentSend = sends
      .filter((row) => row.to_user_id === targetId && row.remaining > 0)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
    setMgmtClaimSource((current) =>
      preferredClaimSource(claimWalletRead.balances, current, options, recentSend?.destination)
    );
  }, [claimWalletRead, claimWalletKey]);
  const claimAlternative =
    managementClaimTarget && claimWalletRead?.key === claimWalletKey && !claimWalletRead.error
      ? fundedClaimAlternative(
          claimWalletRead.balances,
          mgmtClaimSource,
          requestedClaim.ok ? requestedClaim.value : 0,
          claimSourceOptions
        )
      : null;
  const claimAlternativeText =
    claimAlternative && managementClaimTarget
      ? claimAlternativeMessage(
          titleCase(managementClaimTarget.name),
          mgmtClaimSource,
          claimAlternative
        )
      : '';
  /* What one tap will do. Read by the button, the preview line and the claim
     itself, so the three can never disagree. */
  const claimPlan =
    managementClaimTarget &&
    requestedClaim.ok &&
    claimWalletRead?.key === claimWalletKey &&
    !claimWalletRead.error &&
    claimWalletBalance !== null
      ? planInstantClaim({
          requested: requestedClaim.value,
          selected: mgmtClaimSource,
          balances: claimWalletRead.balances,
          allowed: claimSourceOptions,
          waitForChips: ownerQueuedClaim && claimWaitsForChips,
          crossWallet: !personalClaim,
        })
      : null;
  const claimPlanPreview = claimPlan ? instantClaimPreview(claimPlan) : '';

  useEffect(() => {
    if (!claimOpen) setOwnerClaimsAutoExpand(0);
  }, [claimOpen]);

  /* Whose wallets an opening reads, as this render holds it. The effect below
     reads it when it starts, so it still runs only for a new opening or a
     requested reload, and the whole read is about the member it started for. */
  const claimReadInputs = useRef({ claimOpen, clubUuid, target: managementClaimTarget });
  claimReadInputs.current = { claimOpen, clubUuid, target: managementClaimTarget };
  useEffect(() => {
    const { claimOpen: open, clubUuid: clubId, target } = claimReadInputs.current;
    if (!open || !target || !clubId) return;
    let live = true;
    setClaimWalletRead(null);
    void (async () => {
      try {
        const { data, error } = await supabase.rpc('fn_cashier_recipient_wallet_balances', {
          p_club_id: clubId,
          p_user_ids: [target.userId],
        });
        if (error) throw error;
        if (!Array.isArray(data)) throw new Error('Wallet Balance Response Missing');
        const row = data.find((item) => item.user_id === target.userId);
        if (!row) throw new Error('Member Wallet Balances Missing');
        const balances: Partial<Record<ClaimSource, number>> = {};
        for (const wallet of OWNER_CLAIM_SOURCES) {
          if (
            row[wallet] !== null &&
            row[wallet] !== undefined &&
            Number.isFinite(Number(row[wallet])) &&
            Number(row[wallet]) >= 0
          )
            balances[wallet] = Number(row[wallet]);
        }
        if (live)
          setClaimWalletRead({
            key: claimWalletKey,
            balances,
            transferable: row.agent_transferable,
            error: null,
          });
      } catch (error) {
        reportError(error, 'CashierTradePage.claimWalletBalances');
        if (live)
          setClaimWalletRead({
            key: claimWalletKey,
            balances: {},
            error: 'Wallet Balances Could Not Be Verified',
          });
      }
    })();
    return () => {
      live = false;
    };
  }, [claimWalletKey, claimWalletReload]);

  const loadBankBalance = useCallback(async () => {
    if (!clubUuid || !user?.id) return;
    const requestedClub = clubUuid;
    const owningView = transferView.current;
    const controller = new AbortController();
    const agentRead = ++agentWalletReads.current.started;
    try {
      const snapshot = await readCashierBalances(
        requestedClub,
        user.id,
        'agent_wallet',
        controller.signal
      );
      if (!isMounted.current || transferView.current !== owningView) return;
      if (isNewestRead(agentWalletReads.current, agentRead)) setAgentWallet(snapshot.bank);
      setPromoBalances({ own: snapshot.promoFloat, club: snapshot.promoPot });
      // The agent snapshot also carries the authorized club panel's treasury.
      setBankBalance(snapshot.clubBank);
    } catch (error) {
      reportError(error, 'CashierTradePage.loadBankBalance');
      // An unread bank is unknown, never zero.
      if (isMounted.current && transferView.current === owningView) {
        setBankBalance(null);
        setPromoBalances({ own: null, club: null });
      }
    }
  }, [clubUuid, user?.id]);

  const sendToSelf = async () => {
    if (!clubUuid || !user?.id || busyRef.current) return;
    if (!requireOnline()) return;
    const plan = batchPlan;
    if (!plan.ok) {
      toast?.error?.(plan.error);
      return;
    }
    const value = plan.amounts[user.id];
    if (!(value > 0)) {
      toast?.error?.('Enter An Amount');
      return;
    }
    if (bankBalance !== null && value > bankBalance) {
      toast?.error?.(`Insufficient Chips: The Club Bank Holds ${exactChipFigure(bankBalance)}`);
      return;
    }
    const owningView = transferView.current;
    const owningAuthority = transferAuthorityEpoch.current;
    const current = () =>
      isMounted.current &&
      transferView.current === owningView &&
      transferAuthorityEpoch.current === owningAuthority;
    busyRef.current = true;
    setBusy(true);
    let reservedOperationId: string | null = null;
    try {
      const selfDestination = transferDestination(picked[0]);
      const allowSelfDuplicate = await confirmDuplicateCashierSend({
        clubId: clubUuid,
        senderId: user.id,
        senderRole: myRole,
        targets: [
          {
            recipientId: user.id,
            recipientName: picked[0]?.name || 'Yourself',
            amount: value,
          },
        ],
      });
      if (!allowSelfDuplicate || !current()) return;
      const operation = await reserveCashierWalletOperation(
        user.id,
        clubUuid,
        'fn_club_bank_send',
        {
          p_club_id: clubUuid,
          p_to_user_id: user.id,
          p_destination: transferDestination(picked[0]),
          p_amount: value,
          p_reason: 'Cashier Send To Self',
        }
      );
      if (!operation) throw new Error('Cashier Safety Storage Is Unavailable. Try Again');
      reservedOperationId = operation.operationId;
      if (!current()) return;
      const { data, error } = await supabase.rpc('fn_club_bank_send', {
        p_club_id: clubUuid,
        p_to_user_id: user.id,
        p_amount: value,
        p_destination: transferDestination(picked[0]),
        p_reason: 'Cashier Send To Self',
        p_op_id: operation.operationId,
      });
      if (error) throw error;
      const res = (Array.isArray(data) ? data[0] : data) as {
        success?: boolean;
        error?: string;
        replayed?: boolean;
      } | null;
      // A definitive refusal moved nothing, so its journal entry is closed.
      if (res && res.success === false) await clearCashierWalletOperation(operation);
      if (!res?.success) throw new Error(res?.error || 'The Club Bank Refused That Send');
      await clearCashierWalletOperation(operation);
      recordRecentCashierSend({
        clubId: clubUuid,
        senderId: user.id,
        recipientId: user.id,
        amount: value,
        destination: selfDestination,
      });
      if (!current()) return;
      toast?.success?.(
        res.replayed
          ? `That Send Had Already Gone Through. ${exactChipFigure(value)} Chips Are In Your ${SEND_DESTINATION_LABELS[transferDestination(picked[0])].replace(' Wallet', '')} Wallet`
          : `Sent ${exactChipFigure(value)} From The Club Bank To Your ${SEND_DESTINATION_LABELS[transferDestination(picked[0])].replace(' Wallet', '')} Wallet`,
        undefined,
        undefined,
        operation.operationId
      );
      resetCompletedTransfer();
      void loadClub(true);
      void loadBankBalance();
      masterBus.emit('BALANCE_UPDATED', { source: 'cashier_trade_self', userId: user.id });
    } catch (e) {
      if (!current()) return;
      reportError(e, 'CashierTradePage.sendToSelf');
      toast?.error?.((e as Error).message || 'Send Failed');
    } finally {
      if (reservedOperationId) releaseCashierWalletOperationInFlight(reservedOperationId);
      busyRef.current = false;
      if (isMounted.current) setBusy(false);
    }
  };

  /* A CLAIM BACK IS ONE TAP (Dan, 2026-12-31: "TRANSACTIONS SHOULD BE INSTANT
     AND NOT HAVE ALL THE EXTRA STEPS, OR RELEASE BUTTONS ... AUTO SEND, AUTO
     TAKE BACK"). The tap takes what the chosen wallet holds, takes the rest
     from the member's other chip wallet, and an owner's remainder waits for
     chips still in play. Nothing is confirmed twice, and an earlier waiting
     claim of the viewer's own on the same wallet is replaced by this one
     rather than refusing it. */
  const claimToBank = async (target: DownlineRow) => {
    if (!clubUuid || !user?.id || busyRef.current || mgmtClaiming) return;
    if (!requireOnline()) return;
    const parsed = parseTradeAmount(mgmtClaimAmount);
    if (!parsed.ok) {
      toast?.error?.(parsed.error);
      return;
    }
    if (claimWalletBalance === null) {
      toast?.error?.('Wallet Balance Could Not Be Verified');
      return;
    }
    if (claimLimit?.over) {
      toast?.error?.(claimLimit.message);
      return;
    }
    const plan = claimPlan;
    if (!plan) return;
    if (plan.steps.length === 0) {
      toast?.error?.(`${titleCase(target.name)} Holds No Chips To Take Back Right Now`);
      return;
    }
    const wholeClaim =
      plan.steps.length === 1 && plan.steps[0].source === mgmtClaimSource && plan.missing === 0;
    const claimSource = mgmtClaimSource;
    const destination = claimDestination;
    const destinationLabel = claimDestinationLabel;
    const owningView = transferView.current;
    const owningAuthority = transferAuthorityEpoch.current;
    const current = () =>
      isMounted.current &&
      transferView.current === owningView &&
      transferAuthorityEpoch.current === owningAuthority;
    busyRef.current = true;
    setMgmtClaiming(true);
    let reservedOperationId: string | null = null;
    let collectedCents = 0n;
    let waitingCents = 0n;
    let waitingSource: ClaimSource | null = null;
    let replacedEarlier = false;
    let lastOperationId: string | undefined;
    let wholeMessage: string | null = null;
    type ClaimAnswer = {
      success?: boolean;
      error?: string;
      code?: string;
      replayed?: boolean;
      existing_op_id?: string;
      existing_actor_is_caller?: boolean;
    } & OwnerClaimReceipt;
    /* One wallet, one audited call. The journal entry is closed on a definitive
       answer, exactly as a single claim always was. */
    const claimOnce = async (source: ClaimSource, amount: number | string) => {
      const args = {
        p_club_id: clubUuid,
        p_from_user_id: target.userId,
        p_source: source,
        p_destination: destination,
        p_amount: amount,
        p_reason: 'Cashier Claim Back',
      };
      const operation = await reserveCashierWalletOperation(
        user.id,
        clubUuid,
        managementClaimAction,
        args
      );
      if (!operation) throw new Error('Cashier Safety Storage Is Unavailable. Try Again');
      reservedOperationId = operation.operationId;
      try {
        // Authority or the view changed while the reservation was written:
        // nothing is submitted, and the entry stays for recovery to review.
        if (!current()) return null;
        const { data, error } = await supabase.rpc(managementClaimAction, {
          ...args,
          p_op_id: operation.operationId,
        });
        if (error) throw error;
        const res = (Array.isArray(data) ? data[0] : data) as ClaimAnswer | null;
        // A definitive refusal moved nothing, so its journal entry is closed.
        if (res && res.success === false) await clearCashierWalletOperation(operation);
        return { res, operation };
      } finally {
        releaseCashierWalletOperationInFlight(operation.operationId);
        reservedOperationId = null;
      }
    };
    try {
      const allowClaimDuplicate = await confirmDuplicateCashierSend({
        clubId: clubUuid,
        senderId: user.id,
        senderRole: myRole,
        direction: 'claim',
        targets: [
          {
            recipientId: target.userId,
            recipientName: titleCase(target.name),
            amount: parsed.value,
            targetWallet: claimSource,
            currentBalance: claimWalletBalance,
          },
        ],
      });
      if (!allowClaimDuplicate || !current()) return;
      for (const step of plan.steps) {
        const amount =
          wholeClaim && ownerQueuedClaim
            ? ownerClaimAmount(mgmtClaimAmount, parsed.value)
            : step.amount;
        let answer = await claimOnce(step.source, amount);
        if (!answer) return;
        /* An earlier waiting claim of the viewer's own on this wallet is
           replaced, never a reason to refuse: the newest claim is what the
           viewer wants now, so the old one is released and this one is sent
           again once. Another owner's claim is theirs and still refuses. */
        if (
          isOpenClaimExistsRefusal(answer.res) &&
          answer.res?.existing_actor_is_caller &&
          answer.res.existing_op_id
        ) {
          const { data: released, error: releaseError } = await supabase.rpc(
            'fn_cancel_owner_wallet_claim',
            { p_op_id: answer.res.existing_op_id }
          );
          if (releaseError || !released?.success) {
            throw releaseError ?? new Error(answer.res.error || 'Claim Back Failed');
          }
          replacedEarlier = true;
          answer = await claimOnce(step.source, amount);
          if (!answer) return;
        }
        const res = answer.res;
        if (!res?.success) throw new Error(res?.error || 'Those Chips Could Not Be Claimed Back');
        lastOperationId = answer.operation.operationId;
        // A receipt whose totals do not add up keeps its journal entry, so the
        // same claim can be retried to learn what happened.
        const receipt = ownerQueuedClaim ? ownerClaimReceipt(res, amount, destinationLabel) : null;
        await clearCashierWalletOperation(answer.operation);
        if (receipt) {
          collectedCents += ownerClaimCents(res.collected_amount_text ?? res.collected_amount);
          const leftWaiting = receipt.hasOutstanding;
          let released = false;
          if (leftWaiting && step.waits === 0 && res.pending_reason !== 'platform_frozen') {
            /* The wallet paid out less than it showed a moment ago. Nothing
               was asked to wait, so nothing is left waiting: the remainder is
               released here, in the same tap. A claim sent during the
               maintenance break is the exception it always was: nothing can
               move until play resumes, so it collects then. */
            const { data: cancelled, error: cancelError } = await supabase.rpc(
              'fn_cancel_owner_wallet_claim',
              { p_op_id: answer.operation.operationId }
            );
            released = !cancelError && Boolean(cancelled?.success);
          }
          if (leftWaiting && !released) {
            waitingCents += ownerClaimCents(res.outstanding_amount_text ?? res.outstanding_amount);
            waitingSource = step.source;
          }
          if (wholeClaim && !released) wholeMessage = receipt.message;
        } else {
          collectedCents += ownerClaimCents(step.amount);
          if (wholeClaim) {
            wholeMessage = res.replayed
              ? `That Claim Had Already Gone Through. ${exactChipFigure(parsed.value)} Chips Are In ${destinationLabel}`
              : `Claimed ${exactChipFigure(parsed.value)} From ${titleCase(target.name)} Into ${destinationLabel}`;
          }
        }
        recordRecentCashierSend({
          clubId: clubUuid,
          senderId: user.id,
          recipientId: target.userId,
          amount: step.amount,
          destination: step.source,
          direction: 'claim',
        });
      }
      if (!current()) return;
      const figure = (cents: bigint) => exactChipFigure(chipCents(Number(cents) / 100));
      const waitingLabel = waitingSource ? CLAIM_SOURCE_LABELS[waitingSource as ClaimSource] : '';
      const message =
        (wholeMessage ??
          (collectedCents > 0n
            ? `Collected ${figure(collectedCents)} From ${titleCase(target.name)} Into ${destinationLabel}.`
            : `No Chips Collected Now.`) +
            (waitingCents > 0n
              ? ` ${figure(waitingCents)} Is Taken When Chips Return To The ${waitingLabel}.`
              : '') +
            (plan.missing > 0 && collectedCents > 0n
              ? ` ${exactChipFigure(plan.missing)} Was Not In Their Wallets.`
              : '')) + (replacedEarlier ? ' Your Earlier Waiting Claim Was Replaced.' : '');
      if (collectedCents === 0n && waitingCents > 0n) {
        (toast?.warning ?? toast?.info)?.(message);
      } else {
        toast?.success?.(message, undefined, undefined, lastOperationId);
      }
      if (waitingCents > 0n || replacedEarlier) setOwnerClaimsAutoExpand((n) => n + 1);
      addRecipient(target.userId);
      void loadClub(true);
      void loadBankBalance();
      void loadReversible();
      setClaimWalletReload((value) => value + 1);
      setMgmtClaimAmount('');
      if (waitingCents === 0n) resetCompletedClaim();
      masterBus.emit('BALANCE_UPDATED', {
        source: 'cashier_trade_bank_claim',
        userId: user.id,
        clubId: clubUuid,
        affectedUserIds: collectedCents > 0n ? [target.userId] : [],
      });
    } catch (e) {
      if (!current()) return;
      reportError(e, 'CashierTradePage.claimToBank');
      const reason = safeErrorMessage(e, 'Claim Back Failed');
      toast?.error?.(
        collectedCents > 0n
          ? `Collected ${exactChipFigure(chipCents(Number(collectedCents) / 100))} Into ${destinationLabel}. The Rest Was Not Claimed: ${reason}`
          : reason
      );
      if (collectedCents > 0n) {
        void loadClub(true);
        void loadBankBalance();
        setClaimWalletReload((value) => value + 1);
      }
    } finally {
      if (reservedOperationId) releaseCashierWalletOperationInFlight(reservedOperationId);
      busyRef.current = false;
      if (isMounted.current) setMgmtClaiming(false);
    }
  };

  // The bank figure each Club Bank dialog spends or fills.
  useEffect(() => {
    if (amountModal === 'send' || amountModal === 'ticket' || claimOpen) void loadBankBalance();
  }, [amountModal, claimOpen, loadBankBalance]);

  // The claimable list, and a one second tick so each countdown is the truth
  // rather than the value it had when the modal opened.
  useEffect(() => {
    if (!claimOpen || !clubUuid) return;
    void loadReversible();
    const tick = () => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
        setNowTick((n) => n + 1);
      }
    };
    const t = setInterval(tick, 1000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [claimOpen, clubUuid, loadReversible]);

  /**
   * Seconds left on one row, from the DATABASE's figure minus locally measured
   * elapsed time. See the reversibleAnchor note above for why not the clock.
   */
  const secondsLeftFor = useCallback(
    (row: ReversibleSend): number =>
      reversibleAnchor === null
        ? 0
        : secondsLeftFromServer(row.seconds_left, performance.now() - reversibleAnchor),
    [reversibleAnchor]
  );

  /**
   * Rows whose window has run out WHILE THE MODAL IS OPEN. The server would
   * refuse them, so the button goes and the sentence explaining why takes its
   * place rather than leaving a control that fails on tap.
   */
  const stillClaimable = useMemo(() => {
    // Read the tick explicitly: its value is irrelevant, but each new value is
    // what asks this memo to re-evaluate the server-anchored countdown.
    void nowTick;
    return reversible.filter((r) => secondsLeftFor(r) > 0);
  }, [reversible, secondsLeftFor, nowTick]);

  const reconcileCashier = useCallback(async () => {
    if (!requireOnline() || reconcilingRef.current) return false;
    reconcilingRef.current = true;
    setReconciling(true);
    try {
      const checks = await Promise.all([
        loadClub(),
        loadPendingCount(),
        loadHeldTicketCount(),
        tab === 'record' ? loadRecords() : Promise.resolve(true),
        tab === 'leaderboard' ? loadInvoices() : Promise.resolve(true),
        tab === 'request' ? loadRequests() : Promise.resolve(true),
        tab === 'tickets' ? loadTickets() : Promise.resolve(true),
      ]);
      if (checks.every((complete) => complete === true)) return true;
      toast?.error?.('Cashier Reconciliation Needs Attention');
      return false;
    } catch (error) {
      reportError(error, 'CashierTradePage.reconcileCashier');
      toast?.error?.('Cashier Reconciliation Needs Attention');
      return false;
    } finally {
      reconcilingRef.current = false;
      if (isMounted.current) setReconciling(false);
    }
  }, [
    loadClub,
    loadHeldTicketCount,
    loadInvoices,
    loadPendingCount,
    loadRecords,
    loadRequests,
    loadTickets,
    requireOnline,
    tab,
    toast,
  ]);

  const reopenTransferRecovery = async () => {
    if (!user?.id || !clubUuid || !pendingRecovery || pendingRecovery.clubId !== clubUuid) return;
    if (busyRef.current || amountModal || pendingRecovery.userId !== user.id) return;
    const review = ++receiptReview.current;
    // Review can start while the opening read is still migrating the same
    // local journal. Keep unresolved intents viewable, but order both final
    // acknowledgements after the reservation has finished writing its mirror.
    const opening = openingRecovery.current;
    const acknowledgeReviewedTransfer = async (row: CashierTransferRecovery) => {
      await opening;
      await clearDurableCashierTransfer(row);
    };
    const saved =
      readCashierTransferRecoveryBySubmission(user.id, clubUuid, pendingRecovery.submissionId) ||
      pendingRecovery;
    // Check committed outcomes before testing today's roster or wallet balance.
    // A demoted operator can read their own receipt without authorizing a new send.
    const recoveryView = transferView.current;
    const authority = transferAuthorityEpoch.current;
    const reviewIsCurrent = () =>
      isMounted.current &&
      transferView.current === recoveryView &&
      transferAuthorityEpoch.current === authority &&
      receiptReview.current === review;
    let confirmedTargets: Map<string, string | undefined>;
    const refused = new Set<string>();
    try {
      const original = await readOriginalReceipts(saved, reviewIsCurrent, refused);
      if (
        original === 'closed_without_send' ||
        (original.size === 0 &&
          Date.now() - saved.createdAt >= CASHIER_SEND_REVIEW_MS &&
          (await closeSingleSend(saved, 'aged')))
      ) {
        await acknowledgeReviewedTransfer(saved);
        if (reviewIsCurrent()) {
          setPendingRecovery(readCashierTransferRecovery(user.id, clubUuid));
          toast?.info?.('Send Closed. No Chips Were Sent');
        }
        return;
      }
      confirmedTargets = original;
    } catch (error) {
      reportError(error, 'CashierTradePage.Recovery_receipts');
      if (!reviewIsCurrent()) return;
      toast?.error?.('Could Not Verify Original Receipts. Retry Keys Are Preserved');
      return;
    }
    if (!reviewIsCurrent()) return;
    // The original envelope is immutable, but its failures list is narrowed by
    // authoritative responses. A recipient omitted there must never be submitted
    // again merely because receipt lookup returned no matching successful row.
    const pendingTargets = saved.failures
      .map((row) => row.userId)
      .filter((id) => !confirmedTargets.has(id) && !refused.has(id));
    const pendingIds = new Set(pendingTargets);
    setBatchReceipt((previous) => {
      const prior = new Map(
        previous?.batchId === saved.submissionId
          ? previous.rows.map((row) => [row.userId, row])
          : []
      );
      return {
        batchId: saved.submissionId,
        intentSignature:
          previous?.batchId === saved.submissionId ? previous.intentSignature : undefined,
        kind: saved.kind,
        source: saved.source,
        tournamentId: saved.tournamentId,
        rows: saved.targetIds.map((id) => {
          const known = confirmedTargets.has(id);
          const priorRow = refused.has(id) ? undefined : prior.get(id);
          const pending = pendingIds.has(id);
          if (!known && priorRow && !pending) return priorRow;
          const transactionId = confirmedTargets.get(id) ?? priorRow?.transactionId;
          return {
            userId: id,
            name: rosterById.get(id)?.name || 'Cashier Recipient',
            amount: saved.targetAmounts?.[id] ?? saved.amount,
            destination:
              saved.kind === 'ticket'
                ? saved.source === 'promo_wallet'
                  ? 'Tournament Ticket · Promo Chip Play'
                  : 'Tournament Ticket'
                : SEND_DESTINATION_LABELS[saved.destinations?.[id] ?? 'player_wallet'],
            outcome: known
              ? 'Confirmed'
              : refused.has(id)
                ? 'Refused'
                : pending
                  ? 'Outcome Needs Verification'
                  : 'Receipt Unavailable',
            reference:
              transactionId ??
              (saved.kind === 'send' ? saved.opIds[id] : savedTicketKey(saved, id)),
            transactionId,
            ...(saved.kind === 'send'
              ? { destinationWallet: saved.destinations?.[id] }
              : { ticketKey: savedTicketKey(saved, id) }),
          };
        }),
      };
    });
    if (pendingTargets.length === 0) {
      await acknowledgeReviewedTransfer(saved);
      if (!reviewIsCurrent()) return;
      setPendingRecovery(readCashierTransferRecovery(saved.userId, saved.clubId));
      if (refused.size) {
        toast?.info?.(`Transfers Refused: ${refused.size}. No Chips Were Sent For Those Requests`);
        return;
      }
      toast?.success?.(
        confirmedTargets.size === saved.targetIds.length
          ? 'Original Transfer Receipts Confirmed. No New Transfer Was Submitted'
          : 'Outstanding Transfer Receipts Confirmed. No New Transfer Was Submitted'
      );
      return;
    }
    const authorized = new Set(downline.map((row) => row.userId));
    if (pendingTargets.some((targetId) => !authorized.has(targetId))) {
      toast?.error?.('Recipients Changed. Review The Roster Before Starting A New Transfer');
      return;
    }
    const restoredTicketSource =
      saved.kind === 'ticket'
        ? saved.source === 'promo_wallet'
          ? 'promo_wallet'
          : saved.source === 'agent_wallet'
            ? 'agent_wallet'
            : 'player_wallet'
        : ticketSource;
    restoringTransferRecoveryRef.current = JSON.stringify([
      user.id,
      clubUuid,
      String(saved.amount),
      saved.source ?? 'agent_wallet',
      restoredTicketSource,
      Object.entries(saved.destinations ?? {}).sort(([left], [right]) => left.localeCompare(right)),
      Object.entries(saved.targetAmounts ?? {})
        .map(([id, value]) => [id, String(value)] as [string, string])
        .sort(([left], [right]) => left.localeCompare(right)),
      [...pendingTargets].sort(),
      saved.tournamentId ?? ticketTournamentId,
    ]);
    // A restored transfer keeps the wallet it was sent from.
    sendSourceSettledFor.current = sendOpening.current;
    ticketSourceSettledFor.current = sendOpening.current;
    setSendSource(saved.source ?? 'agent_wallet');
    setRecipientWallets(saved.destinations ?? {});
    submissionIdRef.current = saved.submissionId;
    opIdsRef.current = new Map(Object.entries(saved.opIds));
    transferRecoveryScopeRef.current = {
      userId: user.id,
      clubId: clubUuid,
      submissionId: saved.submissionId,
    };
    setSearch('');
    setMineOnly(false);
    setRoleFilter('all');
    setAmount(String(saved.amount));
    setRecipientAmounts(
      saved.targetAmounts
        ? Object.fromEntries(
            Object.entries(saved.targetAmounts).map(([id, value]) => [id, String(value)])
          )
        : {}
    );
    setSelected(new Set(pendingTargets));
    if (saved.tournamentId) setTicketTournamentId(saved.tournamentId);
    if (saved.kind === 'ticket') setTicketSource(restoredTicketSource);
    setTransferRecovery({
      ...saved,
      failures: saved.failures.filter(({ userId }) => pendingIds.has(userId)),
    });
    setPendingRecovery(saved);
    // Persisted recovery deliberately omits names and raw server messages.
    // Restore names only from the freshly authorized roster for this club.
    const names = new Map(downline.map((row) => [row.userId, row.name]));
    setTransferFailures(
      saved.failures
        .filter((failure) => !confirmedTargets.has(failure.userId))
        .filter((failure) => !refused.has(failure.userId))
        .map((failure) => ({
          ...failure,
          name: names.get(failure.userId) || 'Cashier Recipient',
        }))
    );
    setAmountModal(saved.kind);
  };

  function reviewRefusedTransfers() {
    if (
      !batchReceipt ||
      batchReceipt.rows.some((row) => row.outcome === 'Outcome Needs Verification') ||
      pendingRecovery ||
      !isOnline ||
      busyRef.current ||
      loading ||
      !roleResolved ||
      loadError ||
      !canHoldAgentWallet(myRole)
    )
      return;
    // Never convert a legacy event retry or a lost promo role to a cash purchase.
    if (
      batchReceipt.kind === 'ticket' &&
      ((batchReceipt.source === 'promo_wallet' && !canSendPromoTicket(myRole)) ||
        !!batchReceipt.tournamentId)
    )
      return;
    const refused = batchReceipt.rows.filter((row) => row.outcome === 'Refused');
    const eligible = new Set(downline.map((row) => row.userId));
    if (!refused.length || refused.some((row) => !eligible.has(row.userId))) {
      toast?.error?.('Recipients Changed. Review The Roster Before Starting A New Transfer');
      return;
    }
    const first = refused[0];
    if (batchReceipt.kind === 'ticket' && !ticketValues.includes(first.amount)) {
      toast?.error?.('Choose A Current Ticket Value Before Issuing A New Ticket');
      return;
    }
    submissionIdRef.current = null;
    opIdsRef.current = new Map();
    transferRecoveryScopeRef.current = null;
    restoringTransferRecoveryRef.current = null;
    setSearch('');
    setMineOnly(false);
    setRoleFilter('all');
    setSelected(new Set(refused.map((row) => row.userId)));
    setAmount(String(first.amount));
    setRecipientAmounts(Object.fromEntries(refused.map((row) => [row.userId, String(row.amount)])));
    setRecipientWallets(
      Object.fromEntries(
        refused.flatMap((row) =>
          row.destinationWallet ? [[row.userId, row.destinationWallet]] : []
        )
      )
    );
    // A refused transfer is reviewed on the wallet it was sent from.
    sendSourceSettledFor.current = sendOpening.current;
    ticketSourceSettledFor.current = sendOpening.current;
    if (batchReceipt.kind === 'send') setSendSource(batchReceipt.source ?? 'agent_wallet');
    else {
      setTicketSource(
        batchReceipt.source === 'promo_wallet' && canSendPromoTicket(myRole)
          ? 'promo_wallet'
          : batchReceipt.source === 'agent_wallet'
            ? 'agent_wallet'
            : 'player_wallet'
      );
      setTicketTournamentId('');
    }
    setTransferFailures([]);
    setAmountModal(batchReceipt.kind);
  }

  async function openBatchHistory(row: CashierBatchReceiptRow) {
    if (!clubUuid || !batchReceipt || row.outcome !== 'Confirmed' || receiptHistoryRequest.current)
      return;
    if (!requireOnline()) return;
    const view = transferView.current;
    const request = {};
    receiptHistoryRequest.current = request;
    setReceiptHistoryLoading(true);
    try {
      let id = cashierLedgerUuid(row.transactionId);
      if (!id && row.ticketKey) {
        // A ticket UUID identifies the ticket, so resolve the ledger UUID only
        // through the caller's exact, server-issued receipt.
        const promoTicket = batchReceipt.source === 'promo_wallet' && !batchReceipt.tournamentId;
        const { data, error } = promoTicket
          ? await supabase.rpc('fn_cashier_promo_ticket_receipts', {
              p_club_id: clubUuid,
              p_ticket_keys: [row.ticketKey],
            })
          : await supabase.rpc('fn_cashier_recovery_receipts', {
              p_club_id: clubUuid,
              p_operation_ids: [],
              p_ticket_keys: [row.ticketKey],
            });
        if (error) throw error;
        id = cashierTicketTransactionId(data, row.ticketKey, promoTicket);
      }
      if (!isMounted.current || transferView.current !== view) return;
      if (!id) {
        toast?.error?.('The Exact Transaction Reference Is Unavailable');
        return;
      }
      focusReceiptHistory.current = tab !== 'record' || historySearch !== id;
      if (!focusReceiptHistory.current) receiptHistoryPanel.current?.focus();
      setHistoryScope(isClubStaffRole(myRole) ? 'club' : 'mine');
      setHistoryPerson(null);
      setHistoryRange('all');
      setHistoryKind('all');
      setRecordDirection('all');
      setSearch('');
      setSentSearch('');
      setRecordQuery(id);
      setHistorySearch(id);
      preserveHistorySearchOnTabChangeRef.current = true;
      setTab('record');
    } catch {
      if (isMounted.current && transferView.current === view)
        toast?.error?.('Could Not Read The Transaction Reference. Try Again.');
    } finally {
      if (receiptHistoryRequest.current === request) {
        receiptHistoryRequest.current = null;
        if (isMounted.current) setReceiptHistoryLoading(false);
      }
    }
  }

  const copyReceipt = async () => {
    if (!receipt) return;
    const copied = await copyCashierText(
      cashierReceiptText(receipt, currentClub?.name || 'Club Cashier')
    );
    if (copied) toast?.success?.('Receipt Copied');
    else toast?.error?.('Receipt Could Not Be Copied');
  };

  /**
   * MODAL KEYBOARD AND SCROLL (Dan 2026-08-25).
   *
   * Both modals were plain divs: no role, no aria-modal, and no Escape, so a
   * keyboard user who opened Send Out could tab straight past it into the list
   * behind and had no way to dismiss it except to find Cancel. Body scroll was
   * not locked either, so on iOS the page scrolled underneath the overlay.
   *
   * The busy guards mirror the overlay-click guards exactly - Escape must never
   * be an escape hatch out of an in-flight batch.
   */
  const dialogOpen = Boolean(
    actionsOpen || amountModal || askOpen || claimOpen || receipt || cashoutQueueOpen
  );
  useCashierDialogViewport(dialogRef, dialogOpen);
  const nextCashierFormTiming = useRef<CashierFormTiming | null>(null);
  useLayoutEffect(() => {
    const action = claimOpen ? 'claim' : amountModal;
    const sample = nextCashierFormTiming.current;
    if (!action || !sample || !dialogRef.current) return;
    nextCashierFormTiming.current = null;
    recordCashierFormReady(sample, action);
  }, [claimOpen, amountModal]);

  useEffect(() => {
    if (!dialogOpen) return;
    const frame = window.requestAnimationFrame(() => {
      const dialog = dialogRef.current;
      if (dialog && !dialog.contains(document.activeElement)) dialog.focus();
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (actionsOpen) setActionsOpen(false);
        if (amountModal && !busy && !diamondSending) {
          setAmountModal(null);
          setTransferFailures([]);
        }
        if (askOpen && !asking) setAskOpen(false);
        if (claimOpen && !claimingId && !mgmtClaiming) setClaimOpen(false);
        if (receipt) setReceipt(null);
        if (cashoutQueueOpen && !cashoutQueueBusy) setShowCashoutQueue(false);
        return;
      }
      if (e.key !== 'Tab' || !dialogRef.current) return;
      const focusable = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(
          'a[href], summary, button:not(:disabled), input:not(:disabled):not([tabindex="-1"]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
        )
      );
      if (!focusable.length) {
        e.preventDefault();
        dialogRef.current.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      // A decided request takes its focused key off the screen with it, which
      // leaves focus on the page behind: bring it back into the dialog.
      if (!document.activeElement || document.activeElement === document.body) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }
      if (
        e.shiftKey &&
        (document.activeElement === first || document.activeElement === dialogRef.current)
      ) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [
    dialogOpen,
    actionsOpen,
    amountModal,
    askOpen,
    claimOpen,
    receipt,
    cashoutQueueOpen,
    cashoutQueueBusy,
    busy,
    diamondSending,
    asking,
    claimingId,
    mgmtClaiming,
  ]);

  useEffect(() => {
    if (dialogWasOpenRef.current && !dialogOpen) {
      window.requestAnimationFrame(() => {
        if (dialogTriggerRef.current?.isConnected) {
          dialogTriggerRef.current?.focus();
        } else if (
          typeof window !== 'undefined' &&
          window.matchMedia?.('(pointer: fine)').matches
        ) {
          rosterSearchRef.current?.focus();
        }
      });
    }
    dialogWasOpenRef.current = dialogOpen;
  }, [dialogOpen]);

  /** History reads under verified authority; while it is unverified nothing can load. */
  const historyAuthorityUnverified = !roleResolved && !!loadError;
  const cashierNeedsAttention = Boolean(
    !isOnline || loadError || clubResolveFailed || agentWallet === null || pendingRecovery
  );
  const cashierSyncMessage = !isOnline
    ? 'Cashier Offline; Money Actions Are Locked'
    : reconciling
      ? 'Reconciling Balances And Cashier Authority'
      : loading || isHydrating
        ? 'Synchronizing Cashier Balances'
        : rosterLoadingMore
          ? `Cashier Ready; Loading The Rest Of The Roster After ${downline.length.toLocaleString()} Members`
          : clubResolveFailed
            ? 'Club Could Not Be Resolved'
            : loadError
              ? 'Cashier Sync Requires Attention'
              : agentWallet === null
                ? 'Agent Wallet Could Not Be Verified'
                : 'Balances Synchronized';
  const lastVerifiedLabel = lastVerifiedAt
    ? new Date(lastVerifiedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : 'Not Yet Refreshed';
  const currentClubLabel = membershipsLoading
    ? 'Loading Club'
    : titleCase(currentClub?.name || 'Club Cashier');

  // ── Render ────────────────────────────────────────────────────────────────
  const cashierAuthorityBlocked = busy || loading || !roleResolved || !!loadError;
  const actionChooserLocked =
    !isOnline || busy || diamondSending || claimingId !== null || mgmtClaiming;
  const selectionActionReason = !isOnline
    ? 'Reconnect To Continue'
    : hiddenSelectionIds.length
      ? 'Review The Selection And Remove Or Reveal Hidden Players'
      : busy || diamondSending || claimingId !== null || mgmtClaiming
        ? 'Completing Current Transfer...'
        : cashierAuthorityBlocked && !busy
          ? 'Refresh To Verify Cashier Access And Balances'
          : downline.length > 0 && !rosterOrderFinal
            ? 'Updating Player Order...'
            : null;
  const newTransferLocked =
    actionChooserLocked ||
    cashierAuthorityBlocked ||
    !picked.length ||
    hiddenSelectionIds.length > 0;
  const selectionClaimLocked = actionChooserLocked || hiddenSelectionIds.length > 0;

  function chooseCashierAction(action: CashierAction) {
    if (action === 'claim' ? selectionClaimLocked : newTransferLocked) return;
    if (action === 'diamonds' && picked.length !== 1) return;
    // A late receipt lookup must not replace a newer form.
    ++receiptReview.current;
    nextCashierFormTiming.current = beginCashierFormTiming(action);
    setActionsOpen(false);
    if (action === 'claim') {
      setClaimRecipient(picked.length === 1 ? picked[0].userId : null);
      setMgmtClaimAmount('');
      setMemberClaimSearch('');
      setClaimOpening((n) => n + 1);
      setClaimOpen(true);
      return;
    }
    setAmountModal(action);
  }

  function returnToCashierActions() {
    setAmountModal(null);
    setClaimOpen(false);
    setActionsOpen(true);
  }
  /** Whether the viewer's own row offers "Fund Me" (see cashierPreset). */
  // Only a club cashier may spend its own bank; recipient eligibility is
  // determined separately for the selected player or agent wallet.
  // Fall back to 'club' when the entity-switcher memberships query fails so a
  // transient switcher error never disables the active club cashier.
  const activeEntityType = currentClub?.entityType ?? 'club';
  const selfCanFundPlayerWallet =
    (currentClub?.entityType === 'club' && canSeeClubBank(myRole)) ||
    (!currentClub && canSeeClubBank(myRole));

  if (cashoutPageRequested && clubUuid && user?.id && roleResolved && holdsPlayerWallet(myRole)) {
    return (
      <CashoutRequestModal
        key={`${user.id}:${clubUuid}`}
        isOpen
        onClose={closeCashoutPage}
        playerId={user.id}
        clubId={clubUuid}
        currentBalance={loading ? null : myBalance}
        minCashout={clubMinCashout}
        onComplete={() => void loadClub(true)}
      />
    );
  }

  return (
    <div
      className={`arena-workspace arena-cashier arena-trade ${styles.page} ${styles.simple}`}
      data-cashier-surface="trade"
      data-player-cards="cashier"
      data-cashier-mode="simple"
      data-cashier-tools={cashierToolsOpen ? 'open' : 'closed'}
    >
      {composer}
      <section className={styles.transferMast} aria-label="Club And Wallet">
        <ArenaWorkspaceHeader area="cashier" title="Cashier" />
        <div className={styles.header}>
          <button
            type="button"
            ref={entityButtonRef}
            className={styles.entityBtn}
            onClick={() => setPickerOpen((open) => !open)}
            aria-expanded={pickerOpen}
            aria-haspopup="listbox"
            aria-controls={clubPickerListboxId}
            aria-label={`Open Another Club Cashier. Current Club: ${currentClubLabel}`}
          >
            {currentClub?.logoUrl ? (
              <img src={currentClub.logoUrl} alt="" className={styles.entityLogo} />
            ) : null}
            <span className={styles.entityText}>
              <span className={styles.entityName}>{currentClubLabel}</span>
              <span
                className={`${styles.entityCaret} ${pickerOpen ? styles.entityCaretOpen : ''} sc-label`}
                aria-hidden="true"
              >
                <svg className={styles.entityChevron} viewBox="0 0 12 8" focusable="false">
                  <path d="M1 1.5 6 6.5 11 1.5" fill="none" stroke="currentColor" strokeWidth="2" />
                </svg>
              </span>
            </span>
          </button>
        </div>

        {roleResolved && (
          <button
            type="button"
            className={styles.balanceLink}
            aria-pressed={walletsFirst && tab === 'wallets'}
            onClick={toggleWallets}
          >
            {canHoldAgentWallet(myRole) && activeEntityType === 'club' ? (
              <>
                Agent Wallet{' '}
                <strong>
                  {loading || isHydrating || loadError || agentWallet === null
                    ? '-'
                    : formatWalletChips(agentWallet)}
                </strong>
              </>
            ) : (
              'Club Wallets'
            )}
            <TransferGlyph icon="next" />
          </button>
        )}
      </section>
      <CashierWorkspace
        hasVisibleTitle
        compact
        title="Cashier"
        summary="Move Chips Between Your Club Wallets, Answer Chip Requests, Redeem Tickets And Check Every Ledger Entry."
        // Dan 2026-10-16: no "Live Ledger" pill. A locked cashier still says so.
        pill={isOnline ? undefined : 'Locked'}
        pillTone="danger"
        className={styles.console}
      >
        <div className={styles.glass} data-wallets-first={walletsFirst}>
          {/* A failed club lookup must still offer recovery before a panel opens. */}
          {(tab === 'wallets' || tab === 'trade') && (
            <>
              {!loading && !isHydrating && loadError && (
                <div className={styles.empty} role="alert">
                  {loadError}{' '}
                  <button type="button" className={styles.retryBtn} onClick={() => void loadClub()}>
                    Retry
                  </button>
                </div>
              )}
              {/* A club id that resolves to nothing is NOT an empty club. This
                flag was set in two places and read in none, so a bad slug or a
                deleted club rendered "No members in your downline yet." - the
                exact confusion the flag was added to end. */}
              {!loading && !isHydrating && clubResolveFailed && (
                <div className={styles.empty} role="alert">
                  We Could Not Find That Club.{' '}
                  <button
                    type="button"
                    className={styles.retryBtn}
                    onClick={() => navigate('/clubs')}
                  >
                    Back To Clubs
                  </button>
                </div>
              )}
            </>
          )}
          {pendingRecovery && pendingRecovery.clubId === clubUuid && (
            <div className={`arena-case ${styles.recoveryAlert}`} role="alert">
              <TransferGlyph icon="alert" />
              <div>
                <strong>Transfer Recovery Required</strong>
                <span>
                  {pendingRecovery.failures.length.toLocaleString()} Of{' '}
                  {pendingRecovery.targetIds.length.toLocaleString()} Recipients Need Attention
                  <span className="sr-only">. The Original Retry Keys Are Preserved.</span>
                </span>
              </div>
              <button
                type="button"
                onClick={reopenTransferRecovery}
                disabled={!isOnline || busy || loading}
              >
                Review And Retry
              </button>
            </div>
          )}

          {user?.id && clubUuid && roleResolved && (
            <CashierMyWallets
              key={`${user.id}:${clubUuid}:${myRole}`}
              userId={user.id}
              clubId={clubUuid}
              role={myRole}
              consoleLayout
              onDirectoryCount={setDirectoryCount}
              expanded={walletsFirst && tab === 'wallets'}
              onExpandedChange={(open) => {
                setWalletsFirst(open);
                setTab('wallets');
              }}
              variant={activeEntityType}
            />
          )}
          <section id="cashier-account-tools" className={styles.hero} aria-label="Club Cashier">
            {holdsPlayerWallet(myRole) && roleResolved && (
              // Dan 2026-10-16: the button carries the viewer's own player
              // balance in this club, the same figure the cashout sheet checks.
              <button
                type="button"
                className={styles.cashoutButton}
                aria-label="Request Cash Out"
                aria-describedby="cashier-cashout-balance"
                onClick={openCashoutPage}
              >
                <span className={styles.cashoutLabel}>Request Cash Out</span>
                <span id="cashier-cashout-balance" className={styles.cashoutBalance}>
                  {loading || isHydrating
                    ? 'Loading Balance'
                    : myBalance === null
                      ? 'Balance Unavailable'
                      : `${formatWalletChips(myBalance)} Chips`}
                </span>
              </button>
            )}
            <div
              className={[
                cashierSyncMessage === 'Balances Synchronized' ? 'sr-only' : styles.simpleStatus,
                cashierNeedsAttention && !loading && !isHydrating ? styles.securityDotWarning : '',
              ]
                .filter(Boolean)
                .join(' ')}
              role="status"
            >
              {cashierSyncMessage}
            </div>
            <div className={styles.heroMetrics} aria-label="Current Cashier Balances">
              <div className={styles.heroMetric}>
                <span className={styles.heroMetricLabel}>Club Chips</span>
                <strong className={styles.heroMetricValue}>
                  {loading || isHydrating || myBalance === null
                    ? '-'
                    : formatWalletChips(myBalance)}
                </strong>
              </div>
              <div className={styles.heroMetric}>
                <span className={styles.heroMetricLabel}>Agent Wallet</span>
                <strong className={styles.heroMetricValue}>
                  {loading || isHydrating || agentWallet === null
                    ? '-'
                    : formatWalletChips(agentWallet)}
                </strong>
              </div>
              <div className={styles.heroMetric}>
                <span className={styles.heroMetricLabel}>Access</span>
                <strong className={styles.heroRole}>
                  {loading || isHydrating
                    ? 'Synchronizing'
                    : loadError || clubResolveFailed
                      ? 'Unavailable'
                      : titleCase(roleLabel(myRole as ClubRole))}
                </strong>
              </div>
            </div>
          </section>

          <div
            className={styles.navGroup}
            role={roleResolved ? 'group' : undefined}
            aria-label={roleResolved ? 'Wallet Actions' : undefined}
          >
            {roleResolved && (
              <div className={`arena-switch ${styles.walletKeys}`}>
                <button
                  type="button"
                  aria-label="Wallet Balances"
                  aria-describedby="cashier-wallet-count"
                  aria-expanded={walletsFirst && tab === 'wallets'}
                  aria-pressed={walletsFirst && tab === 'wallets'}
                  onClick={toggleWallets}
                >
                  <CashierVaultIcon kind="wallet" />
                  <span>Wallet Balances</span>
                  <strong id="cashier-wallet-count">
                    {directoryCount > 0 && (
                      <>
                        {directoryCount}
                        <span className="sr-only">
                          {directoryCount === 1 ? ' Balance' : ' Balances'}
                        </span>
                      </>
                    )}
                  </strong>
                </button>
                {managementClaims && roleResolved && (
                  <button
                    type="button"
                    data-pending={
                      pendingCashouts.loaded &&
                      !pendingCashouts.unavailable &&
                      pendingCashouts.requests.length > 0
                    }
                    aria-label={`Cash Out Requests ${cashoutQueueStatus}`}
                    onClick={(event) => {
                      dialogTriggerRef.current = event.currentTarget;
                      setShowCashoutQueue(true);
                    }}
                  >
                    <CashierVaultIcon kind="requests" />
                    <span className={styles.cashoutLabel}>Cash Out Requests</span>
                    <strong>
                      {pendingCashouts.unavailable
                        ? 'Unavailable'
                        : !pendingCashouts.loaded
                          ? 'Loading'
                          : pendingCashouts.requests.length.toLocaleString()}
                    </strong>
                  </button>
                )}
                {/* Dan 2026-12-10: "make it more clear in the cashier page where to
                find the tickets, and how many you have". Tickets used to sit
                behind the collapsed Requests, Tickets And Tools drawer with a
                count merged into chip requests, so a player sent a ticket had
                no way to see it. This key is always on the top row, carries
                its own count and value, lights blue while any are waiting,
                and opens the Ticket Vault in one tap. */}
                <button
                  type="button"
                  className={`${styles.ticketKey} ${heldTicketCount > 0 ? 'active' : ''}`}
                  aria-pressed={tab === 'tickets'}
                  aria-label={
                    heldTicketCount > 0
                      ? `Tickets: ${heldTicketCount.toLocaleString()} Ready`
                      : 'Tickets: None Waiting'
                  }
                  onClick={() => {
                    setTab('tickets');
                    requestAnimationFrame(() =>
                      document
                        .getElementById('cashier-panel-tickets')
                        ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
                    );
                  }}
                >
                  <CashierVaultIcon kind="tickets" />
                  <span className={styles.ticketKeyLabel}>Tickets</span>
                  <span className={styles.ticketKeyCount}>
                    {heldTicketCount > 0 ? (
                      <>
                        {heldTicketCount.toLocaleString()}
                        <span className="sr-only"> Ready</span>
                      </>
                    ) : (
                      <>
                        <span className="sr-only">None Waiting</span>0
                      </>
                    )}
                  </span>
                </button>
              </div>
            )}
            <div className={`arena-switch ${styles.transferKeys}`}>
              {roleResolved && myRole !== 'player' && (
                <button
                  type="button"
                  aria-pressed={tab === 'trade'}
                  onClick={() => setTab('trade')}
                >
                  Players
                </button>
              )}
              <button
                type="button"
                aria-pressed={tab === 'record'}
                aria-label="Transaction History"
                onClick={() => {
                  if (tab === 'record') setWalletsFirst(true);
                  setTab(tab === 'record' ? 'wallets' : 'record');
                }}
              >
                Transaction History
              </button>
              <button
                type="button"
                aria-label={`Requests, Tickets And Tools${pendingCount > 0 ? ` (${pendingCount.toLocaleString()})` : ''}`}
                aria-expanded={cashierToolsOpen}
                aria-controls="cashier-action-tabs"
                onClick={() => setCashierToolsOpen((open) => !open)}
              >
                Tools {pendingCount > 0 ? ` (${pendingCount.toLocaleString()})` : ''}
                <TransferGlyph icon="down" />
              </button>
            </div>
          </div>
          <PromoChipRulesLink club={clubParam} />
          {roleResolved &&
            clubUuid &&
            cashierToolsOpen &&
            (isClubStaffRole(myRole) || isAgentRole(myRole) || tableId) && (
              <div className={styles.walletTools}>
                {(isClubStaffRole(myRole) || isAgentRole(myRole)) && (
                  <>
                    <button
                      type="button"
                      className={styles.footerBtn}
                      onClick={() => navigate(`/clubs/${clubUuid}/disputes`)}
                    >
                      Disputes
                    </button>
                    <button
                      type="button"
                      className={styles.footerBtn}
                      onClick={() => navigate(`/clubs/${clubUuid}/financials`)}
                    >
                      Financials
                    </button>
                  </>
                )}
                {tableId && (
                  <>
                    <button
                      type="button"
                      className={styles.footerBtn}
                      onClick={() => navigate(`/table/${encodeURIComponent(tableId)}`)}
                    >
                      Go To Table To Buy In
                    </button>
                    {holdsPlayerWallet(myRole) && (
                      <button
                        type="button"
                        className={styles.footerBtn}
                        onClick={() => navigate(`/table/${encodeURIComponent(tableId)}`)}
                      >
                        Go To Table To Cash Out
                      </button>
                    )}
                  </>
                )}
              </div>
            )}
          {/* Entity picker */}
          {pickerOpen && (
            <div
              ref={pickerRef}
              id="cashier-club-picker-region"
              className={`arena-case ${styles.picker}`}
              role="region"
              tabIndex={-1}
              aria-label="Club Cashier Switcher"
              onKeyDown={(event) => {
                if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
                const options = Array.from(
                  pickerRef.current?.querySelectorAll<HTMLElement>('[role="option"]') || []
                );
                if (!options.length) return;
                event.preventDefault();
                const activeIndex = Math.max(
                  0,
                  options.indexOf(document.activeElement as HTMLElement)
                );
                const nextIndex =
                  event.key === 'Home'
                    ? 0
                    : event.key === 'End'
                      ? options.length - 1
                      : event.key === 'ArrowDown'
                        ? (activeIndex + 1) % options.length
                        : (activeIndex - 1 + options.length) % options.length;
                options[nextIndex]?.focus();
              }}
            >
              <div className={styles.pickerLabel}>Open Cashier For</div>
              {membershipsLoading && (
                <div className={styles.pickerStatus}>Loading Club Cashiers...</div>
              )}
              {!membershipsLoading && membershipsError && (
                <div className={styles.pickerStatus} role="alert">
                  {membershipsError}{' '}
                  <button
                    type="button"
                    className={styles.retryBtn}
                    onClick={() => setMembershipsReload((value) => value + 1)}
                  >
                    Retry
                  </button>
                </div>
              )}
              {clubPickerListboxId && (
                <div id={clubPickerListboxId} role="listbox" aria-label="Club Cashiers">
                  {memberships.map((m) => (
                    <button
                      key={m.clubUuid}
                      className={`${styles.pickerRow} ${m.clubUuid === clubUuid ? styles.pickerRowActive : ''}`}
                      role="option"
                      aria-selected={m.clubUuid === clubUuid}
                      onClick={() => {
                        setPickerOpen(false);
                        rememberLastClub(m.clubUuid);
                        if (m.entityType === 'union') {
                          navigate(
                            `/unions/${m.slug || unionRouteRef(m.clubUuid)}/operations?tab=wallet`
                          );
                        } else if (m.clubUuid !== clubUuid) {
                          navigate({
                            pathname: `/clubs/${m.clubCode ?? m.clubUuid}/cashier`,
                          });
                        } else {
                          entityButtonRef.current?.focus();
                        }
                      }}
                    >
                      {m.logoUrl ? (
                        <img src={m.logoUrl} alt="" className={styles.entityLogo} />
                      ) : null}
                      <span className={styles.pickerName}>{titleCase(m.name)}</span>
                      <span className={styles.pickerBalance}>
                        {m.entityType === 'union'
                          ? 'Union Wallets'
                          : `${formatWalletChips(m.chipBalance)} Chips`}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Tabs */}
          <nav
            id="cashier-action-tabs"
            hidden={!cashierToolsOpen}
            className={styles.tabs}
            role="tablist"
            aria-label="Cashier Actions"
            aria-busy={!roleResolved}
            onKeyDown={(event) => {
              if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
              event.preventDefault();
              const buttons = Array.from(
                event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')
              );
              const focusedIndex = buttons.indexOf(document.activeElement as HTMLButtonElement);
              const stateIndex = Math.max(
                0,
                visibleTabs.findIndex(([key]) => key === tab)
              );
              const index = focusedIndex >= 0 ? focusedIndex : stateIndex;
              const nextIndex =
                event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? buttons.length - 1
                    : event.key === 'ArrowRight'
                      ? (index + 1) % buttons.length
                      : (index - 1 + buttons.length) % buttons.length;
              const next = visibleTabs[nextIndex]?.[0];
              if (!next) return;

              setTab(next);
              buttons[nextIndex]?.focus();
            }}
          >
            {visibleTabs.map(([key, label]) => (
              <button
                key={key}
                id={`cashier-tab-${key}`}
                role="tab"
                className={`${styles.tab} ${tab === key ? styles.tabActive : ''}`}
                aria-selected={tab === key}
                aria-controls={tab === key ? `cashier-panel-${key}` : undefined}
                tabIndex={tab === key || (tab === 'wallets' && key === visibleTabs[0][0]) ? 0 : -1}
                onClick={() => {
                  setTab(key);
                }}
              >
                {label}
                {/* A player who has asked their agent for chips is a player who is
                  not at a table. loadRequests only runs when this tab is opened,
                  so an owner sitting on Trade had no indication that anyone was
                  waiting. One head-only count turns a tab nobody opens into a
                  queue that pulls itself. Dan 2026-08-25. */}
                {key === 'request' && pendingCount > 0 ? (
                  <span className={styles.tabBadge}>{pendingCount.toLocaleString()}</span>
                ) : null}
                {/* A ticket in hand is chips waiting to be redeemed. Same pull
                  as the request badge: the tab must advertise the work. */}
                {key === 'tickets' && heldTicketCount > 0 ? (
                  <span className={styles.tabBadge}>{heldTicketCount.toLocaleString()}</span>
                ) : null}
              </button>
            ))}
          </nav>

          <CashierPendingOperations
            key={`${user?.id}:${clubUuid}`}
            userId={user?.id}
            clubId={clubUuid}
          />

          {batchReceipt && (
            <section
              className={`arena-case ${styles.sectionShell}`}
              aria-label="Batch Transfer Receipt"
              aria-live="polite"
            >
              <h2>Batch Transfer Receipt</h2>
              <p>
                Confirmed Total:{' '}
                {exactChipFigure(
                  sumChips(
                    batchReceipt.rows
                      .filter((row) => row.outcome === 'Confirmed')
                      .map((row) => row.amount)
                  )
                )}{' '}
                Chips
              </p>
              <p>
                {batchReceipt.rows.filter((row) => row.outcome === 'Confirmed').length} Confirmed ·{' '}
                {batchReceipt.rows.filter((row) => row.outcome === 'Refused').length} Refused ·{' '}
                {
                  batchReceipt.rows.filter((row) => row.outcome === 'Outcome Needs Verification')
                    .length
                }{' '}
                Pending Verification ·{' '}
                {batchReceipt.rows.filter((row) => row.outcome === 'Not Submitted').length} Not
                Submitted
                {batchReceipt.rows.some((row) => row.outcome === 'Receipt Unavailable') &&
                  ` · ${batchReceipt.rows.filter((row) => row.outcome === 'Receipt Unavailable').length} Receipt Unavailable`}
              </p>
              <div className={styles.batchReceiptList}>
                {batchReceipt.rows.map((row) => (
                  <div className={styles.batchReceiptRow} key={row.userId}>
                    <strong>{row.name}</strong>
                    <span>
                      {exactChipFigure(row.amount)} Chips · {row.destination}
                    </span>
                    <span>{row.outcome}</span>
                    <span>Reference: {row.reference}</span>
                    {row.outcome === 'Confirmed' &&
                      (cashierLedgerUuid(row.transactionId) || row.ticketKey) && (
                        <button
                          type="button"
                          className={styles.historyLink}
                          aria-label={`View In Transaction History For ${row.name}`}
                          onClick={() => void openBatchHistory(row)}
                          disabled={receiptHistoryLoading || !isOnline}
                        >
                          View In Transaction History
                        </button>
                      )}
                  </div>
                ))}
              </div>
              <button
                type="button"
                className={styles.footerBtn}
                onClick={async () => {
                  const copied = await copyCashierText(
                    cashierBatchReceiptText(
                      batchReceipt.rows,
                      batchReceipt.batchId,
                      currentClub?.name || 'Club Cashier'
                    )
                  );
                  if (copied) toast?.success?.('Batch Receipt Copied');
                  else toast?.error?.('Batch Receipt Could Not Be Copied');
                }}
              >
                Copy Batch Receipt
              </button>
              {!pendingRecovery &&
                batchReceipt.rows.some((row) => row.outcome === 'Refused') &&
                !batchReceipt.rows.some((row) => row.outcome === 'Outcome Needs Verification') &&
                !(
                  batchReceipt.kind === 'ticket' &&
                  ((batchReceipt.source === 'promo_wallet' && !canSendPromoTicket(myRole)) ||
                    !!batchReceipt.tournamentId)
                ) && (
                  <button
                    type="button"
                    className={styles.footerBtn}
                    onClick={reviewRefusedTransfers}
                    disabled={!isOnline || busy || loading || !roleResolved || !!loadError}
                  >
                    Review Refused Recipients
                  </button>
                )}
              {batchReceipt.rows.some((row) => row.outcome === 'Outcome Needs Verification') && (
                <p>Verify Pending Outcomes Before Resuming This Transfer.</p>
              )}
            </section>
          )}

          {tab === 'trade' && (
            <section
              id="cashier-panel-trade"
              className={`arena-case ${styles.sectionShell} ${styles.transfers}`}
              role={cashierToolsOpen ? 'tabpanel' : 'region'}
              aria-labelledby={cashierToolsOpen ? 'cashier-tab-trade' : 'trade-workspace-title'}
              tabIndex={0}
            >
              <div className={styles.sectionHeading}>
                <div>
                  <span className={styles.sectionEyebrow}>Distribution Desk</span>
                  <h2 className={styles.sectionTitle} id="trade-workspace-title">
                    Players
                  </h2>
                </div>
                {!loading && !isHydrating && !loadError && (
                  <small>{downline.length.toLocaleString()} Members</small>
                )}
              </div>
              {/* Dan 2026-12-11: "FOR 'TRANSACTION HISTORY' 'TRANSFER BETWEEN MY
                WALLETS' MAKE THOSE LOOK LIKE ACTUAL BUTTONS, AND NOT JUST
                CLICKABLE TEXT". Both were lit words on the glass; they are now
                one row of raised steel keys beneath the Players list. Transaction
                History still replaces the old "Available - Selected" count
                (Dan 2026-10-24); the count lives in the dock below. */}
              <div className={styles.workspaceKeys}>
                <button
                  type="button"
                  className={styles.workspaceKey}
                  aria-label="View Transaction History"
                  onClick={() => setTab('record')}
                >
                  Transaction History
                </button>
                {canHoldAgentWallet(myRole) && holdsPlayerWallet(myRole) && (
                  <button
                    type="button"
                    className={styles.workspaceKey}
                    disabled={
                      busy ||
                      loading ||
                      !roleResolved ||
                      !downline.some((row) => row.userId === user?.id)
                    }
                    onClick={(event) => {
                      const own = downline.find((row) => row.userId === user?.id);
                      if (!own) return;
                      dialogTriggerRef.current = event.currentTarget;
                      ++receiptReview.current;
                      setSearch(own.name);
                      setMineOnly(false);
                      setRoleFilter('all');
                      setSelected(new Set([own.userId]));
                      setAmount('');
                      setRecipientAmounts({});
                      setRecipientWallets({});
                      sendOpening.current += 1;
                      setSendSource('agent_wallet');
                      setTransferFailures([]);
                      setAmountModal('send');
                    }}
                  >
                    Transfer Between My Wallets
                  </button>
                )}
              </div>
              {/* Balance strip */}
              <div className={styles.strip}>
                <div className={styles.stripCell}>
                  <span className={styles.stripLabel}>Club Chips</span>
                  <span className={styles.stripValue}>
                    {myBalance === null ? '--' : formatWalletChips(myBalance)}
                  </span>
                </div>
                <div className={styles.stripCell}>
                  <span className={styles.stripLabel}>Downline Holdings</span>
                  <span className={styles.stripValue}>
                    {rosterComplete ? formatWalletChips(agencyBalance) : '--'}
                  </span>
                </div>
                {/* THE ACCOUNT THIS PAGE SPENDS (Dan 2026-08-25).
                Send Out debits agents.agent_wallet_balance for every role, so
                this cell shows THAT figure rather than the club treasury - an
                owner with a large bank and an unfunded float could otherwise
                read a number this action cannot reach. The "+" opens the Club
                Bank Cashier, which is where a float is funded from, and only
                for the four roles that may stand at it. */}
                <div className={styles.stripCell}>
                  <span className={styles.stripLabel}>Agent Wallet</span>
                  <span className={styles.stripValue}>
                    {agentWallet === null ? '--' : formatWalletChips(agentWallet)}
                    {canSeeClubBank(myRole) && (
                      <button
                        className={styles.plusBtn}
                        disabled={!isOnline}
                        aria-label="Open The Club Bank Cashier"
                        title="Club Bank Cashier - Fund Agent Wallets And View The Ledger"
                        onClick={() => setActiveCashier('club_bank')}
                      >
                        Fund
                      </button>
                    )}
                  </span>
                </div>
              </div>

              {/* Search and count stay together as the directory scrolls. */}
              <div className={styles.finder} role="search" aria-label="Player Directory">
                <div className={styles.searchRow}>
                  <label className={styles.searchLabel} htmlFor="cashier-member-search">
                    Search The Roster
                  </label>
                  <TransferGlyph icon="search" />
                  <input
                    id="cashier-member-search"
                    ref={rosterSearchRef}
                    type="search"
                    autoComplete="off"
                    spellCheck={false}
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape' && search) {
                        e.preventDefault();
                        e.stopPropagation();
                        setSearch('');
                      }
                    }}
                    placeholder="Search Name Or ID Number"
                    enterKeyHint="search"
                    aria-label={`Search ${downline.length} Member${downline.length === 1 ? '' : 's'}`}
                  />
                  {!search && <kbd aria-hidden="true">/</kbd>}
                  {search && (
                    <button
                      type="button"
                      className={styles.searchClear}
                      onClick={() => {
                        setSearch('');
                        rosterSearchRef.current?.focus();
                      }}
                    >
                      <span className="sr-only">Clear Search</span>
                      <TransferGlyph icon="clear" />
                    </button>
                  )}
                </div>
                <div className={styles.finderMeta}>
                  <span
                    className={styles.memberCount}
                    role="status"
                    aria-live="polite"
                    aria-atomic="true"
                  >
                    {loading || isHydrating ? (
                      'Loading Players'
                    ) : loadError ? (
                      'Roster Unavailable'
                    ) : (
                      <>
                        {list.length.toLocaleString()} {list.length === 1 ? 'Match' : 'Matches'}
                        {!rosterComplete && ' · Partial List'}
                      </>
                    )}
                  </span>
                  {!cashierToolsOpen && (
                    <button
                      type="button"
                      className={styles.filtersKey}
                      aria-expanded={rosterFiltersOpen}
                      aria-controls="cashier-roster-sorts"
                      onClick={() => {
                        if (!rosterFiltersOpen) {
                          document
                            .getElementById('cashier-roster-sorts')
                            ?.parentElement?.scrollIntoView?.({ block: 'start' });
                        }
                        setRosterFiltersOpen((open) => !open);
                      }}
                    >
                      <TransferGlyph icon="filter" /> Filters
                    </button>
                  )}
                </div>
              </div>
              <div
                id="cashier-roster-sorts"
                className={styles.resultsBar}
                hidden={!rosterFiltersOpen && !cashierToolsOpen}
              >
                <div className={styles.walletSorts} role="group" aria-label="Sort The Roster">
                  {(
                    [
                      ['agent_wallet', 'Agent Wallet'],
                      ['player_wallet', 'Player Wallet'],
                    ] as const
                  ).map(([by, label]) => {
                    const active = rosterSort.by === by ? rosterSort.dir : null;
                    return (
                      <button
                        key={by}
                        type="button"
                        className={`${styles.walletSortBtn} ${active ? styles.walletSortActive : ''}`}
                        aria-pressed={active !== null}
                        aria-label={`Sort By ${label} ${
                          active === 'desc' ? 'Low To High' : 'High To Low'
                        }`}
                        title={
                          active === 'desc'
                            ? `${label}: High To Low. Tap For Low To High`
                            : active === 'asc'
                              ? `${label}: Low To High. Tap For High To Low`
                              : `Sort By ${label}, High To Low`
                        }
                        onClick={() => setRosterSort((s) => nextCashierRosterSort(s, by))}
                      >
                        <span className={styles.walletSortFull}>{label}</span>
                        <span className={styles.walletSortShort} aria-hidden="true">
                          {label.split(' ')[0]}
                        </span>
                        <span className={styles.walletSortArrow} aria-hidden="true">
                          {active === 'asc' ? '\u25B2' : '\u25BC'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className={styles.filterRow}>
                <label className={styles.roleFilter}>
                  <span className="sr-only">Role</span>
                  <select
                    aria-label="Filter Roster By Role"
                    value={activeRoleFilter}
                    onChange={(event) => setRoleFilter(event.target.value)}
                  >
                    <option value="all">All Roles</option>
                    {[
                      ...rosterRoles,
                      // Still loading: name the saved filter instead of reading All Roles.
                      ...(activeRoleFilter === 'all' || rosterRoles.includes(activeRoleFilter)
                        ? []
                        : [activeRoleFilter]),
                    ].map((role) => (
                      <option key={role} value={role}>
                        {titleCase(roleLabel(role as ClubRole))}
                      </option>
                    ))}
                  </select>
                </label>
                {(mineOnly || activeRoleFilter !== 'all') && (
                  <button
                    type="button"
                    className={styles.searchClear}
                    onClick={() => {
                      setSearch('');
                      setMineOnly(false);
                      setRoleFilter('all');
                      rosterSearchRef.current?.focus();
                    }}
                  >
                    Clear Filters
                  </button>
                )}
                <label className={styles.groupToggle}>
                  <input
                    type="checkbox"
                    checked={mineOnly}
                    className="sc-check__box"
                    onChange={(e) => setMineOnly(e.target.checked)}
                    disabled={mineCount === 0}
                  />
                  {/* The count AND what they hold. The total used to live in the
                  balance strip, which now shows the account this page spends;
                  it is the number that decides whether a claim is worth making,
                  so it stays beside the filter that isolates those players. */}
                  Assigned To Me{' '}
                  <span className="sr-only">
                    ({rosterComplete ? mineCount.toLocaleString() : '--'} &middot;{' '}
                    {rosterComplete ? formatWalletChips(mineTotal) : '--'})
                  </span>
                </label>
                <label className={styles.groupToggle}>
                  <input
                    type="checkbox"
                    checked={groupByRole}
                    className="sc-check__box"
                    onChange={(e) => setGroupByRole(e.target.checked)}
                  />
                  Group By Role
                </label>
                {(rosterFiltersOpen || cashierToolsOpen || mineOnly) && (
                  <span className={styles.assignmentTotal}>
                    {rosterComplete ? mineCount.toLocaleString() : '--'} Assigned To Me ·{' '}
                    {rosterComplete ? formatWalletChips(mineTotal) : '--'} Held
                  </span>
                )}
                {rosterSort.by !== 'last_transaction' && (
                  <button
                    type="button"
                    className={styles.sortBtn}
                    onClick={() => setRosterSort(DEFAULT_CASHIER_ROSTER_SORT)}
                  >
                    Sort By Last Transaction
                  </button>
                )}
              </div>

              {cardClub && (
                <PlayerLiveKeys
                  counts={deskLiveCounts}
                  active={activeLiveFilter}
                  onToggle={setDeskLiveFilter}
                />
              )}
              {cardClub && cardSeats.seats.length > 0 && (
                <LiveNowStrip
                  key={cardClub}
                  seats={cardSeats.seats}
                  onWatch={watchRecipient}
                  scope={myRole === 'owner' ? 'club' : 'downline'}
                />
              )}
              {/* Downline list. Busy until its rows stand where they will stay. */}
              <div className={styles.list} aria-busy={list.length > 0 && !rosterOrderFinal}>
                {/* isHydrating too: before it was read, a hard refresh briefly ran
                the whole not-found / empty-club branch below while auth was
                still settling and `user` was null. */}
                {(loading || isHydrating) && <div className={styles.empty}>Loading Members...</div>}
                {!loading && rosterLoadingMore && (
                  <div className={styles.empty} role="status" aria-live="polite">
                    {downline.length.toLocaleString()} Members Ready. Loading The Rest...
                  </div>
                )}
                {!loading && rosterWarning && (
                  <div className={styles.empty} role="alert">
                    {rosterWarning}{' '}
                    <button
                      type="button"
                      className={styles.retryBtn}
                      onClick={() => void loadClub()}
                    >
                      Retry Full Roster
                    </button>
                  </div>
                )}
                {!loading &&
                  !isHydrating &&
                  !loadError &&
                  !clubResolveFailed &&
                  list.length === 0 && (
                    <div className={styles.empty}>
                      {activeLiveFilter || activeRoleFilter !== 'all'
                        ? 'No Members Match These Filters.'
                        : mineOnly
                          ? 'No Players Are Assigned To You In This Club.'
                          : search.trim()
                            ? 'No Members Match That Search.'
                            : 'No Members In Your Downline Yet.'}
                    </div>
                  )}
                {/*
              Gated on !loading. These rows used to stay on screen, clickable,
              with the footer buttons live, while a different club was loading -
              so a player could be selected from the club you just left and the
              transfer submitted against the club you had switched to.
            */}
                {!loading &&
                  !loadError &&
                  list.slice(0, visibleCount).map((r) => {
                    /* ONE TAP SELECTS, TWO TAPS OPEN (Dan 2026-10-15): "ONE
                       CLICK ANYWHERE PLACES A CHECK MARK ON THE PLAYER
                       (INCLUDING OWNERS) ... DOUBLE CLICK OR DOUBLE TAP OPENS
                       THE PLAYER MANAGEMENT PAGE". A second tap on the same
                       row inside 350 ms undoes the first tap's toggle and
                       opens the record, so a double tap never leaves a stray
                       check behind. Measured by our own clock, because a
                       touch double tap does not reliably fire dblclick. Your
                       own row is selectable when the Club Bank can pay you. */
                    const selectable =
                      !r.isSelf || selfCanFundPlayerWallet || canHoldAgentWallet(myRole);
                    const playerValue = holdsPlayerWallet(r.role)
                      ? formatWalletChips(r.chipBalanceText ?? r.chipBalance)
                      : null;
                    const agentChips = rosterWalletBalances[r.userId]?.agent_wallet;
                    const agentValue = !canHoldAgentWallet(r.role)
                      ? null
                      : agentChips === undefined
                        ? 'Unavailable'
                        : formatWalletChips(agentChips);
                    const wideBalance =
                      (agentValue?.length ?? 0) > 8 || (playerValue?.length ?? 0) > 8;
                    const pickable = selectable && !busy && rosterOrderFinal;
                    const week = cardWeek.get(r.userId);
                    const today = cardToday.get(r.userId);
                    const hasResults =
                      playerValue !== null && !!week && !!today && week.fees !== undefined;
                    const table = cardClub && cardSeats.byUser.get(r.userId)?.[0];
                    const reported = cardClub ? cardLocations.get(r.userId) : undefined;
                    const where =
                      !table && reported?.online && cardPresence.get(r.userId)
                        ? reported
                        : undefined;
                    /* Online with no page on record: the strip says so. */
                    const unreported = pageNotReported({
                      locationsShown: !!cardClub && cardLocationsShown,
                      wholeClub: readsWholeClubLocations(myRole),
                      seated: !!table,
                      online: cardPresence.get(r.userId) === true,
                      location: reported,
                    });
                    /* Player Management's tags and multi-table roll-up, above
                       the strip (src/components/club/PlayerLiveExtras.tsx). */
                    const flags = attentionFromKey(deskFlags.get(r.userId));
                    const rollup = cardClub
                      ? cashRollup(cardSeats.byUser.get(r.userId) ?? NO_CARD_SEATS)
                      : null;
                    const liveStrip = table ? (
                      <PlayerTableButton
                        table={table}
                        onWatch={() => void watchRecipient(table, r)}
                      />
                    ) : where ? (
                      /* A watcher is not seated at the table, so the door
                             is asked about the table alone. */
                      <PlayerLocationStrip
                        location={where}
                        onWatch={
                          where.tableId
                            ? () =>
                                void watchRecipient(
                                  { table_id: where.tableId as string, tournament_id: null },
                                  { userId: '', name: '' },
                                  WATCH_CLOSED_MESSAGE
                                )
                            : undefined
                        }
                      />
                    ) : unreported ? (
                      <PlayerLocationStrip />
                    ) : null;
                    const isSelected = selected.has(r.userId);
                    const toggle = () =>
                      setSelected((previous) => {
                        const next = new Set(previous);
                        if (next.has(r.userId)) next.delete(r.userId);
                        else next.add(r.userId);
                        return next;
                      });
                    const openRecord = () => navigate(`/clubs/${clubParam}/members/${r.userId}`);
                    const onRowTap = () => {
                      const now = performance.now();
                      const last = lastRowTapRef.current;
                      if (last && last.userId === r.userId && now - last.at < 350) {
                        lastRowTapRef.current = null;
                        if (last.picked && pickable) toggle();
                        openRecord();
                        return;
                      }
                      lastRowTapRef.current = { userId: r.userId, at: now, picked: pickable };
                      if (pickable) toggle();
                    };
                    return (
                      <div
                        key={r.userId}
                        className={`${styles.row} ${styles.transferRow} ${r.isSelf ? styles.rowSelf : ''} ${selectable ? styles.selectableRow : ''} ${isSelected ? styles.rowSelected : ''}`}
                        data-player-card=""
                        data-club-level={clubLevel(r.role)}
                        onClick={onRowTap}
                        title={
                          r.isSelf && !selfCanFundPlayerWallet && !canHoldAgentWallet(myRole)
                            ? 'This Is You. Chips Cannot Be Sent To Yourself.'
                            : undefined
                        }
                      >
                        <label
                          className={styles.recipientPicker}
                          onClick={(event) => event.stopPropagation()}
                        >
                          <input
                            type="checkbox"
                            className={styles.batchPicker}
                            aria-label={`Include ${r.name}`}
                            checked={isSelected}
                            disabled={!pickable}
                            onClick={(event) => event.stopPropagation()}
                            onChange={() => {
                              if (pickable) toggle();
                            }}
                          />
                        </label>
                        {/* The record stays a real link for the keyboard and
                            for assistive technology (Enter opens it). A tap is
                            the row's: one selects, two open. */}
                        <Link
                          className={styles.rowInfo}
                          to={`/clubs/${clubParam}/members/${r.userId}`}
                          aria-label={`Manage ${r.name}`}
                          onClick={(event) => {
                            if (event.detail === 0) {
                              // A keyboard activation: open the record.
                              event.stopPropagation();
                              return;
                            }
                            event.preventDefault();
                          }}
                        >
                          <img
                            src={getAvatarWithFallback(r.avatarUrl, r.userId, r.name || '?', 124)}
                            alt=""
                            className={styles.avatar}
                            onError={handleAvatarImageError}
                          />
                          <span className={styles.rowName} data-long-name={r.name.length > 10}>
                            {r.name}
                            {!table && cardClub && cardPresence.get(r.userId) && (
                              <span className="player-card-online">Online</span>
                            )}
                            {r.isSelf ? <span className={styles.rowYou}>You</span> : null}
                          </span>
                          <span className="player-card-role">
                            {titleCase(roleLabel(r.role as ClubRole))}
                          </span>
                          <span className={`${styles.rowSub} ${styles.simpleId}`}>
                            {r.playerNumber ? `ID: ${r.playerNumber}` : 'ID Unavailable'}
                          </span>
                          {pendingCashouts.playerIds.has(r.userId) && (
                            <span className={styles.rowCashoutRequested}>Cash Out Requested</span>
                          )}
                          {cashierToolsOpen && r.username && (
                            <span className={styles.rowSub}>@{r.username}</span>
                          )}
                        </Link>
                        {flags.length > 0 || rollup ? (
                          <span className="member-live-stack">
                            <PlayerAttentionTags flags={flags} />
                            {rollup && <PlayerCashRollup rollup={rollup} />}
                            {liveStrip}
                          </span>
                        ) : (
                          liveStrip
                        )}
                        {cardClub && !r.isSelf ? (
                          <PlayerMessageButton
                            onMessage={openMessage}
                            viewerId={user?.id}
                            playerId={r.userId}
                            name={r.name}
                          />
                        ) : null}
                        <span
                          className={styles.rosterWallet}
                          data-wide={wideBalance}
                          data-results={hasResults}
                        >
                          {playerValue !== null && (
                            <span className={styles.rosterBalanceLine}>
                              <span className={styles.rowSub}>Player Wallet</span>
                              <strong className={styles.rowBalance}>{playerValue}</strong>
                            </span>
                          )}
                          {hasResults && (
                            <>
                              <span className={styles.rosterBalanceLine}>
                                <span className={styles.rowSub}>Fees This Week</span>
                                <strong className={styles.rowBalance}>
                                  {feeFigure(week.fees_text ?? week.fees!)}
                                </strong>
                              </span>
                              {(
                                [
                                  ['Today W/L', today],
                                  ['Week W/L', week],
                                ] as const
                              ).map(([label, figure]) => (
                                <span className={styles.rosterBalanceLine} key={label}>
                                  <span className={styles.rowSub}>{label}</span>
                                  <strong
                                    className={styles.rowBalance}
                                    data-sign={Math.sign(figure.net ?? 0)}
                                  >
                                    {figure.net === null
                                      ? 'Unavailable'
                                      : winLossChips(figure.net_text ?? figure.net)}
                                  </strong>
                                </span>
                              ))}
                            </>
                          )}
                          {agentValue !== null && (
                            <span className={styles.rosterBalanceLine} data-agent-wallet="">
                              <span className={styles.rowSub}>Agent Wallet</span>
                              <strong className={styles.rowBalance}>{agentValue}</strong>
                            </span>
                          )}
                        </span>
                        {clubUuid && ticketInventory.scope.clubId && (
                          <CashierRecipientTickets
                            key={JSON.stringify([clubUuid, user?.id, r.userId])}
                            clubId={clubUuid}
                            id={r.userId}
                            name={r.name}
                            inventory={ticketInventory}
                          />
                        )}
                      </div>
                    );
                  })}
                {!loading && !loadError && visibleCount < list.length && (
                  <button
                    className={styles.classicLink}
                    style={{ marginBottom: '1rem' }}
                    onClick={() => setVisibleCount((c) => c + 25)}
                  >
                    Load More ({list.length - visibleCount} Hidden)
                  </button>
                )}
              </div>

              {/* THE SELECTION, VISIBLE AND REVERSIBLE (Dan 2026-08-25).
              Three things a user could not do. There was no undo for a
              selection - to deselect twelve players you tapped twelve rows,
              scrolling to find each. The count existed only inside the amount
              modal, so while scrolling a 588-row list you could not tell what
              you had picked up. And the total held by the selection is what
              decides whether a Claim Back is worth making. All three live in
              the thumb zone, which at 375px is where the hand already is. */}
              <div className={styles.dock}>
                <div className={`${styles.footer} ${styles.actionBar} ${dockStyles.bar}`}>
                  <div className={styles.selBar} role="status">
                    <span>
                      {selected.size === 1 && hiddenSelectionIds.length === 0 && selectedRows[0]
                        ? `${selectedRows[0].name} · ${formatWalletChips(pickedHeld)} Held`
                        : selected.size > 0
                          ? `${selected.size.toLocaleString()} Selected · ${
                              hiddenSelectionIds.length
                                ? `${hiddenSelectionIds.length.toLocaleString()} Hidden`
                                : `${formatWalletChips(pickedHeld)} Held`
                            }`
                          : 'Tap A Player To Select'}
                    </span>
                    {selected.size > 0 ? (
                      <button
                        type="button"
                        className={styles.selClear}
                        onClick={() => setSelected(new Set())}
                      >
                        Clear
                      </button>
                    ) : null}
                  </div>
                  {selected.size > 0 && (
                    <details className={dockStyles.review}>
                      <summary aria-label="Review Selection">Review</summary>
                      <div className={dockStyles.reviewPanel}>
                        <strong>Selected Players</strong>
                        <ul>
                          {selectedRows.map((row) => (
                            <li key={row.userId}>
                              <span>{row.name}</span>
                              <small>
                                {row.playerNumber ? `ID: ${row.playerNumber}` : 'ID Unavailable'}
                                {' · '}
                                {visibleRosterIds.has(row.userId)
                                  ? `${formatWalletChips(row.chipBalance)} Held`
                                  : 'Hidden By Filter'}
                              </small>
                            </li>
                          ))}
                        </ul>
                        {hiddenSelectionIds.length > 0 && (
                          <button
                            type="button"
                            className={styles.actionsLauncher}
                            onClick={() =>
                              setSelected(
                                (previous) =>
                                  new Set(
                                    Array.from(previous).filter((id) => visibleRosterIds.has(id))
                                  )
                              )
                            }
                          >
                            Remove Hidden Players
                          </button>
                        )}
                      </div>
                    </details>
                  )}
                  {selectionActionReason && selected.size > 0 && (
                    <div id="cashier-selection-lock" className={dockStyles.lockNote} role="status">
                      {selectionActionReason}
                    </div>
                  )}
                  <div
                    className={
                      selected.size > 0
                        ? `arena-switch ${styles.selectedActions} ${dockStyles.shortcuts}`
                        : undefined
                    }
                    role="group"
                    aria-label="Cashier Shortcuts"
                  >
                    {selected.size > 0 &&
                      (
                        [
                          ['send', 'Send Out'],
                          ['claim', 'Claim Back'],
                          ['ticket', 'Send Ticket'],
                        ] as const
                      ).map(([action, label]) => (
                        <button
                          key={action}
                          type="button"
                          className={`${styles.actionsLauncher} ${action === 'send' && !newTransferLocked ? 'active' : ''}`}
                          disabled={action === 'claim' ? selectionClaimLocked : newTransferLocked}
                          aria-describedby={
                            selectionActionReason ? 'cashier-selection-lock' : undefined
                          }
                          onClick={(event) => {
                            dialogTriggerRef.current = event.currentTarget;
                            chooseCashierAction(action);
                          }}
                        >
                          <TransferGlyph icon={action} />
                          {label}
                        </button>
                      ))}
                    <button
                      type="button"
                      className={styles.actionsLauncher}
                      aria-label={selected.size > 0 ? 'More Cashier Actions' : undefined}
                      aria-haspopup="dialog"
                      disabled={actionChooserLocked}
                      onClick={(event) => {
                        dialogTriggerRef.current = event.currentTarget;
                        setActionsOpen(true);
                      }}
                    >
                      {selected.size > 0 && <TransferGlyph icon="more" />}
                      {selected.size > 0 ? 'More' : 'Cashier Actions'}
                    </button>
                  </div>
                </div>
              </div>
            </section>
          )}

          {tab === 'record' && (
            <section
              ref={receiptHistoryPanel}
              id="cashier-panel-record"
              className={`arena-case ${styles.sectionShell} ${styles.historyPanel}`}
              role="tabpanel"
              aria-labelledby="cashier-tab-record"
              aria-busy={recordsLoading}
              tabIndex={0}
            >
              <div className={styles.sectionHeading}>
                <div>
                  <span className={styles.sectionEyebrow}>
                    {historyBook === 'club'
                      ? 'Club Chip Movements'
                      : historyBook === 'downline'
                        ? 'My Wallets And Downline'
                        : 'My Chip Movements'}
                  </span>
                  <h2 className={styles.sectionTitle} id="ledger-title">
                    Transaction History
                  </h2>
                </div>
                {/* The Simple view has no tab strip, so the way in (the
                heading of Players) is also the way back. A player has no
                Players desk to return to. */}
                {myRole !== 'player' ? (
                  <button
                    type="button"
                    className={styles.historyLink}
                    onClick={() => setTab('trade')}
                  >
                    Players
                  </button>
                ) : (
                  <span className={styles.sectionMeta}>Newest Entries First</span>
                )}
              </div>

              <details
                className="arena-ledger-tools"
                open={cashierToolsOpen || !!cashierLedgerUuid(recordQuery) || undefined}
              >
                <summary>Search And Filter History</summary>
                <form
                  className={styles.historySearchForm}
                  role="search"
                  onSubmit={(event) => {
                    event.preventDefault();
                    // Enter asks for this person's full book, not today's preview.
                    setHistorySearch(recordQuery.trim());
                    setHistoryRange('all');
                    setHistoryKind('all');
                    setRecordDirection('all');
                    setHistoryPerson(null);
                    setRecordsReload((value) => value + 1);
                  }}
                >
                  <input
                    className={styles.ledgerSearch}
                    type="search"
                    autoComplete="off"
                    spellCheck={false}
                    value={recordQuery}
                    onChange={(event) => setRecordQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape' && (recordQuery || historySearch)) {
                        event.preventDefault();
                        event.stopPropagation();
                        setRecordQuery('');
                        setHistorySearch('');
                      }
                    }}
                    placeholder="Name, Invoice Or ID"
                    title="Name, Invoice Number Or Transaction ID"
                    aria-label="Search Transaction History"
                  />
                  <button type="submit" className={styles.historySearchButton}>
                    Search
                  </button>
                </form>

                {(() => {
                  // Which books this viewer may choose between. A player has one.
                  const books: ReadonlyArray<readonly [HistoryBook, string]> = !roleResolved
                    ? []
                    : isClubStaffRole(myRole)
                      ? [
                          ['club', 'Club Transactions'],
                          ['mine', 'My Transactions'],
                        ]
                      : isAgentRole(myRole)
                        ? [
                            ['mine', 'My Transactions'],
                            ['downline', 'My Downline'],
                          ]
                        : [];
                  return books.length > 0 ? (
                    <div
                      className={styles.ledgerFilters}
                      role="group"
                      aria-label="Choose Which Transactions To Show"
                    >
                      {books.map(([scope, label]) => (
                        <button
                          key={scope}
                          type="button"
                          className={`${styles.ledgerFilter} ${historyBook === scope ? styles.ledgerFilterActive : ''}`}
                          aria-pressed={historyBook === scope}
                          aria-label={label}
                          onClick={() => {
                            if (scope === historyBook) return;
                            setHistoryPerson(null);
                            setHistoryScope(scope);
                          }}
                        >
                          {chipFace(label)}
                        </button>
                      ))}
                    </div>
                  ) : null;
                })()}

                <div className={styles.historyControls}>
                  <div className={styles.ledgerFilters} role="group" aria-label="Filter By Type">
                    {HISTORY_KINDS.map(([kind, label]) => (
                      <button
                        key={kind}
                        type="button"
                        className={`${styles.ledgerFilter} ${historyKind === kind ? styles.ledgerFilterActive : ''}`}
                        aria-pressed={historyKind === kind}
                        aria-label={label}
                        onClick={() => {
                          if (kind === historyKind) return;
                          setHistoryKind(kind);
                        }}
                      >
                        {chipFace(label)}
                      </button>
                    ))}
                  </div>
                  <div className={styles.ledgerFilters} role="group" aria-label="Filter By Date">
                    {HISTORY_RANGES.map(([range, label]) => (
                      <button
                        key={range}
                        type="button"
                        className={`${styles.ledgerFilter} ${historyRange === range ? styles.ledgerFilterActive : ''}`}
                        aria-pressed={historyRange === range}
                        aria-label={label}
                        onClick={() => {
                          if (range === historyRange) return;
                          setHistoryRange(range);
                        }}
                      >
                        {chipFace(label)}
                      </button>
                    ))}
                  </div>
                </div>

                {/* ONE PLAYER INSIDE MY DOWNLINE (Dan 2026-10-24): an agent can
              narrow his downline book to one of his players, with that
              player's own totals. The server refuses anyone outside it. */}
                {historyBook === 'downline' && downlinePeople.length > 0 ? (
                  <label className={styles.historyPerson}>
                    <span className="sc-label sc-ink--blue">Player</span>
                    <select
                      className={styles.historyPersonSelect}
                      value={activeHistoryPerson ?? ''}
                      onChange={(event) => setHistoryPerson(event.target.value || null)}
                      aria-label="Show One Player In My Downline"
                    >
                      <option value="">Whole Downline</option>
                      {activeHistoryPerson &&
                        !downlinePeople.some((person) => person.id === activeHistoryPerson) && (
                          <option value={activeHistoryPerson}>{historyPersonName}</option>
                        )}
                      {downlinePeople.map((person) => (
                        <option key={person.id} value={person.id}>
                          {person.name}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}

                {/* TRUE TOTALS from the server over the whole filtered book: one
              wallet, a downline as one group, or the whole club. Never the rows
              on screen, never a 0 that could not be read. */}
                {(() => {
                  const ready =
                    historyTotalsState === 'ready' &&
                    historyTotals?.filterKey === historySummaryKey &&
                    historyTotals;
                  if (historyBook === 'club') {
                    const club = ready && historyTotals.mode === 'club' ? historyTotals : null;
                    return (
                      <div
                        className={styles.ledgerSummary}
                        aria-label="Club Totals For These Filters"
                      >
                        <div className={styles.summaryCell}>
                          <span className={styles.summaryLabel}>Entries</span>
                          <strong className={styles.summaryValue}>
                            {club ? club.entries.toLocaleString() : '--'}
                          </strong>
                        </div>
                        <div className={styles.summaryCell}>
                          <span className={styles.summaryLabel}>Chips Moved</span>
                          <strong className={styles.summaryValue}>
                            {club ? fmt(club.volume) : '--'}
                          </strong>
                        </div>
                        <div className={styles.summaryCell}>
                          <span className={styles.summaryLabel}>Cash-Outs Paid</span>
                          <strong className={`${styles.summaryValue} ${styles.amtOut}`}>
                            {club ? fmt(club.cashoutsPaid) : '--'}
                          </strong>
                        </div>
                        {club && !club.complete ? (
                          <span className={styles.summaryNote} role="status">
                            Adding Up Earlier Days...
                          </span>
                        ) : null}
                      </div>
                    );
                  }
                  const wallet = ready && historyTotals.mode !== 'club' ? historyTotals : null;
                  const who = historyPersonName
                    ? 'Player'
                    : historyBook === 'downline'
                      ? 'Downline'
                      : 'My';
                  return (
                    <div
                      className={styles.ledgerSummary}
                      aria-label={
                        historyPersonName
                          ? `${historyPersonName} Totals For These Filters`
                          : historyBook === 'downline'
                            ? 'My Downline Totals For These Filters'
                            : 'My Wallet Totals For These Filters'
                      }
                    >
                      <div className={styles.summaryCell}>
                        <span className={styles.summaryLabel}>{who} In</span>
                        <strong className={`${styles.summaryValue} ${styles.amtIn}`}>
                          {wallet ? `+${fmt(wallet.incoming)}` : '--'}
                        </strong>
                      </div>
                      <div className={styles.summaryCell}>
                        <span className={styles.summaryLabel}>{who} Out</span>
                        <strong className={`${styles.summaryValue} ${styles.amtOut}`}>
                          {wallet
                            ? !totalIsZero(wallet.outgoing) && !totalIsNegative(wallet.outgoing)
                              ? `-${fmt(wallet.outgoing)}`
                              : fmt(0)
                            : '--'}
                        </strong>
                      </div>
                      <div className={styles.summaryCell}>
                        <span className={styles.summaryLabel}>{who} Net</span>
                        <strong
                          className={`${styles.summaryValue} ${
                            wallet
                              ? !totalIsNegative(wallet.net)
                                ? styles.amtIn
                                : styles.amtOut
                              : ''
                          }`}
                        >
                          {wallet
                            ? `${!totalIsNegative(wallet.net) ? '+' : '-'}${fmt(totalMagnitude(wallet.net))}`
                            : '--'}
                        </strong>
                      </div>
                    </div>
                  );
                })()}
                {historyTotalsState === 'unavailable' ? (
                  <div className={styles.empty} role="status">
                    Totals Could Not Be Read.{' '}
                    <button
                      type="button"
                      className={styles.retryBtn}
                      onClick={() => setRecordsReload((value) => value + 1)}
                    >
                      Retry
                    </button>
                  </div>
                ) : null}

                <div className={styles.ledgerToolbar}>
                  <div className={styles.ledgerFilters} aria-label="Filter Trade Direction">
                    {(['all', 'in', 'out'] as const).map((direction) => (
                      <button
                        key={direction}
                        type="button"
                        className={`${styles.ledgerFilter} ${recordDirection === direction ? styles.ledgerFilterActive : ''}`}
                        aria-pressed={recordDirection === direction}
                        aria-label={
                          direction === 'all'
                            ? 'All Transactions'
                            : direction === 'in'
                              ? 'Incoming'
                              : 'Outgoing'
                        }
                        onClick={() => setRecordDirection(direction)}
                      >
                        {direction === 'all' ? 'All' : direction === 'in' ? 'In' : 'Out'}
                      </button>
                    ))}
                  </div>
                </div>

                <p className={styles.historyCaption}>Newest First · Chip Movements Only</p>
              </details>
              <div className={styles.list}>
                {recordsLoading && !historyAuthorityUnverified && (
                  <div className={styles.empty}>Loading Transactions...</div>
                )}
                {/* History is read under the viewer's verified authority. While
                    that is unverified, say so with the club Retry, rather than
                    "No Transactions Recorded Yet." over a feed never asked. */}
                {!recordsError && historyAuthorityUnverified && (
                  <div className={styles.empty} role="alert">
                    {loadError}{' '}
                    <button
                      type="button"
                      className={styles.retryBtn}
                      onClick={() => void loadClub()}
                    >
                      Retry
                    </button>
                  </div>
                )}
                {!recordsLoading && recordsError && (
                  <div className={styles.empty} role="alert">
                    {recordsError}{' '}
                    <button
                      type="button"
                      className={styles.retryBtn}
                      onClick={() => setRecordsReload((value) => value + 1)}
                    >
                      Retry
                    </button>
                  </div>
                )}
                {!recordsLoading &&
                  !recordsError &&
                  !historyAuthorityUnverified &&
                  filteredRecords.length === 0 && (
                    <div className={styles.empty}>
                      {records.length === 0
                        ? historySearch
                          ? cashierLedgerUuid(historySearch)
                            ? 'That Transaction Is Unavailable In This History.'
                            : 'Nothing Matches That Name Or Invoice Number.'
                          : historyKind === 'all' && historyRange === 'all' && !activeHistoryPerson
                            ? 'No Transactions Recorded Yet.'
                            : 'No Transactions Match These Filters.'
                        : recordsHasMore
                          ? 'None In The Entries Loaded So Far. Load Older Entries To Keep Looking.'
                          : 'No Ledger Entries Match Those Filters.'}
                    </div>
                  )}
                {!recordsError &&
                  filteredRecords.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      className={`${styles.row} ${styles.receiptRow}`}
                      onClick={(event) => {
                        dialogTriggerRef.current = event.currentTarget;
                        setReceipt(r);
                      }}
                      aria-label={`Open Receipt For ${r.title ? r.title : `${r.direction === 'managed' ? 'Chip Movement' : r.direction === 'out' ? 'Payment To' : 'Payment From'} ${r.counterparty}`}, ${fmt(r.amountText ?? r.amount)} Chips`}
                    >
                      <div className={styles.rowInfo}>
                        <span className={styles.rowName}>
                          {r.title ? (
                            r.title
                          ) : (
                            <>
                              {r.direction === 'managed'
                                ? r.twoSided
                                  ? 'Transfer '
                                  : ''
                                : r.direction === 'out'
                                  ? 'To '
                                  : 'From '}
                              {r.counterparty}
                            </>
                          )}
                        </span>
                        <span className={styles.rowSub}>
                          {/* Dan 2026-11-13: one short line - where the chips
                          went (or the kind, when no wallet moved) and when.
                          The kind and full sentence stay on the receipt. A
                          cash-out request also says where it stands. */}
                          {r.type === 'cashout_request_escrow' &&
                          cashoutStatusLabel(r.requestStatus) ? (
                            <>
                              <span
                                className={
                                  cashoutStatusLabel(r.requestStatus) === 'Waiting'
                                    ? styles.waitTag
                                    : styles.statusTag
                                }
                              >
                                {cashoutStatusLabel(r.requestStatus) === 'Waiting'
                                  ? waitingFor(r.requestCreatedAt ?? r.createdAt)
                                  : cashoutStatusLabel(r.requestStatus)}
                              </span>{' '}
                              &middot;{' '}
                            </>
                          ) : null}
                          {r.route ?? txLabel(r.type)} &middot;{' '}
                          <span className={styles.rowTime}>
                            {new Date(r.createdAt).toLocaleString([], {
                              month: 'short',
                              day: 'numeric',
                              hour: 'numeric',
                              minute: '2-digit',
                            })}
                          </span>
                        </span>
                      </div>
                      <span
                        className={`${styles.rowBalance} ${r.sign === '+' ? styles.amtIn : r.sign === '-' ? styles.amtOut : ''}`}
                      >
                        {r.sign ?? ''}
                        {fmt(r.amountText ?? r.amount)}
                      </span>
                      <span className={styles.receiptCue}>Receipt</span>
                    </button>
                  ))}
                {!recordsLoading && !recordsError && recordsHasMore && (
                  <button
                    type="button"
                    className={styles.loadMore}
                    onClick={() => void loadOlderRecords()}
                    disabled={recordsLoadingMore}
                    aria-busy={recordsLoadingMore}
                  >
                    {recordsLoadingMore ? 'Loading Older Entries...' : 'Load 50 Older Entries'}
                  </button>
                )}
                <details className={styles.historyTools} open={cashierToolsOpen || undefined}>
                  <summary>Statement Tools</summary>
                  <button
                    type="button"
                    className={styles.classicLink}
                    onClick={() => navigate(`/clubs/${clubParam}/cashier/statements`)}
                  >
                    Full Statement
                  </button>
                  <button
                    type="button"
                    className={styles.classicLink}
                    disabled={historyExporting || !roleResolved || !isOnline}
                    aria-busy={historyExporting}
                    onClick={() => void exportHistory()}
                  >
                    {historyExporting ? 'Preparing Download...' : 'Download These Transactions'}
                  </button>
                </details>
              </div>
            </section>
          )}

          {tab === 'leaderboard' && (
            <section
              id="cashier-panel-leaderboard"
              className={`arena-case ${styles.sectionShell}`}
              role="tabpanel"
              aria-labelledby="cashier-tab-leaderboard"
              aria-busy={invoicesLoading}
              tabIndex={0}
            >
              <div className={styles.sectionHeading}>
                <div>
                  <span className={styles.sectionEyebrow}>Weekly Close</span>
                  <h2 className={styles.sectionTitle} id="settlement-title">
                    Settlement Record
                  </h2>
                </div>
                <span className={styles.sectionMeta}>
                  Latest Up To {CLUB_WEEKLY_STATEMENT_LIMIT} Weekly Statements
                </span>
              </div>
              <div className={styles.list}>
                {invoicesLoading && (
                  <div className={styles.empty}>Loading Settlement Records...</div>
                )}
                {!invoicesLoading && weeklyStatementsUnavailable && (
                  <div className={styles.empty} role="alert">
                    {weeklyStatementsUnavailable}{' '}
                    <button
                      type="button"
                      className={styles.retryBtn}
                      onClick={() => setInvoicesReload((n) => n + 1)}
                    >
                      Retry
                    </button>
                  </div>
                )}
                {!invoicesLoading &&
                  !weeklyStatementsUnavailable &&
                  visibleInvoices.length === 0 && (
                    <div className={styles.empty}>
                      No Settlement Records Yet. They Appear Here After The First Weekly Close.
                    </div>
                  )}
                {!invoicesLoading &&
                  !weeklyStatementsUnavailable &&
                  visibleInvoices.map((iv) => (
                    <div key={iv.id} className={styles.row}>
                      <div className={styles.rowInfo}>
                        <span className={styles.rowName}>Club Weekly Accounting</span>
                        <span className={styles.rowSub}>
                          {new Date(iv.createdAt).toLocaleDateString([], {
                            month: 'short',
                            day: 'numeric',
                            year: 'numeric',
                          })}{' '}
                          &middot; Weekly Summary
                        </span>
                      </div>
                      <span className={styles.rowSub}>
                        Rake Funding {formatWeeklyChipsForDisplay(iv.rakeFunding)}
                        <br />
                        Paid By Club {formatWeeklyChipsForDisplay(iv.paidByClub)}
                      </span>
                      <span className={styles.rowBalance}>
                        Retained {formatWeeklyChipsForDisplay(iv.retainedByClub)}
                      </span>
                    </div>
                  ))}
              </div>
            </section>
          )}

          {tab === 'request' && (
            <section
              id="cashier-panel-request"
              className={`arena-case ${styles.sectionShell}`}
              role="tabpanel"
              aria-labelledby="cashier-tab-request"
              aria-busy={requestsLoading}
              tabIndex={0}
            >
              <div className={styles.sectionHeading}>
                <div>
                  <span className={styles.sectionEyebrow}>Funding Queue</span>
                  <h2 className={styles.sectionTitle} id="requests-title">
                    Chip Requests
                  </h2>
                </div>
                <span className={styles.sectionMeta}>{pendingCount.toLocaleString()} Waiting</span>
              </div>
              <div className={styles.list}>
                <button
                  className={styles.classicLink}
                  disabled={!isOnline}
                  onClick={(event) => {
                    dialogTriggerRef.current = event.currentTarget;
                    setAskOpen(true);
                  }}
                >
                  Request Chips From Your Agent
                </button>
                {requestsLoading && <div className={styles.empty}>Loading Requests...</div>}
                {!requestsLoading && requestsError && (
                  <div className={styles.empty} role="alert">
                    {requestsError}{' '}
                    <button
                      type="button"
                      className={styles.retryBtn}
                      onClick={() => void loadRequests()}
                    >
                      Retry
                    </button>
                  </div>
                )}
                {!requestsLoading && !requestsError && requests.length === 0 && (
                  <div className={styles.empty}>No Open Chip Requests.</div>
                )}
                {requests.map((r) => (
                  <div key={r.id} className={styles.row}>
                    <div className={styles.rowInfo}>
                      <span className={styles.rowName}>{r.mine ? 'You' : r.requesterName}</span>
                      <span className={styles.rowSub}>
                        {new Date(r.createdAt).toLocaleString([], {
                          month: 'short',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                        {r.note ? ` · ${r.note}` : ''}
                      </span>
                    </div>
                    <span className={styles.rowBalance}>{fmt(r.amount)}</span>
                    {r.mine ? (
                      <button
                        className={styles.reqBtn}
                        disabled={!isOnline || respondingId !== null}
                        onClick={() => respondToRequest(r.id, 'cancel')}
                      >
                        {respondingId === r.id ? 'Working...' : 'Cancel'}
                      </button>
                    ) : (
                      <>
                        <button
                          className={styles.reqBtn}
                          disabled={!isOnline || respondingId !== null}
                          onClick={() => respondToRequest(r.id, 'decline')}
                        >
                          {respondingId === r.id ? 'Working...' : 'Decline'}
                        </button>
                        <button
                          className={`${styles.reqBtn} ${styles.reqBtnGo}`}
                          disabled={!isOnline || respondingId !== null}
                          onClick={() => respondToRequest(r.id, 'approve')}
                        >
                          {respondingId === r.id ? 'Working...' : 'Approve'}
                        </button>
                      </>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          {tab === 'tickets' && (
            <section
              id="cashier-panel-tickets"
              className={`arena-case ${styles.sectionShell}`}
              role="tabpanel"
              aria-labelledby="cashier-tab-tickets"
              aria-busy={ticketsLoading}
              tabIndex={0}
            >
              <div className={styles.sectionHeading}>
                <div>
                  <span className={styles.sectionEyebrow}>Tournament Value</span>
                  <h2 className={styles.sectionTitle} id="tickets-title">
                    Ticket Vault
                  </h2>
                </div>
                <span className={styles.sectionMeta}>
                  {heldTicketCount.toLocaleString()} Ready
                  {heldTicketCount > 0 && heldTicketValue !== null
                    ? ` · ${formatWalletChips(heldTicketValue)} Chips`
                    : ''}
                </span>
              </div>
              {/* Dan 2026-12-10: how many, how much, and for management the
                club's whole book, on chrome readouts before the list. */}
              {ticketBook && (
                <dl className={styles.ticketMeters} aria-label="Ticket Totals">
                  <div
                    className="arena-meter"
                    data-tone={ticketBook.heldCount > 0 ? 'live' : undefined}
                  >
                    <dt>Ready To Use</dt>
                    <dd>{ticketBook.heldCount.toLocaleString()}</dd>
                    <dd className={styles.ticketMeterSub}>
                      {formatWalletChips(ticketBook.heldValue)} Chips
                    </dd>
                  </div>
                  <div className="arena-meter">
                    <dt>Sent Out, Unused</dt>
                    <dd>{ticketBook.sentOpenCount.toLocaleString()}</dd>
                    <dd className={styles.ticketMeterSub}>
                      {formatWalletChips(ticketBook.sentOpenValue)} Chips
                    </dd>
                  </div>
                  {ticketBook.isManagement &&
                    ticketBook.clubOutstandingCount !== null &&
                    ticketBook.clubOutstandingValue !== null && (
                      <div className="arena-meter">
                        <dt>Club Outstanding</dt>
                        <dd>{ticketBook.clubOutstandingCount.toLocaleString()}</dd>
                        <dd className={styles.ticketMeterSub}>
                          {formatWalletChips(ticketBook.clubOutstandingValue)} Chips
                        </dd>
                      </div>
                    )}
                  {ticketBook.limitApplies && ticketBook.dailyLimit !== null && (
                    <div className="arena-meter">
                      <dt>Sent Today</dt>
                      <dd>{formatWalletChips(ticketBook.sentToday)}</dd>
                      <dd className={styles.ticketMeterSub}>
                        Of {formatWalletChips(ticketBook.dailyLimit)} Daily Limit
                      </dd>
                    </div>
                  )}
                </dl>
              )}
              {ticketBook?.isOwner && (
                <form
                  className={styles.ticketLimit}
                  aria-label="Daily Ticket Limit"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void saveTicketLimit();
                  }}
                >
                  <label className={styles.ticketLimitField}>
                    <span>Daily Ticket Limit For Agents</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      aria-label="Daily Ticket Limit In Chips"
                      placeholder={
                        ticketBook.dailyLimit === null
                          ? 'No Limit'
                          : `${formatWalletChips(ticketBook.dailyLimit)} Chips`
                      }
                      value={limitDraft}
                      disabled={limitSaving}
                      onChange={(event) => setLimitDraft(event.target.value)}
                    />
                  </label>
                  {/* arena-ops-primary lights the first key: the one primary. */}
                  <div className="arena-switch arena-ops-primary">
                    <button type="submit" disabled={limitSaving || !limitDraft.trim()}>
                      {limitSaving ? 'Saving...' : 'Save Limit'}
                    </button>
                    <button
                      type="button"
                      disabled={limitSaving || ticketBook.dailyLimit === null}
                      onClick={() => void saveTicketLimit(true)}
                    >
                      Clear Limit
                    </button>
                  </div>
                  <DataHelpTip label="How The Daily Ticket Limit Works">
                    <p>
                      {ticketBook.dailyLimit === null
                        ? 'No Limit Is Set. Agents May Send Tickets Without A Daily Cap.'
                        : `Each Agent May Send Up To ${formatWalletChips(ticketBook.dailyLimit)} Chips In Tickets A Day. Owners Are Never Limited.`}
                    </p>
                  </DataHelpTip>
                </form>
              )}
              <div className={styles.list}>
                {ticketsLoading && <div className={styles.empty}>Loading Tickets...</div>}
                {!ticketsLoading && ticketsError && (
                  <div className={styles.empty} role="alert">
                    {ticketsError}{' '}
                    <button
                      type="button"
                      className={styles.retryBtn}
                      onClick={() => void loadTickets()}
                    >
                      Retry
                    </button>
                  </div>
                )}
                {!ticketsLoading && !ticketsError && tickets.length === 0 && (
                  <div className={styles.empty}>
                    No Tickets Yet. Tickets Sent To You Appear Here, Ready To Use.
                  </div>
                )}
                {!ticketsLoading &&
                  !ticketsError &&
                  tickets.length > 0 &&
                  (() => {
                    const ready = tickets.filter((t) => t.held && t.status === 'issued');
                    const sentAll = tickets.filter((t) => !t.held && t.status === 'issued');
                    const needle = sentSearch.trim().toLowerCase();
                    const sent = needle
                      ? sentAll.filter((t) => t.otherName.toLowerCase().includes(needle))
                      : sentAll;
                    const past = tickets.filter((t) => t.status !== 'issued');
                    const renderTicket = (t: TicketRow) => {
                      const expiryInfo =
                        t.status === 'issued' ? parseTicketExpiryCountdown(t.note) : null;
                      const isUnionPromo = isUnionPromoTicketNote(t.note);
                      return (
                        <div key={t.id} className={styles.ticketItem}>
                          <div className={styles.row}>
                            <div className={styles.rowInfo}>
                              <span className={styles.rowName}>
                                {t.redemptionMode === 'tournament_entry_only'
                                  ? `Tournament Entry Ticket · ${t.held ? 'From' : 'To'} ${t.otherName}`
                                  : t.held
                                    ? `From ${t.otherName}`
                                    : `To ${t.otherName}`}
                                {expiryInfo && (
                                  <span
                                    className={`${styles.ticketExpiryBadge} ${
                                      expiryInfo.urgent ? styles.ticketExpiryUrgent : ''
                                    }`}
                                    title={`Expires ${expiryInfo.dateText}`}
                                  >
                                    {expiryInfo.label}
                                  </span>
                                )}
                              </span>
                              <span className={styles.rowSub}>
                                {t.redemptionMode === 'tournament_entry_only' && (
                                  <>Entry Only &middot; </>
                                )}
                                {t.promo && <>Promo &middot; </>}
                                {txLabel(t.status)} &middot;{' '}
                                {new Date(t.createdAt).toLocaleString([], {
                                  month: 'short',
                                  day: 'numeric',
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}
                                {t.promo && ' · Promo Chip Play'}
                                {t.note && !t.promo ? ` · ${t.note}` : ''}
                                {isUnionPromo && !t.held && t.status === 'issued'
                                  ? ' · Auto-Expires Back To Union Promo Wallet'
                                  : t.promo &&
                                      !t.held &&
                                      t.status === 'issued' &&
                                      t.redemptionMode === 'wallet_chips'
                                    ? ' · Cancel Returns To Your Promo Wallet'
                                    : ''}
                                {t.status === 'cancelled' && ticketBook?.cancelReasons[t.id]
                                  ? ` · Reason: ${ticketBook.cancelReasons[t.id]}`
                                  : ''}
                              </span>
                            </div>
                            <span className={styles.rowBalance}>{fmt(t.value)}</span>
                            {/* Only wallet-chip tickets expose cash actions. Entry-only
                        tickets are consumed by tournament registration and can
                        never be redeemed or cancelled into a wallet. */}
                            {t.redemptionMode === 'wallet_chips' &&
                              t.status === 'issued' &&
                              t.held && (
                                <button
                                  className={`${styles.reqBtn} ${styles.reqBtnGo}`}
                                  disabled={!isOnline || ticketActingId !== null}
                                  onClick={() => void actOnTicket(t, 'redeem')}
                                >
                                  {ticketActingId === t.id ? 'Working...' : 'Redeem'}
                                </button>
                              )}
                            {t.redemptionMode === 'wallet_chips' &&
                              t.status === 'issued' &&
                              !t.held &&
                              !isUnionPromo && (
                                <button
                                  className={styles.reqBtn}
                                  disabled={!isOnline || ticketActingId !== null}
                                  aria-label={
                                    t.promo ? 'Cancel: Returns To Your Promo Wallet' : undefined
                                  }
                                  title={
                                    t.promo ? 'Cancel: Returns To Your Promo Wallet' : undefined
                                  }
                                  aria-expanded={takeBackId === t.id}
                                  onClick={() => {
                                    setTakeBackId((open) => (open === t.id ? null : t.id));
                                    setTakeBackReason('');
                                  }}
                                >
                                  {ticketActingId === t.id ? 'Working...' : 'Cancel'}
                                </button>
                              )}
                          </div>
                          {takeBackId === t.id && (
                            <form
                              className={styles.takeBack}
                              aria-label={`Take Back The Ticket To ${t.otherName}`}
                              onSubmit={(event) => {
                                event.preventDefault();
                                void actOnTicket(t, 'cancel', takeBackReason);
                              }}
                            >
                              <label className={styles.ticketLimitField}>
                                <span>{t.otherName} Is Told Why</span>
                                <input
                                  type="text"
                                  aria-label="Reason For Taking Back This Ticket"
                                  placeholder="Reason, For Example Sent By Mistake"
                                  maxLength={TICKET_REASON_MAX}
                                  value={takeBackReason}
                                  disabled={ticketActingId !== null}
                                  autoFocus
                                  onChange={(event) => setTakeBackReason(event.target.value)}
                                />
                              </label>
                              <div className="arena-switch arena-ops-primary">
                                <button
                                  type="submit"
                                  disabled={
                                    !isOnline ||
                                    ticketActingId !== null ||
                                    ticketReasonError(takeBackReason) !== null
                                  }
                                >
                                  {ticketActingId === t.id ? 'Working...' : 'Take Back Ticket'}
                                </button>
                                <button
                                  type="button"
                                  disabled={ticketActingId !== null}
                                  onClick={() => {
                                    setTakeBackId(null);
                                    setTakeBackReason('');
                                  }}
                                >
                                  Keep Ticket
                                </button>
                              </div>
                            </form>
                          )}
                        </div>
                      );
                    };
                    return (
                      <>
                        {ready.length > 0 && (
                          <div className={styles.ticketGroup}>
                            <h3 className={styles.ticketGroupTitle}>
                              Ready To Use<small>{ready.length.toLocaleString()}</small>
                            </h3>
                            {ready.map(renderTicket)}
                          </div>
                        )}
                        {sentAll.length > 0 && (
                          <div className={styles.ticketGroup}>
                            <h3 className={styles.ticketGroupTitle}>
                              Sent By You, Unused<small>{sentAll.length.toLocaleString()}</small>
                            </h3>
                            {sentAll.length > 5 && (
                              <label className={styles.ticketSearch}>
                                <span className="sr-only">Search Tickets You Sent</span>
                                <input
                                  type="search"
                                  autoComplete="off"
                                  spellCheck={false}
                                  aria-label="Search Tickets You Sent"
                                  placeholder="Search By Player Name"
                                  value={sentSearch}
                                  onChange={(event) => setSentSearch(event.target.value)}
                                  onKeyDown={(event) => {
                                    if (event.key === 'Escape' && sentSearch) {
                                      event.preventDefault();
                                      event.stopPropagation();
                                      setSentSearch('');
                                    }
                                  }}
                                />
                              </label>
                            )}
                            {sent.length === 0 ? (
                              <div className={styles.empty}>No Sent Ticket Matches That Name.</div>
                            ) : (
                              sent.map(renderTicket)
                            )}
                          </div>
                        )}
                        {past.length > 0 && (
                          <details
                            className={styles.ticketGroup}
                            open={ready.length + sentAll.length === 0 || undefined}
                          >
                            <summary className={styles.ticketGroupTitle}>
                              Past Tickets<small>{past.length.toLocaleString()}</small>
                            </summary>
                            {past.map(renderTicket)}
                          </details>
                        )}
                      </>
                    );
                  })()}
              </div>
            </section>
          )}
          <section
            className={`${styles.recoveryConsole} ${cashierNeedsAttention ? styles.recoveryConsoleAttention : ''}`}
            aria-labelledby="cashier-recovery-title"
            data-cashier-recovery="true"
          >
            <div className={styles.recoveryHeading}>
              <div>
                <span className={styles.sectionEyebrow}>Operations Integrity</span>
                <h2 className={styles.recoveryTitle} id="cashier-recovery-title">
                  Reconciliation Console
                </h2>
              </div>
            </div>
            <CashierConservationReport
              key={`${user?.id}:${clubUuid}:${myRole}`}
              userId={user?.id}
              clubId={clubUuid}
              role={myRole}
              ready={roleResolved && !loadError && !isHydrating}
              online={isOnline}
              getAuthorityEpoch={() => transferAuthorityEpoch.current}
              onRefresh={reconcileCashier}
              actionClassName={styles.reconcileBtn}
            />
            <div className={styles.recoveryGrid}>
              <div className={styles.recoveryMetric}>
                <span>Connection</span>
                <strong className={isOnline ? styles.integrityGood : styles.integrityBad}>
                  {isOnline ? 'Online' : 'Offline'}
                </strong>
              </div>
              <div className={styles.recoveryMetric}>
                <span>Balances Refreshed</span>
                <strong>{lastVerifiedLabel}</strong>
              </div>
              <div className={styles.recoveryMetric}>
                <span>Action Queue</span>
                <strong>{(pendingCount + heldTicketCount).toLocaleString()} Waiting</strong>
              </div>
            </div>
          </section>
        </div>
      </CashierWorkspace>

      {receipt && (
        <div className={styles.modalOverlay} onClick={() => setReceipt(null)}>
          <div
            ref={dialogRef}
            className={`${styles.consoleDialog} ${styles.formDialog}`}
            data-popup-chassis="none"
            role="dialog"
            aria-modal="true"
            aria-labelledby="cashier-receipt-title"
            tabIndex={-1}
            onClick={(event) => event.stopPropagation()}
          >
            <CashierActionForm
              onClose={() => setReceipt(null)}
              eyebrow="Immutable Ledger Entry"
              title="Transaction Receipt"
              titleId="cashier-receipt-title"
              pill="Recorded"
              pillInk="green"
              plates={{
                secondary: { label: 'Close', onClick: () => setReceipt(null) },
                primary: { label: 'Copy Receipt', ink: 'blue', onClick: () => void copyReceipt() },
              }}
              className={styles.actionForm}
            >
              <div className={styles.glass}>
                <div className={styles.receiptAmount}>
                  <span className="sc-label sc-ink--blue">
                    {receipt.direction === 'managed'
                      ? 'Chip Movement'
                      : receipt.direction === 'in'
                        ? 'Incoming'
                        : 'Outgoing'}
                  </span>
                  <strong
                    className={
                      receipt.sign === '+'
                        ? styles.amtIn
                        : receipt.sign === '-'
                          ? styles.amtOut
                          : 'sc-ink--silver'
                    }
                  >
                    {receipt.sign ?? ''}
                    {exactChipFigure(receipt.amountText ?? receipt.amount)}
                  </strong>
                  <small className="sc-label sc-ink--muted">Chips</small>
                </div>
                <dl className={styles.receiptFacts}>
                  {receipt.title ? (
                    <div>
                      <dt className="sc-label sc-ink--blue">Activity</dt>
                      <dd className="sc-ink--silver">{receipt.title}</dd>
                    </div>
                  ) : null}
                  <div>
                    <dt className="sc-label sc-ink--blue">Status</dt>
                    <dd className={styles.integrityGood}>Recorded In Ledger</dd>
                  </div>
                  <div>
                    <dt className="sc-label sc-ink--blue">
                      {receipt.direction === 'managed'
                        ? 'Transfer'
                        : receipt.direction === 'in'
                          ? 'From'
                          : 'To'}
                    </dt>
                    <dd className="sc-ink--silver">{receipt.counterparty}</dd>
                  </div>
                  <div>
                    <dt className="sc-label sc-ink--blue">Entry</dt>
                    <dd className="sc-ink--silver">{txLabel(receipt.type)}</dd>
                  </div>
                  {receipt.route ? (
                    <div>
                      <dt className="sc-label sc-ink--blue">Wallets</dt>
                      <dd className="sc-ink--silver">{receipt.route}</dd>
                    </div>
                  ) : null}
                  {receipt.narrative ? (
                    <div>
                      <dt className="sc-label sc-ink--blue">Summary</dt>
                      <dd className="sc-ink--silver">{receipt.narrative}</dd>
                    </div>
                  ) : null}
                  {cashoutStatusLabel(receipt.requestStatus) ? (
                    <div>
                      <dt className="sc-label sc-ink--blue">Cash-Out</dt>
                      <dd className="sc-ink--silver">
                        {receipt.type === 'cashout_request_escrow' &&
                        cashoutStatusLabel(receipt.requestStatus) === 'Waiting'
                          ? waitingFor(receipt.requestCreatedAt ?? receipt.createdAt)
                          : cashoutStatusLabel(receipt.requestStatus)}
                      </dd>
                    </div>
                  ) : null}
                  {receipt.invoiceNumber ? (
                    <div>
                      <dt className="sc-label sc-ink--blue">Invoice</dt>
                      <dd className="sc-ink--silver">{receipt.invoiceNumber}</dd>
                    </div>
                  ) : null}
                  <div>
                    <dt className="sc-label sc-ink--blue">Recorded</dt>
                    <dd className="sc-ink--silver">
                      {new Date(receipt.createdAt).toLocaleString([], {
                        month: 'short',
                        day: 'numeric',
                        year: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </dd>
                  </div>
                  <div className={styles.receiptReference}>
                    <dt className="sc-label sc-ink--blue">Reference</dt>
                    <dd className="sc-ink--silver">{receipt.id}</dd>
                  </div>
                </dl>
              </div>
            </CashierActionForm>
          </div>
        </div>
      )}

      {/* Ask-for-chips modal */}
      {askOpen && (
        /* Guarded on `asking`, like the other two overlays. Escape already
           refused to close mid-request; a backdrop tap did not, so the request
           carried on invisibly and its toast arrived over a closed modal. */
        <div
          className={styles.modalOverlay}
          onClick={() => {
            if (asking) return;
            setAskOpen(false);
          }}
        >
          <div
            ref={dialogRef}
            className={`${styles.consoleDialog} ${styles.formDialog}`}
            data-popup-chassis="none"
            role="dialog"
            aria-modal="true"
            aria-labelledby="cashier-ask-title"
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
          >
            <CashierActionForm
              onClose={asking ? undefined : () => setAskOpen(false)}
              eyebrow="Funding Request"
              title="Request Chips"
              titleId="cashier-ask-title"
              pill={asking ? 'Sending' : 'Ready'}
              pillInk={asking ? 'blue' : 'green'}
              className={styles.actionForm}
              plates={{
                secondary: {
                  label: 'Cancel',
                  disabled: asking,
                  onClick: () => setAskOpen(false),
                },
                primary: {
                  label: asking ? 'Sending' : 'Send Request',
                  ink: 'blue',
                  disabled: !isOnline || asking,
                  onClick: askForChips,
                },
              }}
            >
              <div className={styles.glass}>
                <input
                  type="text"
                  inputMode="decimal"
                  min={0}
                  value={formatCashierAmountInput(askAmount)}
                  step="0.01"
                  aria-label="Chips Requested"
                  onChange={(e) => setAskAmount(cashierAmountInputValue(e.target.value))}
                  placeholder="How Many Chips?"
                  autoFocus
                />
                <input
                  type="text"
                  value={askNote}
                  aria-label="Note"
                  onChange={(e) => setAskNote(e.target.value)}
                  placeholder="Note (Optional)"
                  maxLength={120}
                />
                <DataHelpTip label="Who Receives This Request">
                  <p>Goes To Your Agent, Or The Club Owner If You Have None.</p>
                </DataHelpTip>
              </div>
            </CashierActionForm>
          </div>
        </div>
      )}

      {/* Club Bank Cashier — fund agent wallets, the full chip ledger, and
          (standalone clubs only) the Chip Mint. */}
      <WalletCashierModal
        isOpen={!!activeCashier}
        onClose={() => {
          // Closing a dialog never reloads or resets the working page.
          setActiveCashier(null);
          setCashierPreset(null);
        }}
        clubId={clubUuid || clubParam || ''}
        role={myRole}
        walletType={activeCashier || DEFAULT_CASHIER_WALLET}
        initialRecipientId={cashierPreset?.recipientId ?? null}
        initialDestination={cashierPreset?.destination ?? null}
      />

      {cashoutQueueOpen && clubUuid && (
        <div
          className={styles.modalOverlay}
          onClick={() => {
            if (cashoutQueueBusy) return;
            setShowCashoutQueue(false);
          }}
        >
          <div
            ref={dialogRef}
            className={`${styles.consoleDialog} sc-held`}
            role="dialog"
            aria-modal="true"
            aria-labelledby="agent-cashout-title"
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
          >
            <AgentCashoutPanel
              clubId={clubUuid}
              eyebrow="Club Cashier"
              onClose={() => setShowCashoutQueue(false)}
              onBusyChange={setCashoutQueueBusy}
              onCashoutProcessed={() => {
                pendingCashouts.reload();
                void loadClub(true);
              }}
            />
          </div>
        </div>
      )}

      {actionsOpen && (
        <div className={styles.modalOverlay} onClick={() => setActionsOpen(false)}>
          <div
            ref={dialogRef}
            className={`${styles.consoleDialog} ${styles.actionsDialog}`}
            role="dialog"
            aria-modal="true"
            aria-labelledby="cashier-actions-title"
            data-popup-chassis="none"
            tabIndex={-1}
            onClick={(event) => event.stopPropagation()}
          >
            <CashierActions
              players={picked}
              canManageClaims={managementClaims}
              transferLocked={newTransferLocked}
              claimLocked={selectionClaimLocked}
              onAction={chooseCashierAction}
              onClose={() => setActionsOpen(false)}
            />
          </div>
        </div>
      )}

      {/* Amount modal */}
      {amountModal && (
        <div
          className={styles.modalOverlay}
          onClick={() => {
            if (busy || diamondSending) return;
            setAmountModal(null);
            setTransferFailures([]);
          }}
        >
          <div
            ref={dialogRef}
            className={`${styles.consoleDialog} ${styles.formDialog}`}
            data-popup-chassis="none"
            role="dialog"
            aria-modal="true"
            aria-labelledby="cashier-amount-title"
            aria-busy={busy}
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
          >
            <CashierActionForm
              onClose={
                busy || diamondSending
                  ? undefined
                  : () => {
                      setAmountModal(null);
                      setTransferFailures([]);
                    }
              }
              eyebrow={`${compactChips(picked.length)} Player${picked.length === 1 ? '' : 's'} · ${fmt(previewTotal)} Total`}
              title={
                amountModal === 'send'
                  ? 'Send Out'
                  : amountModal === 'ticket'
                    ? 'Send Ticket'
                    : 'Send Diamonds'
              }
              titleId="cashier-amount-title"
              pill={busy ? 'Working' : 'Ready'}
              pillInk={busy ? 'blue' : 'green'}
              className={styles.actionForm}
              plates={
                amountModal === 'diamonds'
                  ? undefined
                  : {
                      secondary: {
                        label: 'Cancel',
                        disabled: busy,
                        onClick: () => {
                          setAmountModal(null);
                          setTransferFailures([]);
                        },
                      },
                      primary: {
                        label:
                          busy && batchProgress
                            ? `${batchProgress.processed}/${batchProgress.total}`
                            : batchPlan.ok && picked.length > 0
                              ? amountModal === 'send'
                                ? `Send ${exactChipFigure(previewTotal)} Chips`
                                : `Issue ${picked.length.toLocaleString()} ${picked.length === 1 ? 'Ticket' : 'Tickets'}`
                              : 'Confirm',
                        ink: 'blue',
                        disabled:
                          !isOnline ||
                          breakFrozen ||
                          batchNeedsReview(amountModal) ||
                          (repeatReview !== null && !repeatReview.approved) ||
                          picked.length === 0 ||
                          hiddenSelectionIds.length > 0 ||
                          cashierAuthorityBlocked ||
                          Boolean(sendLimit?.over) ||
                          (amountModal === 'send' && selectedSourceBalance === null) ||
                          (amountModal === 'ticket' &&
                            ticketSource === 'promo_wallet' &&
                            promoBalances.own === null) ||
                          (amountModal === 'ticket' &&
                            ticketSource === 'agent_wallet' &&
                            agentWallet === null) ||
                          (amountModal === 'ticket' &&
                            ticketSource === 'player_wallet' &&
                            myBalance === null) ||
                          (amountModal === 'ticket' && !ticketTournament && !ticketValue) ||
                          !canHoldAgentWallet(myRole),
                        onClick: () => void runTransfers(amountModal),
                      },
                    }
              }
            >
              <div className={styles.glass}>
                <button
                  type="button"
                  className={styles.actionsBack}
                  disabled={busy || diamondSending || Boolean(transferRecovery)}
                  onClick={returnToCashierActions}
                >
                  Back To Cashier Actions
                </button>
                {(() => {
                  const sourceLabel =
                    amountModal === 'ticket'
                      ? ticketSource === 'promo_wallet'
                        ? `From ${SEND_SOURCE_LABELS.promo_wallet}`
                        : ticketSource === 'agent_wallet'
                          ? 'From Your Agent Wallet'
                          : 'From Your Player Wallet'
                      : null;
                  const sourceBalance =
                    amountModal === 'ticket'
                      ? ticketSource === 'promo_wallet'
                        ? promoBalances.own
                        : ticketSource === 'agent_wallet'
                          ? agentWallet
                          : myBalance
                      : selectedSourceBalance;
                  return (
                    <>
                      {picked.length === 1 && (
                        <CashierPlayerCard
                          row={picked[0]}
                          balanceLabel={
                            amountModal === 'send'
                              ? SEND_DESTINATION_LABELS[transferDestination(picked[0])]
                              : 'Player Wallet'
                          }
                          walletControl={
                            amountModal === 'send' ? recipientWalletControl(picked[0]) : undefined
                          }
                          walletBalance={
                            amountModal === 'send'
                              ? (targetBalances[picked[0].userId]?.[
                                  transferDestination(picked[0])
                                ] ?? null)
                              : undefined
                          }
                        />
                      )}
                      {amountModal === 'send' && (
                        <div className={styles.sendSources} role="group" aria-label="Send From">
                          <span>Send From</span>
                          {availableSendSources.map((source) => {
                            const selected = source === sendSource;
                            const balance = sourceBalanceFor(source);
                            const label = `From ${SEND_SOURCE_LABELS[source]}`;
                            return (
                              <section key={source} aria-label={selected ? label : undefined}>
                                <button
                                  type="button"
                                  className={styles.sourceChoice}
                                  value={source}
                                  aria-pressed={selected}
                                  disabled={busy || Boolean(transferRecovery)}
                                  onClick={() => {
                                    if (selected || busyRef.current || transferRecovery) return;
                                    sendSourceSettledFor.current = sendOpening.current;
                                    setSendSource(source);
                                    setTransferFailures([]);
                                  }}
                                >
                                  <svg
                                    aria-hidden="true"
                                    width="18"
                                    height="18"
                                    viewBox="0 0 18 18"
                                  >
                                    {selected && (
                                      <path
                                        d="M3 9l4 4 8-9"
                                        fill="none"
                                        stroke="currentColor"
                                        strokeWidth="2.5"
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                      />
                                    )}
                                  </svg>
                                  <span>{label}</span>
                                  <CashierFrameBalance
                                    text={
                                      balance === null ? 'Unavailable' : formatWalletChips(balance)
                                    }
                                  />
                                </button>
                              </section>
                            );
                          })}
                          {sendLimit && (
                            <p role={sendLimit.over ? 'alert' : 'status'}>{sendLimit.message}</p>
                          )}
                          {/* WHERE THE CHIPS LAND, IN WORDS (incident 2026-12-31:
                              a send landed in a super agent's Agent Wallet
                              unnoticed). No extra step: the same one tap, with
                              the wallet named when the one recipient holds more
                              than one. */}
                          {picked.length === 1 &&
                            picked[0].userId !== user?.id &&
                            recipientSendWallets(picked[0].role).length > 1 && (
                              <p role="status" data-send-lands-in={transferDestination(picked[0])}>
                                Goes Into {titleCase(picked[0].name)}&rsquo;s{' '}
                                {SEND_DESTINATION_LABELS[transferDestination(picked[0])]}.
                              </p>
                            )}
                          {selfSelected && (
                            <p>
                              Your Promo Wallet Cannot Fund Your Own Account. Select Other Players
                              Only To Use It.
                            </p>
                          )}
                          {transferRecovery ? (
                            <p role="status">
                              Wallet Locked For This Transfer. Check Its Receipt Before Sending
                              Again.
                            </p>
                          ) : !sourceAllowed ? (
                            <p role="alert">
                              {SEND_SOURCE_LABELS[sendSource]} Is No Longer Available. Choose An
                              Available Wallet.
                            </p>
                          ) : (
                            selectedSourceBalance === null && (
                              <p role="status">
                                {SEND_SOURCE_LABELS[sendSource]} Balance Is Unavailable. Reopen Send
                                Out To Check Again.
                              </p>
                            )
                          )}
                        </div>
                      )}
                      {amountModal === 'ticket' && sourceLabel && (
                        <CashierWalletRow label={sourceLabel} balance={sourceBalance}>
                          <select
                            className={styles.walletSelect}
                            aria-label="Send Ticket From"
                            value={ticketSource}
                            disabled={busy || Boolean(transferRecovery)}
                            onChange={(event) => {
                              const next = event.target.value;
                              ticketSourceSettledFor.current = sendOpening.current;
                              setTicketSource(
                                next === 'promo_wallet' && canSendPromoTicket(myRole)
                                  ? 'promo_wallet'
                                  : next === 'agent_wallet'
                                    ? 'agent_wallet'
                                    : 'player_wallet'
                              );
                              setTransferFailures([]);
                            }}
                          >
                            <option value="player_wallet">
                              From Your Player Wallet:{' '}
                              {myBalance === null ? 'Unavailable' : formatWalletChips(myBalance)}{' '}
                              (Cashable Chips Only)
                            </option>
                            <option value="agent_wallet">
                              From Your Agent Wallet:{' '}
                              {agentWallet === null
                                ? 'Unavailable'
                                : formatWalletChips(agentWallet)}{' '}
                              (Cashable Chips Only)
                            </option>
                            {canSendPromoTicket(myRole) && !selfSelected && !ticketTournament ? (
                              <option value="promo_wallet">
                                From {SEND_SOURCE_LABELS.promo_wallet}:{' '}
                                {promoBalances.own === null
                                  ? 'Unavailable'
                                  : formatWalletChips(promoBalances.own)}
                              </option>
                            ) : (
                              transferRecovery?.kind === 'ticket' &&
                              transferRecovery.source === 'promo_wallet' && (
                                <option value="promo_wallet" disabled>
                                  From {SEND_SOURCE_LABELS.promo_wallet}
                                </option>
                              )
                            )}
                          </select>
                        </CashierWalletRow>
                      )}
                    </>
                  );
                })()}
                {amountModal === 'ticket' &&
                  canSendPromoTicket(myRole) &&
                  !selfSelected &&
                  !ticketTournament &&
                  (ticketSource === 'promo_wallet' ? (
                    <p role="status">
                      Promo Chip Play · A Matching Tournament Entry Counts As A Promo Chip Buy-In.
                    </p>
                  ) : (
                    !transferRecovery && (
                      <button
                        type="button"
                        className={styles.actionsBack}
                        disabled={busy}
                        onClick={() => {
                          ticketSourceSettledFor.current = sendOpening.current;
                          setTicketSource('promo_wallet');
                          setTransferFailures([]);
                        }}
                      >
                        Pay With Your Promo Wallet
                      </button>
                    )
                  ))}
                {((amountModal === 'send' &&
                  (sendSource === 'promo_wallet' ||
                    sendSource === 'club_promo_wallet' ||
                    promoAnyDestinationSelected)) ||
                  (amountModal === 'ticket' && ticketSource === 'promo_wallet')) && (
                  <PromoChipRulesHelp />
                )}
                {amountModal === 'send' &&
                  (sendSource === 'promo_wallet' || sendSource === 'club_promo_wallet') &&
                  clubUuid &&
                  user?.id &&
                  batchPlan.ok && (
                    <PromoGrantImpact
                      clubId={clubUuid}
                      viewerId={user.id}
                      recipients={picked
                        .filter((r) => transferDestination(r) !== 'promo_wallet')
                        .map((r) => ({
                          userId: r.userId,
                          name: r.name,
                          amount: batchPlan.amounts[r.userId],
                        }))}
                    />
                  )}
                {promoCappedSelected && isAgentRole(myRole) && (
                  <>
                    <p>
                      {
                        'Each Downline Can Receive 50 Promo Chips Total From All Agents In Any 7 Days. All Funding And Destination Wallets Share This Limit.'
                      }
                    </p>
                    {promoAllowanceFloor !== null && (
                      <p role="status" title="Promo Allowance Remaining">
                        {picked.length === 1
                          ? `${picked[0].name} Can Still Receive ${exactChipFigure(promoAllowanceFloor)} Of 50 Promo Chips.`
                          : `Lowest Remaining Allowance Among The Selected Players: ${exactChipFigure(promoAllowanceFloor)} Of 50 Promo Chips.`}
                      </p>
                    )}
                    {promoShortfalls.length > 0 && (
                      <p role="status" title="Promo Allowance Below This Send">
                        {`${
                          amountModal === 'ticket' && promoShortfallValue !== null
                            ? `Can Not Receive A ${exactChipFigure(promoShortfallValue)} Promo Ticket`
                            : 'Can Not Receive Their Amount'
                        }: ${promoShortfalls
                          .slice(0, PROMO_SHORTFALL_NAMES)
                          .map((row) => `${row.name} (${exactChipFigure(row.left)} Remaining)`)
                          .join(', ')}${
                          promoShortfalls.length > PROMO_SHORTFALL_NAMES
                            ? `, And ${promoShortfalls.length - PROMO_SHORTFALL_NAMES} More`
                            : ''
                        }.`}
                      </p>
                    )}
                    {promoAllowanceUnread && (
                      <p role="status">
                        {'Promo Allowance Could Not Be Read. The 50 Chip Limit Still Applies.'}
                      </p>
                    )}
                  </>
                )}
                {amountModal === 'diamonds' && user?.id && picked.length === 1 ? (
                  <DiamondWalletTransfer
                    key={`${user?.id}:${picked[0].userId}`}
                    userId={user.id}
                    initialRecipientId={picked[0].userId}
                    initiallyOpen
                    onBusyChange={setDiamondSending}
                    onComplete={() => {
                      resetCompletedTransfer();
                      masterBus.emit('BALANCE_UPDATED', { source: 'cashier-diamonds' });
                    }}
                  />
                ) : (
                  <>
                    {amountModal === 'ticket' ? (
                      <label className={styles.entryRow}>
                        <span className={styles.entryRowSlot}>Value</span>
                        <span className={styles.entryRowPlate}>
                          <select
                            className={styles.entrySelect}
                            aria-label="Ticket Value"
                            value={ticketTournament ? String(ticketTournament.price) : amount}
                            disabled={busy || !!ticketTournament}
                            onChange={(event) => {
                              setAmount(event.target.value);
                              setRecipientAmounts({});
                              if (transferFailures.length) setTransferFailures([]);
                            }}
                          >
                            <option value="">Choose A Ticket Value</option>
                            {ticketTournament ? (
                              <option value={String(ticketTournament.price)}>
                                {exactChipFigure(ticketTournament.price)} Ticket (Original Retry)
                              </option>
                            ) : (
                              ticketValues.map((value) => {
                                const overPromoLimit =
                                  ticketSource === 'promo_wallet' &&
                                  promoAllowanceFloor !== null &&
                                  value > promoAllowanceFloor;
                                return (
                                  <option
                                    key={value}
                                    value={String(value)}
                                    disabled={overPromoLimit}
                                  >
                                    {exactChipFigure(value)} Ticket
                                    {overPromoLimit ? ' (Over The Promo Limit)' : ''}
                                  </option>
                                );
                              })
                            )}
                          </select>
                        </span>
                      </label>
                    ) : (
                      <label className={styles.entryRow}>
                        <span className={styles.entryRowSlot}>Amount</span>
                        <span className={styles.entryRowPlate}>
                          <input
                            className={styles.entryInput}
                            type="text"
                            inputMode="decimal"
                            aria-label="Amount"
                            aria-invalid={uniformAmountInvalid}
                            aria-describedby="cashier-amount-validation"
                            value={formatCashierAmountInput(uniformAmountValue)}
                            disabled={busy}
                            onChange={(e) => {
                              setAmount(cashierAmountInputValue(e.target.value));
                              setRecipientAmounts({});
                              if (transferFailures.length) setTransferFailures([]);
                            }}
                            placeholder="Enter Amount"
                            autoFocus
                          />
                        </span>
                      </label>
                    )}
                    {amountModal === 'send' && picked.length === 1 && sendKindNote(picked[0])}
                    {walletBalancesError && amountModal === 'send' && (
                      <p role="alert">{walletBalancesError}</p>
                    )}
                    {amountModal === 'send' &&
                      picked.length > 1 &&
                      picked.map((r) => (
                        <div key={`wallet-${r.userId}`}>
                          <CashierPlayerCard
                            row={r}
                            balanceLabel={SEND_DESTINATION_LABELS[transferDestination(r)]}
                            walletControl={recipientWalletControl(r)}
                            walletBalance={
                              targetBalances[r.userId]?.[transferDestination(r)] ?? null
                            }
                          />
                          <label className={styles.entryRow}>
                            <span className={styles.entryRowSlot}>Amount</span>
                            <span className={styles.entryRowPlate}>
                              <input
                                className={styles.entryInput}
                                type="text"
                                inputMode="decimal"
                                aria-label={`Amount For ${r.name}`}
                                aria-invalid={!batchPlan.ok && batchPlan.userId === r.userId}
                                aria-describedby="cashier-amount-validation"
                                disabled={busy}
                                value={formatCashierAmountInput(
                                  recipientAmounts[r.userId] ?? amount
                                )}
                                onChange={(event) => {
                                  setRecipientAmounts((previous) => ({
                                    ...previous,
                                    [r.userId]: cashierAmountInputValue(event.target.value),
                                  }));
                                  setTransferFailures([]);
                                }}
                              />
                            </span>
                          </label>
                          {sendKindNote(r)}
                        </div>
                      ))}
                    {/* WHO, WHEN THERE IS MORE THAN ONE (Dan 2026-08-25). On a
                        375px screen the selection has scrolled out of view, so
                        every recipient is named with its own amount. */}
                    {picked.length > 1 && amountModal !== 'send' && (
                      <div className={styles.modalTargets}>
                        {picked.map((r) => (
                          <div className={styles.modalTargetRow} key={r.userId}>
                            <img
                              className={styles.modalTargetAvatar}
                              src={getAvatarWithFallback(r.avatarUrl, r.userId, r.name || '?', 44)}
                              alt=""
                              onError={handleAvatarImageError}
                            />
                            <span className={styles.modalTargetName}>
                              {r.name}
                              <small>
                                {r.playerNumber ? `ID: ${r.playerNumber}` : 'ID Unavailable'}
                              </small>
                            </span>
                            <span>
                              {exactChipFigure(batchPlan.ok ? batchPlan.amounts[r.userId] : 0)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                    <div className={styles.modalTotal}>
                      Total: {exactChipFigure(previewTotal)}
                      {amountModal === 'send' && ` From ${SEND_SOURCE_LABELS[sendSource]}`}
                    </div>
                    {repeatReview && (
                      <div ref={repeatNotice} role="alert" className={styles.repeatNotice}>
                        <strong>
                          You Already Issued A {exactChipFigure(ticketValue ?? 0)}-Chip Ticket
                        </strong>
                        <p>
                          Still Unredeemed For {repeatReview.recipients}. Continuing Will Charge
                          Your Wallet Again.
                        </p>
                        <label>
                          <input
                            type="checkbox"
                            checked={repeatReview.approved}
                            disabled={busy}
                            onChange={(event) =>
                              setRepeatTicket({ ...repeatReview, approved: event.target.checked })
                            }
                          />
                          Issue Another Ticket
                        </label>
                      </div>
                    )}
                    <div id="cashier-amount-validation" className={styles.modalHint} role="status">
                      {!isOnline
                        ? 'Reconnect To Continue. No New Transfer Can Be Submitted While Offline'
                        : batchNeedsReview(amountModal)
                          ? 'Close This Form To Review The Batch Receipt Before Continuing'
                          : breakFrozen
                            ? PLATFORM_FROZEN_MESSAGE
                            : !batchPlan.ok
                              ? amountModal === 'ticket'
                                ? batchPlan.error
                                : `Amount For ${picked.find((row) => row.userId === batchPlan.userId)?.name || 'Cashier Recipient'}: ${batchPlan.error}`
                              : selectionActionReason ||
                                  cashierAuthorityBlocked ||
                                  !canHoldAgentWallet(myRole)
                                ? (selectionActionReason ??
                                  'This Account Cannot Submit This Transfer')
                                : (amountModal === 'send' && selectedSourceBalance === null) ||
                                    (amountModal === 'ticket' &&
                                      ((ticketSource === 'promo_wallet' &&
                                        promoBalances.own === null) ||
                                        (ticketSource === 'agent_wallet' && agentWallet === null) ||
                                        (ticketSource === 'player_wallet' && myBalance === null)))
                                  ? 'Selected Wallet Could Not Be Verified'
                                  : batchPlan.total >
                                      (amountModal === 'send'
                                        ? (selectedSourceBalance ?? Number.POSITIVE_INFINITY)
                                        : ticketSource === 'promo_wallet'
                                          ? (promoBalances.own ?? Number.POSITIVE_INFINITY)
                                          : ticketSource === 'agent_wallet'
                                            ? (agentWallet ?? 0)
                                            : (myBalance ?? Number.POSITIVE_INFINITY))
                                    ? 'Insufficient Chips In The Funding Wallet'
                                    : ''}
                    </div>
                    {transferFailures.length > 0 && (
                      <div className={styles.modalFailures} role="alert">
                        <div className={styles.modalFailuresTitle}>
                          {transferRecovery
                            ? `${transferRecovery.failures.length} Need Outcome Verification`
                            : `${transferFailures.length} Transfers Refused`}
                        </div>
                        {transferFailures.map((f) => (
                          <div className={styles.modalFailureRow} key={f.userId}>
                            <span>{f.name}</span>
                            <span>{f.message}</span>
                          </div>
                        ))}
                      </div>
                    )}
                    {busy && batchProgress && (
                      <div className={styles.modalHint} role="status" aria-live="polite">
                        Processing {batchProgress.processed.toLocaleString()} Of{' '}
                        {batchProgress.total.toLocaleString()} Recipients
                      </div>
                    )}
                  </>
                )}
              </div>
            </CashierActionForm>
          </div>
        </div>
      )}

      {/* CLAIM BACK — anchored on a send, bounded by the database's clock.
          Dan 2026-08-25: "THE CLAWBACK IS ONLY IN EFFECT FOR THE FIRST 10
          MINUTES WHEN CHIPS ARE SENT, AND AGENT CAN ONLY REMOVE CHIPS IF
          REQUESTED BY THE PLAYER AFTER THAT." */}
      {claimOpen && (
        <div
          className={styles.modalOverlay}
          onClick={() => {
            if (claimingId || mgmtClaiming) return;
            setClaimOpen(false);
          }}
        >
          <div
            ref={dialogRef}
            className={`${styles.consoleDialog} ${styles.formDialog}`}
            data-popup-chassis="none"
            role="dialog"
            aria-modal="true"
            aria-labelledby="cashier-claim-title"
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
          >
            <CashierActionForm
              onClose={claimingId || mgmtClaiming ? undefined : () => setClaimOpen(false)}
              eyebrow={
                managementClaimTarget
                  ? `Return To ${claimDestinationLabel}`
                  : managementClaims
                    ? 'Member Wallets'
                    : 'Ten Minute Reversal'
              }
              title="Claim Back"
              titleId="cashier-claim-title"
              pill={
                claimingId || mgmtClaiming
                  ? 'Working'
                  : managementClaimTarget || managementClaims
                    ? 'Any Time'
                    : 'Limited'
              }
              pillInk={
                claimingId || mgmtClaiming
                  ? 'blue'
                  : managementClaimTarget || managementClaims
                    ? 'blue'
                    : 'red'
              }
              plates={
                managementClaimTarget
                  ? {
                      secondary: {
                        label: 'Cancel',
                        disabled: mgmtClaiming,
                        onClick: () => setClaimOpen(false),
                      },
                      primary: {
                        label: 'Claim Back',
                        ink: 'red',
                        disabled:
                          !isOnline ||
                          (breakFrozen && !ownerQueuedClaim) ||
                          mgmtClaiming ||
                          cashierAuthorityBlocked ||
                          claimWalletBalance === null ||
                          Boolean(claimLimit?.over) ||
                          (claimPlan !== null && claimPlan.steps.length === 0) ||
                          !parseTradeAmount(mgmtClaimAmount).ok,
                        // One tap. Nothing is confirmed twice (Dan 2026-12-31).
                        onClick: () => void claimToBank(managementClaimTarget),
                      },
                    }
                  : undefined
              }
              className={styles.actionForm}
            >
              <div className={styles.glass}>
                <button
                  type="button"
                  className={styles.actionsBack}
                  disabled={claimingId !== null || mgmtClaiming}
                  onClick={returnToCashierActions}
                >
                  Back To Cashier Actions
                </button>
                {/* Staff reclaim eligible member wallets at any time. Agents
                    also reclaim their own personal wallets at any time; other
                    member claims keep the original-send window below. */}
                {myRole === 'owner' && clubUuid && user?.id && (
                  <OwnerWalletClaims
                    key={user.id + clubUuid}
                    clubId={clubUuid}
                    memberName={(id) => rosterById.get(id)?.name}
                    actionClassName={styles.claimAll}
                    autoExpandKey={ownerClaimsAutoExpand}
                    selectedClubId={clubUuid}
                    selectedHolderId={managementClaimTarget?.userId ?? null}
                    selectedSource={managementClaimTarget ? mgmtClaimSource : null}
                    onOpenClaimsChange={setOpenOwnerClaims}
                  />
                )}
                {managementClaimTarget && (
                  <>
                    {/* ONE TAP UNDOES A SEND (Dan 2026-12-31). A send of the
                        viewer's own to this member that is still inside its
                        window is taken back whole, from the wallet it went
                        into, by its own button. No wallet to choose, no amount
                        to type. */}
                    {stillClaimable
                      .filter(
                        (row) =>
                          row.to_user_id === managementClaimTarget.userId && row.remaining > 0
                      )
                      .map((row) => {
                        const left = secondsLeftFor(row);
                        const seconds = left % 60;
                        const clock = `${Math.floor(left / 60)}:${seconds < 10 ? '0' : ''}${seconds}`;
                        const wallet =
                          row.destination === 'promo_wallet'
                            ? 'Promo Wallet'
                            : row.destination === 'agent_wallet'
                              ? 'Agent Wallet'
                              : 'Player Wallet';
                        return (
                          <button
                            key={row.transaction_id}
                            type="button"
                            className={styles.claimAll}
                            data-undo-send={row.transaction_id}
                            disabled={
                              !isOnline ||
                              claimingId !== null ||
                              mgmtClaiming ||
                              cashierAuthorityBlocked
                            }
                            onClick={() => void claimBack(row)}
                          >
                            {claimingId === row.transaction_id
                              ? 'Working...'
                              : `Take Back ${formatWalletChips(row.remaining)} Sent To Their ${wallet} · ${clock} Left`}
                          </button>
                        );
                      })}
                    <CashierPlayerCard
                      row={managementClaimTarget}
                      balanceLabel={CLAIM_SOURCE_LABELS[mgmtClaimSource]}
                      walletBalance={claimWalletBalance}
                      walletControl={
                        <select
                          className={styles.walletSelect}
                          aria-label="Claim From"
                          value={mgmtClaimSource}
                          disabled={mgmtClaiming}
                          onChange={(event) => {
                            claimSourceSettledFor.current = claimWalletKey;
                            setMgmtClaimSource(event.target.value as ClaimSource);
                            setMgmtClaimAmount('');
                          }}
                        >
                          {claimSourceOptions.map((wallet) => {
                            const balance =
                              claimWalletRead?.key === claimWalletKey
                                ? claimWalletRead.balances[wallet]
                                : undefined;
                            return (
                              <option key={wallet} value={wallet}>
                                {CLAIM_SOURCE_LABELS[wallet]}:{' '}
                                {balance === undefined ? 'Unavailable' : formatWalletChips(balance)}
                              </option>
                            );
                          })}
                        </select>
                      }
                    />
                    <label className={styles.entryRow}>
                      <span className={styles.entryRowSlot}>Return To</span>
                      <span className={styles.entryRowPlate}>
                        <select
                          className={styles.walletSelect}
                          aria-label="Claim Back To"
                          value={claimDestination}
                          disabled={mgmtClaiming}
                          onChange={(event) =>
                            setMgmtClaimDestination(event.target.value as ClaimDestination)
                          }
                        >
                          {claimDestinations.map((wallet) => (
                            <option key={wallet} value={wallet}>
                              {CLAIM_DESTINATION_LABELS[wallet]}
                            </option>
                          ))}
                        </select>
                      </span>
                    </label>
                    <p className={styles.modalHint}>
                      {mgmtClaimSource === 'member_promo_wallet'
                        ? 'Member Promo Chips Return To The Club Promo Wallet.'
                        : mgmtClaimSource === 'promo_wallet'
                          ? 'Promo Chips Return Only To Your Promo Wallet Or The Club Promo Wallet.'
                          : `Claimed Chips Go To ${claimDestinationLabel}.`}
                    </p>
                    {ownerQueuedClaim && breakFrozen && (
                      <p className={styles.modalHint}>
                        Claims Submitted During Maintenance Collect After Play Resumes.
                      </p>
                    )}
                    {activeOpenClaim && (
                      <p className={styles.modalHint} role="status">
                        {ownerClaimReplacesMessage(activeOpenClaim)}
                      </p>
                    )}
                    {ownerQueuedClaim &&
                      claimPlan &&
                      (claimPlan.missing > 0 || claimWaitsForChips) && (
                        <label className={styles.modalHint}>
                          <input
                            type="checkbox"
                            checked={claimWaitsForChips}
                            disabled={mgmtClaiming}
                            onChange={(event) => setClaimWaitsForChips(event.target.checked)}
                          />{' '}
                          Also Take The Rest When Chips Return To Their{' '}
                          {CLAIM_SOURCE_LABELS[mgmtClaimSource]}
                        </label>
                      )}
                    {!breakFrozen && claimPlanPreview && (
                      <p className={styles.modalHint} role="status">
                        {claimPlanPreview}
                      </p>
                    )}
                    {!claimPlanPreview && claimAlternative && (
                      <p className={styles.modalHint} role="status">
                        {claimAlternativeText}
                      </p>
                    )}
                    {claimLimit && (
                      <p className={styles.modalHint} role={claimLimit.over ? 'alert' : 'status'}>
                        {claimLimit.message}
                      </p>
                    )}
                    {claimWalletError && (
                      <div className={styles.modalHint} role="alert">
                        {claimWalletError}{' '}
                        <button
                          type="button"
                          className={styles.retryBtn}
                          disabled={mgmtClaiming}
                          onClick={() => setClaimWalletReload((value) => value + 1)}
                        >
                          Retry
                        </button>
                      </div>
                    )}

                    <label className={styles.entryRow}>
                      <span className={styles.entryRowSlot}>Amount</span>
                      <span className={styles.entryRowPlate}>
                        <input
                          className={styles.entryInput}
                          type="text"
                          inputMode="decimal"
                          min={0}
                          step="0.01"
                          aria-label="Claim Back Amount"
                          value={formatCashierAmountInput(mgmtClaimAmount)}
                          disabled={mgmtClaiming}
                          onChange={(event) =>
                            setMgmtClaimAmount(cashierAmountInputValue(event.target.value))
                          }
                          placeholder="Enter Amount"
                          autoFocus
                        />
                      </span>
                    </label>
                    <button
                      type="button"
                      className={styles.claimAll}
                      disabled={mgmtClaiming || claimAllBalance === null || claimAllBalance <= 0}
                      onClick={() => setMgmtClaimAmount(ownerClaimExactInput(claimAllBalance ?? 0))}
                    >
                      Claim All{' '}
                      {claimAllBalance === null
                        ? 'Unavailable'
                        : formatWalletChips(claimAllBalance)}
                    </button>
                  </>
                )}
                {!managementClaimTarget && canHoldAgentWallet(myRole) && user?.id && (
                  <button
                    type="button"
                    className={styles.claimAll}
                    disabled={mgmtClaiming || Boolean(claimingId)}
                    onClick={() => setClaimRecipient(user.id)}
                  >
                    Claim From My Wallets
                  </button>
                )}
                {managementClaims && !managementClaimTarget && (
                  <div>
                    <label className={styles.entryRow}>
                      <span className={styles.entryRowSlot}>Member</span>
                      <input
                        type="search"
                        autoComplete="off"
                        spellCheck={false}
                        className={styles.entryInput}
                        aria-label="Find A Member To Claim From"
                        placeholder="Search Name Or Player Number"
                        value={memberClaimSearch}
                        onChange={(event) => setMemberClaimSearch(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Escape' && memberClaimSearch) {
                            event.preventDefault();
                            event.stopPropagation();
                            setMemberClaimSearch('');
                          }
                        }}
                      />
                    </label>
                    {extendedClaimSearch.loading && (
                      <p className={styles.modalHint}>Searching Member Wallets...</p>
                    )}
                    {extendedClaimSearch.error && (
                      <p className={styles.modalHint} role="alert">
                        Wallet Search Is Unavailable. Edit Your Search To Retry.
                      </p>
                    )}
                    {memberClaimSearch.trim() &&
                      !memberSearchResults.length &&
                      !extendedClaimSearch.loading &&
                      !extendedClaimSearch.error && (
                        <p className={styles.modalHint}>No Matching Member</p>
                      )}
                    {memberSearchResults.map((row) => (
                      <button
                        className={styles.claimAll}
                        type="button"
                        key={row.userId}
                        onClick={() => {
                          setExternalClaimMember({ club: clubUuid, actor: user?.id, row });
                          setClaimRecipient(row.userId);
                        }}
                      >
                        {row.name} {row.playerNumber ? `#${row.playerNumber}` : ''}
                      </button>
                    ))}
                  </div>
                )}
                {!managementClaimTarget && reversibleLoading && (
                  <div className={styles.empty}>Reading Your Recent Sends...</div>
                )}
                {!managementClaimTarget && !reversibleLoading && reversibleError && (
                  <div className={styles.empty} role="alert">
                    {reversibleError}{' '}
                    <button
                      type="button"
                      className={styles.retryBtn}
                      onClick={() => void loadReversible()}
                    >
                      Retry
                    </button>
                  </div>
                )}
                {!managementClaimTarget &&
                  !reversibleLoading &&
                  !reversibleError &&
                  !managementClaims &&
                  stillClaimable.filter(
                    (row) => !claimRecipient || row.to_user_id === claimRecipient
                  ).length === 0 && (
                    <div className={styles.empty}>
                      {
                        'Nothing Is Still Inside Its Ten Minute Window. Ask The Player To Request A Cash Out.'
                      }
                    </div>
                  )}
                {!managementClaimTarget &&
                  !reversibleLoading &&
                  !reversibleError &&
                  stillClaimable.length > 0 && (
                    <div className={styles.claimList}>
                      {stillClaimable
                        .filter((row) => !claimRecipient || row.to_user_id === claimRecipient)
                        .map((row) => {
                          // The countdown is the DATABASE's own seconds_left, counted
                          // down by a monotonic stopwatch rather than by the phone's
                          // clock. The decision is never the phone's either:
                          // fn_agent_wallet_claim_back re-checks reversible_until and
                          // refuses a late claim outright.
                          const left = secondsLeftFor(row);
                          const mm = Math.floor(left / 60);
                          // padStart on a CLOCK, not on an amount - "9:05 Left", not
                          // "9:5". Chip figures on this page all go through fmt().
                          const ss = String(left % 60).padStart(2, '0');
                          return (
                            <div className={styles.claimRow} key={row.transaction_id}>
                              <label className={styles.claimReturnChoice}>
                                Return To
                                <select
                                  aria-label={`Return Wallet For ${row.to_name}`}
                                  value={
                                    claimReturnWallets(row.destination, myRole).includes(
                                      mgmtClaimDestination
                                    )
                                      ? mgmtClaimDestination
                                      : claimReturnWallets(row.destination, myRole)[0]
                                  }
                                  disabled={claimingId !== null}
                                  onChange={(event) =>
                                    setMgmtClaimDestination(event.target.value as ClaimDestination)
                                  }
                                >
                                  {claimReturnWallets(row.destination, myRole).map((wallet) => (
                                    <option key={wallet} value={wallet}>
                                      {CLAIM_DESTINATION_LABELS[wallet]}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              <img
                                className={styles.modalTargetAvatar}
                                src={getAvatarWithFallback(
                                  rosterById.get(row.to_user_id)?.avatarUrl,
                                  row.to_user_id,
                                  row.to_name || '?',
                                  44
                                )}
                                alt=""
                                onError={handleAvatarImageError}
                              />
                              <div className={styles.rowInfo}>
                                <span className={styles.rowName}>{row.to_name}</span>
                                <span className={styles.rowSub}>
                                  {row.destination === 'promo_wallet'
                                    ? 'Promo Wallet'
                                    : row.destination === 'agent_wallet'
                                      ? 'Agent Wallet'
                                      : 'Player Wallet'}{' '}
                                  &middot; {mm}:{ss} Left
                                </span>
                              </div>
                              <span className={styles.rowBalance}>
                                {formatWalletChips(row.remaining)}
                              </span>
                              <button
                                className={`${styles.reqBtn} ${styles.reqBtnGo}`}
                                disabled={
                                  !isOnline || claimingId !== null || cashierAuthorityBlocked
                                }
                                onClick={() => void claimBack(row)}
                              >
                                {claimingId === row.transaction_id ? 'Working...' : 'Claim Back'}
                              </button>
                            </div>
                          );
                        })}
                    </div>
                  )}
                {!managementClaimTarget && (
                  <div className={styles.modalActions}>
                    <button
                      type="button"
                      className={styles.closeBtn}
                      disabled={claimingId !== null}
                      onClick={() => setClaimOpen(false)}
                    >
                      Close
                    </button>
                  </div>
                )}
              </div>
            </CashierActionForm>
          </div>
        </div>
      )}
    </div>
  );
}

const transferGlyphs = {
  clear: 'M5 5l14 14M19 5 5 19',
  send: 'M4 15v5h16v-5M12 15V3m-4 4 4-4 4 4',
  claim: 'M9 4 4 9l5 5M4 9h10a5 5 0 0 1 0 10h-3',
  ticket: 'M3 6h18v4a2 2 0 1 0 0 4v4H3v-4a2 2 0 1 0 0-4zm11 0v2m0 3v2m0 3v2',
  more: 'M3 12h1m7 0h1m7 0h1',
  down: 'M5 9l7 7 7-7',
  next: 'M9 5l7 7-7 7',
  alert: 'M12 3 1 21h22zM12 9v5m0 2v1',
  search: 'M17 10a7 7 0 1 0-14 0 7 7 0 0 0 14 0zm-2 5 6 6',
  filter: 'M2 5h3m4 0h13M2 12h13m4 0h3M2 19h5m4 0h11M5 3h4v4H5zM15 10h4v4h-4zM7 17h4v4H7z',
};

function TransferGlyph({ icon }: { icon: keyof typeof transferGlyphs }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={transferGlyphs[icon]} />
    </svg>
  );
}
