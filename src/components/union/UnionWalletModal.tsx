/**
 *  UNION WALLET MODAL — open a union wallet, send funds to any union member or club
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Dan 2026-08-22: "WHEN OWNER, CO OWNER OR ADMIN CLICKS ON ANY OF THE WALLETS
 * IT SHOULD OPEN UP, AND THEY BE ABLE TO SEND CHIPS, DIAMONDS OR PROMO FUNDS
 * TO ANY MEMBER OF THE UNION."
 *
 * Dan 2026-08-27: "pull and send chips to any club, club wallet, player wallet
 * or agent wallet from the union bank wallet, or promo wallet"
 *
 * Dan 2026-09-05: "MAKE SURE YOU ADD AND HAVE A TRANSACTION LEDGER ATTACHED TO
 * EVERY PROMO WALLET." Every wallet this modal opens now carries a Ledger tab
 * read from fn_promo_wallet_ledger (scope 'union', any wallet column).
 *
 * The member list is the union-wide roster (fn_union_player_directory): every
 * player of every member club, with their role. We also fetch union_clubs to
 * support sending to and clawing back from clubs.
 *
 * The BBJ wallet is a jackpot reserve — fn_union_chip_integrity_check audits
 * it — so it is not offered as a chip SOURCE. Opening it still gives the full
 * send flow, drawing on the main bank instead.
 *
 * ── A CLUB SEND GOES WHERE THE OPEN WALLET SAYS IT GOES (2026-09-05, binding) ──
 *
 * On 2026-09-05 02:51 UTC Dan opened THIS modal on the Promo Wallet, picked
 * Club JAQK and then SHARK CLUB, and sent 5,000 to each. Both went through
 * `unionApi.sendToClub` (fn_union_send_to_club_atomic), which only knows one
 * route: union BANK -> club BANK. The chips left the wrong union wallet and
 * landed in the wrong club wallet, stamped "Promo Wallet to club". Nothing
 * reached a promo account and Dan reported the chips as missing.
 *
 * So a club target is routed by `clubSendRoute` below, which a law test pins:
 *   promo wallet, or Promo kind  -> unionApi.promoSend(..., 'club', clubId)
 *                                   union promo wallet -> club Promo Wallet
 *   union bank / BBJ, Chips kind -> unionApi.sendToClub
 *                                   union bank -> Club Bank
 *   rake wallet                  -> refused here (no rake -> club route exists;
 *                                   the old code silently drew on the bank)
 *   diamonds                     -> not offered (issued only by the Mint, DR2)
 * A refused route is a sentence on screen, never a silent substitution.
 */

import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import { supabase } from '../../lib/supabase';
import { resolveClubLogoUrl } from '../../utils/clubLogo';
import { readUnionDirectory } from '../../services/unionDirectory';
import { useAuthUser } from '../../hooks/useAuthUser';
import { useIsMounted } from '../../hooks/useIsMounted';
import { reportError } from '../../utils/errorReporter';
import {
  confirmDuplicateScopedMovement,
  getRecentScopedMovementAgeMs,
  recordRecentCashierSend,
} from '../../services/cashierDuplicateSendGuard';
import { isConfirmHostMounted } from '../common/confirmDialog';
import { playerDisplayName } from '../../utils/playerDisplayName';
import { fmt, formatWalletChips } from '../../utils/format';
import { unionApi } from '../../services/UnionApiService';
import { classifyCashierRpcFailure } from '../../services/CashierResilience';
import { isPlatformFrozenError, PLATFORM_FROZEN_MESSAGE } from '../../utils/platformFrozen';
import { safeErrorMessage } from '../../utils/safeErrorMessage';
import {
  acknowledgeDurableUnionWalletOperation,
  reserveDurableUnionWalletOperation,
  unionWalletIntentSignature,
  type UnionWalletIntentScope,
} from '../../services/UnionWalletRecovery';
import {
  clubSendRoute,
  clubPullRoute,
  unionSendSource,
  UNION_WALLET_COLUMN,
  type UnionSendKind,
} from './unionWalletRoutes';
import { CashierDialogFrame } from '../wallet/CashierDialogFrame';
import { WalletDesk, WalletDeskHeading, WalletDeskRow } from '../wallet/WalletDesk';
import '../wallet/WalletDesk.css';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { enumToTitleCase, titleCase } from '../../utils/titleCase';
import {
  pullableFrom,
  readUnionClubBalances,
  type UnionClubBalance,
} from '../../services/unionClubBalances';
import { useOptionalToast } from '../common/Toast';
import { useCashierMintScope } from '../../hooks/useCashierMintScope';
import './UnionWalletModal.css';
import UnionTreasuryLog, { type TreasuryLogWallet } from './UnionTreasuryLog';
import { chipCents, exactChipFigure } from '../../utils/cashierAmount';
import {
  CLAIM_SOURCE_LABELS,
  OWNER_CLAIM_SOURCES,
  claimAlternativeMessage,
  findOpenOwnerClaim,
  fundedClaimAlternative,
  instantClaimPreview,
  isOpenClaimExistsRefusal,
  ownerClaimAmount,
  ownerClaimCents,
  ownerClaimReceipt,
  ownerClaimReplacesMessage,
  planInstantClaim,
  preferredClaimSource,
  type ClaimSource,
  type OpenOwnerClaimSummary,
  type OwnerClaimWalletSource,
} from '../../services/ownerWalletClaim';
import OwnerWalletClaims from '../wallet/OwnerWalletClaims';
import PromoPlayThroughHelp from '../wallet/PromoPlayThroughHelp';

// Keep this union explicit at the UI boundary. Static release certification
// verifies that the reserve wallet remains a first-class, read-only modal key.
export type UnionWalletKey = 'chips' | 'rake' | 'bbj' | 'promo' | 'spin_reserve';

/** Which treasury log each wallet this desk opens shows (Dan 2026-11-02). */
const TREASURY_LOG_WALLET: Record<UnionWalletKey, TreasuryLogWallet> = {
  chips: 'union_bank',
  rake: 'rake_treasury',
  bbj: 'backup_bbj',
  promo: 'promo',
  spin_reserve: 'spins_treasury',
};

/** "The Felt Society" stays "The Felt Society", never "The The Felt Society". */
export function theClub(name: string): string {
  return /^the\s/i.test(name.trim()) ? name.trim() : `The ${name.trim()}`;
}

export interface UnionWalletModalProps {
  isOpen: boolean;
  onClose: () => void;
  unionId: string;
  walletKey: UnionWalletKey;
  walletLabel: string;
  /** null when the opener could not read it. Never 0 for unread: a 0 refuses every send. */
  balance: number | null;
  /** Called after a successful send so the dashboard can refresh balances. */
  onSent?: () => void;
  onMint?: () => void;
}

interface RosterRow {
  user_id: string;
  username: string | null;
  display_name: string | null;
  avatar_url: string | null;
  club_id: string;
  club_name: string | null;
  member_role: string | null;
  member_status: string | null;
  hasAgentWallet?: boolean;
  claimOnly?: boolean;
  /** The member's player number: the exact handle the wallet read asks by. */
  player_number?: string | null;
}

/** Diamonds are issued only by the Mint (DR2, 2026-09-07): fn_union_send_to_member
    refuses that kind, so it is not offered here. */
const SEND_KINDS = ['chips', 'promo'] as const satisfies readonly UnionSendKind[];
type SendKind = (typeof SEND_KINDS)[number];
type Mode = 'send' | 'pull' | 'ledger';

const ROLE_ORDER: Record<string, number> = {
  owner: 0,
  co_owner: 1,
  admin: 2,
  super_agent: 3,
  agent: 4,
  member: 5,
};

const LEDGER_PAGE = 40;
/**
 * HOW AN AMOUNT MAY BE SPELLED (launch audit D-07 / D-15). The RPC takes
 * hundredths from a member send, whole chips from a club send and whole
 * diamonds; `Number()` alone accepted "10.005" (sent verbatim), "1e3" (a
 * thousand the typist never saw written out) and anything over the balance
 * (the plate lit, the server refused). The spelling is checked before the
 * value is.
 */
const CENT_AMOUNT = /^\d+(\.\d{1,2})?$/;
const WHOLE_AMOUNT = /^\d+$/;

interface LedgerRow {
  id: string;
  created_at: string;
  amount: number;
  direction: 'in' | 'out';
  category: string;
  notes: string | null;
  balance_after: number | null;
  counterparty_type: string | null;
  counterparty_name: string | null;
  actor_name: string | null;
}

interface LedgerTotals {
  in: number;
  out: number;
  net: number;
}

/* "Promo To Club" from "promo_to_club". Popup and label casing law.
 *
 * A LOCAL COPY OF THIS LIVED HERE UNTIL 2026-09-14 and it lower-cased the tail
 * of every word, so the ledger printed "Bbj Sweep" and "Mtt Fee" for
 * `bbj_sweep` and `mtt_fee`. `enumToTitleCase` is the house transform and it
 * knows the product's initialisms, which is exactly why there may only be one
 * of these (src/utils/titleCase.ts). */

/**
 * The union-wallet API refuses a note carrying ; ' " or a backslash
 * (SafeNotes in the World Hub contract). A club called "Dan's Room" would
 * otherwise turn a valid send into a 400 with nothing on screen to say why.
 */
const apiNote = (s: string) => s.replace(/[;'"\\]/g, '').slice(0, 500);

/**
 * A PULL BACK IS ONE TAP (Dan, 2026-12-31: "TRANSACTIONS SHOULD BE INSTANT AND
 * NOT HAVE ALL THE EXTRA STEPS, OR RELEASE BUTTONS ... AUTO SEND, AUTO TAKE
 * BACK"). What one tap of the union owner's Pull does, decided from the
 * balances this sheet read when it opened. A member pull is planned by
 * `planInstantClaim` (the chosen wallet, then the member's other chip wallet);
 * a club pull takes what that one club wallet holds. `waits` is above zero only
 * when the owner ticked "Also Take The Rest". A step that was not asked to wait
 * never leaves a claim open behind it.
 */
interface OwnerPullStep {
  source: OwnerClaimWalletSource;
  amount: number;
  waits: number;
}
interface OwnerPullPlan {
  steps: OwnerPullStep[];
  /** Asked for, held by no wallet, and not waited for. */
  missing: number;
  /** One step for exactly the typed amount: it keeps the typed spelling. */
  whole: boolean;
}
const CLUB_PULL_LABELS = {
  club_bank: 'Club Bank',
  club_promo_wallet: 'Club Promo Wallet',
} as const;
const pullSourceLabel = (source: OwnerClaimWalletSource): string =>
  source === 'club_bank' || source === 'club_promo_wallet'
    ? CLUB_PULL_LABELS[source]
    : CLAIM_SOURCE_LABELS[source];
const centsFigure = (cents: bigint): string =>
  exactChipFigure(`${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}`);

const definitiveRefusal = (message: string): Error & { definitive: true } =>
  Object.assign(new Error(message), { definitive: true as const });

/**
 * A RESOLVED `error` IS NOT ALWAYS A REFUSAL (cashier launch round 2,
 * 2026-10-09; .agent-logs/C5-probe-union-transport). supabase-js does not
 * reject when fetch() fails: it resolves `{ data: null, error: { code: '' },
 * status: 0 }`, and a gateway 5xx, a 408/409/425/429 or an abort can arrive
 * after the function committed. Every one of those used to be thrown as
 * `definitiveRefusal`, which retired the operation id, so the operator's retry
 * of a send the server had already made went out under a NEW id and moved the
 * money twice. Only a SQL refusal carried on a 4xx is definitive (the shared
 * cashier classifier, launch brief rule 8); anything else keeps the id, and the
 * server answers the repeat with the original receipt (`replayed`).
 */
const UNION_OUTCOME_UNKNOWN =
  'Outcome Not Yet Confirmed. Repeat The Same Move To Confirm It. It Cannot Run Twice.';
const rpcFailure = (
  error: { message?: string } | null,
  status: number | null | undefined,
  refusal: string
): Error =>
  // Maintenance break refusal (2026-10-16): name the break, but keep the
  // operation id (not `definitive`), so a repeat can only ever replay.
  isPlatformFrozenError(error)
    ? new Error(PLATFORM_FROZEN_MESSAGE)
    : classifyCashierRpcFailure(error, status) === 'refused'
      ? definitiveRefusal(error?.message || refusal)
      : new Error(UNION_OUTCOME_UNKNOWN);

/** Ledger money: whole chips print whole (5,000), cents print only when held (32,482.58). */
const money = (n: number | null | undefined) =>
  Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

const when = (iso: string) =>
  new Date(iso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

export function UnionWalletModal({
  isOpen,
  onClose,
  unionId,
  walletKey,
  walletLabel,
  balance,
  onSent,
  onMint,
}: UnionWalletModalProps) {
  const { user } = useAuthUser();
  const isMounted = useIsMounted();
  const [ownerClaimsAutoExpand, setOwnerClaimsAutoExpand] = useState(0);
  useEffect(() => {
    if (!isOpen) {
      setOwnerClaimsAutoExpand(0);
      setSearch('');
    }
  }, [isOpen]);
  const [mode, setMode] = useState<Mode>('send');
  /** The amount sheet over the desk: open for a send or a pull, else closed. */
  const [sheetOpen, setSheetOpen] = useState(false);
  /** The union's own logo leads the desk, as the club's leads the Cashier. */
  const [unionLogo, setUnionLogo] = useState<string | null>(null);
  const [clubs, setClubs] = useState<Array<{ id: string; name: string }>>([]);
  const [roster, setRoster] = useState<RosterRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [directoryError, setDirectoryError] = useState<string | null>(null);
  const [directoryReload, setDirectoryReload] = useState(0);
  /** Club Bank / Promo balances by club id (union owner and union leads only). */
  const [clubBalances, setClubBalances] = useState<Map<string, UnionClubBalance>>(() => new Map());
  const [balanceReload, setBalanceReload] = useState(0);
  const directoryLoadVersion = useRef(0);
  const [search, setSearch] = useState('');
  const [claimSearchClub, setClaimSearchClub] = useState('');
  const [claimMatches, setClaimMatches] = useState<RosterRow[]>([]);
  const [claimSearchState, setClaimSearchState] = useState<'loading' | 'ready' | 'error'>('ready');
  const [target, setTarget] = useState<
    | { type: 'member'; data: RosterRow }
    | { type: 'club'; data: { id: string; name: string } }
    | null
  >(null);
  const [kind, setKind] = useState<SendKind>(walletKey === 'promo' ? 'promo' : 'chips');
  const [amount, setAmount] = useState('');
  const [claimSource, setClaimSource] = useState<ClaimSource>('player_wallet');
  const [openOwnerClaims, setOpenOwnerClaims] = useState<OpenOwnerClaimSummary[]>([]);
  /** Each opening of the pull sheet is its own balance read (never the last one's). */
  const [pullOpening, setPullOpening] = useState(0);
  const [memberWalletReload, setMemberWalletReload] = useState(0);
  const [memberWalletRead, setMemberWalletRead] = useState<{
    key: string;
    balances: Partial<Record<ClaimSource, number>>;
    hasAgentWallet: boolean | null;
    error: string | null;
  } | null>(null);
  /** Off unless the owner ticks it: a remainder never waits on its own. */
  const [claimWaitsForChips, setClaimWaitsForChips] = useState(false);
  const claimSourceSettledFor = useRef<string | null>(null);
  /** The plan the Pull plate, the preview line and the pull itself all read. */
  const ownerPullPlanRef = useRef<OwnerPullPlan | null>(null);
  const [ownedUnion, setOwnedUnion] = useState<{ id: string; owner: string } | null>(null);
  const ownUnion = Boolean(user?.id && ownedUnion?.id === unionId && ownedUnion.owner === user.id);
  const memberClaimDestination =
    walletKey === 'chips' ? 'union_bank' : walletKey === 'promo' ? 'union_promo_wallet' : null;
  const [busy, setBusy] = useState(false);
  /** Synchronous guard for two taps that arrive before React paints `busy`. */
  const busyRef = useRef(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const toast = useOptionalToast();
  const [liveBalance, setLiveBalance] = useState(balance);
  const [reserveLedger, setReserveLedger] = useState<
    Array<{
      id: string;
      amount: number;
      direction: string;
      tx_type: string;
      notes: string | null;
      balance_after: number | null;
      created_at: string;
    }>
  >([]);
  const [ledger, setLedger] = useState<LedgerRow[]>([]);
  const [ledgerTotal, setLedgerTotal] = useState(0);
  const [ledgerTotals, setLedgerTotals] = useState<LedgerTotals | null>(null);
  const [ledgerLoading, setLedgerLoading] = useState(false);
  const [ledgerError, setLedgerError] = useState<string | null>(null);
  /** An unread reserve is not an empty one. */
  const [reserveState, setReserveState] = useState<'loading' | 'ready' | 'error'>('loading');
  /** Newest ledger request wins (launch audit D-06): a page still travelling
      for the previous wallet must not paint under the next wallet's eyebrow. */
  const ledgerSeq = useRef(0);

  const chipSource = walletKey === 'rake' ? 'rake' : walletKey === 'promo' ? 'promo' : 'chips';

  const requestClose = useCallback(() => {
    if (busyRef.current) {
      setNotice({ ok: false, text: 'Wait For The Current Money Move To Finish.' });
      return;
    }
    onClose();
  }, [onClose]);

  /** Escape and the sheet's Back plate close the amount sheet first, then the desk. */
  const closeSheet = useCallback(() => {
    if (busyRef.current) {
      setNotice({ ok: false, text: 'Wait For The Current Money Move To Finish.' });
      return;
    }
    setSheetOpen(false);
    setNotice(null);
    setAmount('');
    setOwnerClaimsAutoExpand(0);
  }, []);
  const sheetOpenRef = useRef(false);
  sheetOpenRef.current = sheetOpen;

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (sheetOpenRef.current) closeSheet();
      else requestClose();
    };
    window.addEventListener('keydown', onKey);
    /* The page behind stops scrolling while the sheet is up, as every other
       money dialog already does (launch audit D-11). */
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [isOpen, requestClose, closeSheet]);

  useEffect(() => {
    if (!isOpen || !unionId) return;
    let live = true;
    void supabase
      .from('clubs')
      .select('logo_url')
      .eq('id', unionId)
      .limit(1)
      .then(({ data, error }) => {
        if (!live) return;
        if (error) {
          reportError(error, 'UnionWalletModal.union_logo_load_failed');
          return;
        }
        const row = (Array.isArray(data) ? data[0] : null) as { logo_url?: string | null } | null;
        setUnionLogo(resolveClubLogoUrl(row?.logo_url));
      });
    return () => {
      live = false;
    };
  }, [isOpen, unionId]);

  useEffect(() => {
    let active = true;
    setOwnedUnion(null);
    if (!isOpen || !unionId || !user?.id || !memberClaimDestination) return;
    void (async () => {
      try {
        const { data, error } = await supabase
          .from('unions')
          .select('owner_id')
          .eq('id', unionId)
          .limit(1);
        if (error) throw error;
        const owner = data?.[0]?.owner_id;
        if (active && owner === user.id) setOwnedUnion({ id: unionId, owner });
      } catch (error) {
        if (active) reportError(error, 'UnionWalletModal.owner_lookup_failed');
      }
    })();
    return () => {
      active = false;
    };
  }, [isOpen, unionId, user?.id, memberClaimDestination]);

  /* Tab stays inside the sheet, focus lands on its first control and returns
     to the wallet row that opened it (launch audit D-11). */
  const panelRef = useFocusTrap<HTMLDivElement>(isOpen);
  /* The amount sheet holds Tab on its own while it is up: the desk behind it
     is inert, and the sheet's trap sits on top of the desk's (the shared hook
     answers only the newest trap), so Tab never walks back onto covered rows.
     Closing it returns focus to the dock word that opened it. */
  const sheetTrapRef = useFocusTrap<HTMLDivElement>(
    isOpen && walletKey !== 'spin_reserve' && sheetOpen
  );

  const readOnly = walletKey === 'spin_reserve';

  useEffect(() => {
    if (!isOpen) return;
    const loadVersion = ++directoryLoadVersion.current;
    const isCurrent = () => directoryLoadVersion.current === loadVersion;
    setNotice(null);
    setDirectoryError(null);
    setTarget(null);
    setClaimSearchClub('');
    setAmount('');
    setMode('send');
    setSheetOpen(false);
    setLiveBalance(balance);
    setKind(walletKey === 'promo' ? 'promo' : 'chips');
    setLedger([]);
    setLedgerTotal(0);
    setLedgerTotals(null);
    setLedgerError(null);
    ++ledgerSeq.current;

    if (readOnly) {
      setReserveLedger([]);
      setReserveState('loading');
      void supabase
        .from('union_wallet_transactions')
        .select('id, amount, direction, tx_type, notes, balance_after, created_at')
        .eq('union_id', unionId)
        .eq('wallet', 'spin_reserve_wallet')
        .order('created_at', { ascending: false })
        .limit(25)
        .then(({ data, error }) => {
          if (!isCurrent()) return;
          if (error) {
            reportError(error, 'UnionWalletModal.reserve_ledger_load_failed');
            setReserveState('error');
            return;
          }
          setReserveLedger((data as typeof reserveLedger) || []);
          setReserveState('ready');
        });
      setRoster([]);
      setClubs([]);
      setLoading(false);
      const reserveVersion = directoryLoadVersion;
      return () => {
        if (isCurrent()) ++reserveVersion.current;
      };
    }
    setReserveLedger([]);

    setLoading(true);
    void Promise.all([
      /* fn_union_player_directory, read past the API's 1,000-row cap. */
      readUnionDirectory<RosterRow>(unionId),
      // Read identity only: club financial columns are intentionally protected.
      supabase.from('union_clubs').select('club_id, clubs:club_id(name)').eq('union_id', unionId),
    ])
      .then(([rosterRes, clubsRes]) => {
        if (!isCurrent()) return;
        const failures: string[] = [];
        if (rosterRes.error) {
          reportError(rosterRes.error, 'UnionWalletModal.roster_load_failed');
          failures.push('Union Roster');
          setRoster([]);
        } else {
          setRoster((rosterRes.data as RosterRow[]) || []);
        }

        if (clubsRes.error) {
          reportError(clubsRes.error, 'UnionWalletModal.clubs_load_failed');
          failures.push('Club Wallets');
          setClubs([]);
        } else {
          const enriched = (clubsRes.data || []).map((uc: any) => ({
            id: uc.club_id,
            name: uc.clubs?.name || 'Unknown Club',
          }));
          setClubs(enriched);
        }
        setDirectoryError(failures.length > 0 ? `Could Not Load ${failures.join(' And ')}.` : null);
      })
      .catch((error) => {
        if (!isCurrent()) return;
        reportError(error, 'UnionWalletModal.directory_load_failed');
        setRoster([]);
        setClubs([]);
        setDirectoryError('Could Not Load The Union Wallet Directory.');
      })
      .finally(() => {
        if (isCurrent()) setLoading(false);
      });
    /* `balance` is deliberately NOT a dependency: onSent makes the dashboard
       reload and pass a fresh balance, and re-running this reset on that would
       wipe the success notice and the picked target the moment a send lands.
       The live figure comes from the send's own response instead. */

    const version = directoryLoadVersion;
    return () => {
      if (isCurrent()) ++version.current;
    };
    /* `balance` is deliberately left out (see above); `readOnly` is derived
       from `walletKey`, which is a dependency. */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, unionId, walletKey, user?.id, directoryReload]);

  /* CLUB BALANCES (Dan, 2026-10-21). Read separately from the directory so a
     refused or failed balance read never hides the clubs themselves: the rows
     still load and the figure is simply left off, never shown as 0. */
  useEffect(() => {
    if (!isOpen || readOnly || !unionId) {
      setClubBalances(new Map());
      return;
    }
    let live = true;
    readUnionClubBalances(unionId)
      .then((map) => {
        if (live) setClubBalances(map);
      })
      .catch((error) => {
        reportError(error, 'UnionWalletModal.club_balances_load_failed');
        if (live) setClubBalances(new Map());
      });
    return () => {
      live = false;
    };
  }, [isOpen, readOnly, unionId, directoryReload, balanceReload]);

  /* A confirmed movement changes a club's balance: read it again. */
  useEffect(() => {
    if (notice?.ok) setBalanceReload((value) => value + 1);
  }, [notice]);

  /**
   * THE LEDGER TAB. fn_promo_wallet_ledger scope 'union' reads
   * union_wallet_transactions for the open wallet's column, newest first, with
   * the club and the person on each row named. Same RPC the club promo wallet
   * uses, so a chip that leaves here can be found there under the same words.
   */
  const loadLedger = useCallback(
    async (offset: number) => {
      const seq = ++ledgerSeq.current;
      const current = () => isMounted.current && seq === ledgerSeq.current;
      setLedgerLoading(true);
      setLedgerError(null);
      try {
        const { data, error } = await supabase.rpc('fn_promo_wallet_ledger', {
          p_scope: 'union',
          p_scope_id: unionId,
          p_limit: LEDGER_PAGE,
          p_offset: offset,
          p_wallet: UNION_WALLET_COLUMN[walletKey],
        });
        if (error) throw error;
        if (!current()) return;
        const res = (Array.isArray(data) ? data[0] : data) as {
          authorized?: boolean;
          error?: string;
          total?: number;
          totals?: LedgerTotals;
          rows?: LedgerRow[];
        } | null;
        if (!res?.authorized) {
          setLedgerError(res?.error || 'The Ledger Is Not Available To You.');
          setLedger([]);
          return;
        }
        /* Totals and the count are computed for the FIRST page only (a
           million-row rake wallet does not re-sum on every Load More); a later
           page answers null for both and the figures already on screen stand. */
        if (offset === 0 || res.total != null) setLedgerTotal(Number(res.total) || 0);
        if (offset === 0 || res.totals) setLedgerTotals(res.totals ?? null);
        setLedger((prev) => (offset === 0 ? res.rows || [] : [...prev, ...(res.rows || [])]));
      } catch (e) {
        reportError(e, 'UnionWalletModal.ledger_load_failed');
        if (current()) setLedgerError('Could Not Load The Ledger.');
      } finally {
        if (current()) setLedgerLoading(false);
      }
    },
    [unionId, walletKey, isMounted]
  );

  useEffect(() => {
    if (!isOpen || readOnly || mode !== 'ledger') return;
    void loadLedger(0);
    return () => {
      ledgerSeq.current += 1;
    };
  }, [isOpen, readOnly, mode, loadLedger]);

  useEffect(() => {
    if (!isOpen || !ownUnion || !claimSearchClub) return;
    let active = true;
    setClaimMatches([]);
    setClaimSearchState('loading');
    const timer = window.setTimeout(async () => {
      try {
        const { data, error } = await supabase.rpc('fn_owner_claim_wallet_search', {
          p_club_id: claimSearchClub,
          p_query: search.trim(),
          p_union_id: unionId,
        });
        if (error || !Array.isArray(data)) throw error || new Error('Wallet Directory Unavailable');
        if (!active) return;
        const selectedClub = clubs.find((club) => club.id === claimSearchClub);
        setClaimMatches(
          data.map((row) => ({
            user_id: row.user_id,
            username: row.username,
            display_name: playerDisplayName(row),
            club_id: claimSearchClub,
            club_name: selectedClub?.name || null,
            avatar_url: null,
            member_role: row.role,
            member_status: row.status,
            hasAgentWallet: row.agent_wallet != null || row.promo_wallet != null,
            claimOnly: true,
            player_number: row.player_number == null ? null : String(row.player_number),
          }))
        );
        setClaimSearchState('ready');
      } catch (error) {
        if (!active) return;
        setClaimSearchState('error');
        reportError(error, 'UnionWalletModal.claim_search_failed');
      }
    }, 200);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [isOpen, ownUnion, unionId, claimSearchClub, search, clubs, directoryReload]);

  const filtered = useMemo(() => {
    if (ownUnion && claimSearchClub) return { clubs: [], roster: claimMatches };
    const q = search.trim().toLowerCase();

    const matchedClubs = q ? clubs.filter((c) => c.name.toLowerCase().includes(q)) : clubs;

    const matchedRoster = q
      ? roster.filter(
          (r) =>
            (r.display_name || '').toLowerCase().includes(q) ||
            (r.username || '').toLowerCase().includes(q) ||
            (r.club_name || '').toLowerCase().includes(q)
        )
      : roster;

    const sortedRoster = [...matchedRoster].sort(
      (a, b) =>
        (ROLE_ORDER[a.member_role || 'member'] ?? 9) - (ROLE_ORDER[b.member_role || 'member'] ?? 9)
    );

    return { clubs: matchedClubs, roster: sortedRoster };
  }, [clubs, roster, search, ownUnion, claimSearchClub, claimMatches]);

  const route = clubSendRoute(walletKey, kind);
  const pullRoute = clubPullRoute(walletKey);
  const clubRefusal =
    mode === 'send' && route.kind === 'refused'
      ? route.reason
      : mode === 'pull' && pullRoute.kind === 'refused'
        ? pullRoute.reason
        : null;

  /**
   * The sentence that refuses the typed amount, or null when it may go. One
   * reading for the plate, the blurb and the send itself, so the plate can
   * never be lit for a figure the send would refuse.
   *  - diamonds and club sends move in whole units (the union-wallet API
   *    contract FLOORS a club amount: 250.5 would leave as 250 while this
   *    screen subtracted 250.5);
   *  - a member send is hundredths, spelled plainly (no exponent, no third
   *    decimal, which the RPC would otherwise take verbatim);
   *  - a send never exceeds the wallet it spends, so "Would Hold" is never
   *    negative. Only the open wallet's figure is on this screen, so a send
   *    that spends another wallet is left to the server's own check.
   */
  const spendsOpenWallet = !target || unionSendSource(walletKey, kind, target.type) === walletKey;
  const amountRefusal = useMemo((): string | null => {
    const text = amount.trim();
    if (text === '' || !target || mode === 'ledger') return null;
    const amt = Number(text);
    if (!Number.isFinite(amt) || amt <= 0) return 'Enter An Amount Greater Than Zero.';
    if (target.type === 'club' && (mode !== 'pull' || !ownUnion)) {
      if (!WHOLE_AMOUNT.test(text)) return 'Club Sends Move In Whole Chips.';
    } else if (!CENT_AMOUNT.test(text)) {
      return 'Enter An Amount In Whole Cents.';
    }
    if (mode === 'send' && spendsOpenWallet && liveBalance !== null && amt > liveBalance)
      return `This Wallet Only Holds ${formatWalletChips(liveBalance)}.`;
    if (mode === 'pull' && target.type === 'club' && !ownUnion) {
      const held = clubBalances.get(target.data.id);
      if (held) {
        const promo = clubPullRoute(walletKey).kind === 'promo';
        const most = pullableFrom(held, promo);
        if (amt > most)
          return promo
            ? `This Club Promo Wallet Only Holds ${formatWalletChips(most)}.`
            : held.floor > 0
              ? `At Most ${formatWalletChips(most)} Can Be Pulled. The ${formatWalletChips(held.floor)} Opening Grant Stays In The Club.`
              : `This Club Bank Only Holds ${formatWalletChips(most)}.`;
      }
    }
    return null;
  }, [amount, target, mode, spendsOpenWallet, liveBalance, clubBalances, walletKey, ownUnion]);

  const send = useCallback(async () => {
    const text = amount.trim();
    const amt = Number(text);
    if (
      !target ||
      mode === 'ledger' ||
      !Number.isFinite(amt) ||
      amt <= 0 ||
      busy ||
      busyRef.current
    )
      return;
    if (mode === 'send' && target.type === 'member' && target.data.claimOnly) return;
    if (amountRefusal) {
      setNotice({ ok: false, text: amountRefusal });
      return;
    }
    if (mode === 'pull' && target.type === 'member' && (!ownUnion || !memberClaimDestination)) {
      setNotice({
        ok: false,
        text: 'Only The Union Owner Can Claim Into The Union Bank Or Promo Wallet.',
      });
      return;
    }
    const selectedRoute =
      mode === 'send' ? clubSendRoute(walletKey, kind) : clubPullRoute(walletKey);
    if (target.type === 'club' && selectedRoute.kind === 'refused') {
      setNotice({ ok: false, text: selectedRoute.reason });
      return;
    }
    if (!user?.id) {
      setNotice({ ok: false, text: 'Your Session Must Finish Loading Before Moving Funds.' });
      return;
    }
    const ownerClaim = mode === 'pull' && ownUnion && Boolean(memberClaimDestination);
    const ownerPlan = ownerClaim ? ownerPullPlanRef.current : null;
    if (ownerClaim && (!ownerPlan || ownerPlan.steps.length === 0)) {
      setNotice({
        ok: false,
        text: `${titleCase(
          target.type === 'member'
            ? target.data.display_name || target.data.username || 'Member'
            : target.data.name
        )} Holds No Chips To Pull Back Right Now.`,
      });
      return;
    }

    const exactAmount = mode === 'pull' && ownUnion ? ownerClaimAmount(text, amt) : amt;
    const intentScope: UnionWalletIntentScope = {
      userId: user.id,
      unionId,
      walletKey,
      signature: unionWalletIntentSignature({
        mode,
        targetType: target.type,
        targetId: target.type === 'member' ? target.data.user_id : target.data.id,
        kind: mode === 'pull' && ownUnion ? 'chips' : kind,
        amount: amt,
        sourceWallet:
          mode === 'pull' && target.type === 'member'
            ? `${target.data.club_id}:${claimSource}:${memberClaimDestination}:${exactAmount}`
            : mode === 'pull'
              ? ownUnion
                ? `owner:${selectedRoute.kind}:${exactAmount}`
                : selectedRoute.kind
              : kind === 'chips'
                ? chipSource
                : kind,
      }),
    };
    /* A confirmed movement toasts and closes the wallet (Dan, 2026-10-22):
       the operator never has to X off a finished pull or send. Refusals, any
       owner claim that still leaves a remaining balance due (queued or
       partially collected), and unknown outcomes stay on screen with their
       reason and expanded OwnerWalletClaims. */
    const directoryVersion = directoryLoadVersion.current;
    const isCurrentSend = () =>
      isMounted.current && directoryVersion === directoryLoadVersion.current;
    const outcome: { confirmed: string | null; partial: string | null; queued: string | null } = {
      confirmed: null,
      partial: null,
      queued: null,
    };
    const succeed = (text: string) => {
      outcome.confirmed = text;
      if (isCurrentSend()) setNotice({ ok: true, text });
    };
    const setLiveBalanceIfCurrent = (next: number | ((prev: number | null) => number | null)) => {
      if (isCurrentSend()) setLiveBalance(next);
    };
    busyRef.current = true;
    setBusy(true);
    setNotice(null);
    let opId: string | null = null;
    /** Chips an owner pull had already collected when a later step failed. */
    let ownerCollectedCents = 0n;
    const rpc = (name: string, args: Record<string, unknown>) => supabase.rpc(name, args);
    const acknowledge = async () => {
      if (!opId) return;
      try {
        await acknowledgeDurableUnionWalletOperation(intentScope, opId, rpc);
      } catch (error) {
        // Keep the server intent for safe replay. A confirmed movement stays
        // confirmed even if its acknowledgement response is interrupted.
        reportError(error, 'UnionWalletModal.intent_acknowledgement_failed');
      }
    };
    try {
      const unionTargetId = target.type === 'member' ? target.data.user_id : target.data.id;
      const unionTargetName =
        target.type === 'member'
          ? target.data.display_name || target.data.username || 'Member'
          : target.data.name;
      const unionDirection = mode === 'pull' ? 'union_pull' : 'union_send';
      const unionDestLabel =
        target.type === 'club'
          ? selectedRoute.kind === 'promo'
            ? 'Club Promo Wallet'
            : 'Club Bank'
          : kind === 'promo'
            ? 'Promo Wallet'
            : 'Player Wallet';
      // fn_union_send_to_member enforces a 20-second server suppression window
      // on identical member sends (scoped by p_kind: chips vs promo). Report the
      // remaining wait immediately instead of making the operator wait 3s and
      // click Send Anyway only to be suppressed.
      if (mode === 'send' && target.type === 'member' && isConfirmHostMounted()) {
        const recentAgeMs = getRecentScopedMovementAgeMs({
          scopeId: unionId,
          senderId: user.id,
          recipientId: unionTargetId,
          amount: amt,
          direction: 'union_send',
          kind,
        });
        if (recentAgeMs !== null && recentAgeMs < 20_000) {
          const waitSec = Math.max(1, Math.ceil((20_000 - recentAgeMs) / 1000));
          outcome.queued = `Nothing Moved. An Identical Send To ${unionTargetName} Was Recorded Seconds Ago. Wait ${waitSec}s To Send It Again.`;
          if (isCurrentSend()) {
            setNotice({ ok: false, text: outcome.queued });
            (toast?.warning ?? toast?.info)?.(outcome.queued);
          }
          return;
        }
      }
      const allowUnionDuplicate = await confirmDuplicateScopedMovement({
        scopeId: unionId,
        senderId: user.id,
        recipientId: unionTargetId,
        recipientName: unionTargetName,
        amount: amt,
        direction: unionDirection,
        walletLabel: unionDestLabel,
      });
      if (!allowUnionDuplicate || !isCurrentSend()) return;
      /* An owner pull reserves one operation id for each wallet it takes from,
         below. Every other move is one operation, reserved here. */
      if (!ownerClaim) {
        opId = await reserveDurableUnionWalletOperation(intentScope, rpc);
        if (!isCurrentSend()) return;
      }
      if (mode === 'send') {
        if (target.type === 'member') {
          const { data, error, status } = await supabase.rpc('fn_union_send_to_member', {
            p_union_id: unionId,
            p_target_user_id: target.data.user_id,
            p_kind: kind,
            p_amount: amt,
            p_source_wallet: kind === 'chips' ? chipSource : null,
            p_note: `${walletLabel} To ${target.data.display_name || target.data.username || 'Member'}`,
            p_op_id: opId,
          });
          const res = (data ?? {}) as {
            success?: boolean;
            error?: string;
            wallet_after?: number;
            destination?: string;
            duplicate_suppressed?: boolean;
          };
          if (error) throw rpcFailure(error, status, 'Union Send Failed');
          if (!res.success) throw definitiveRefusal(res.error || 'Union Send Failed');
          const who = target.data.display_name || target.data.username;
          const landed =
            res.destination === 'promo_float'
              ? ' Into Their Promo Float'
              : res.destination === 'agent_wallet'
                ? ' Into Their Agent Wallet'
                : res.destination === 'player_wallet'
                  ? ' Into Their Player Wallet'
                  : '';
          if (res.duplicate_suppressed) {
            /* SUCCESS WITH NOTHING MOVED (2026-12-22). The server answers an
               identical send inside 20 seconds this way, under any op id. It
               printed "Sent" and closed; it is a notice, and the sheet stays
               open with the operator's typed amount intact and no false reload. */
            outcome.queued = `Nothing Moved. An Identical Send To ${who} Was Recorded Seconds Ago. Wait Twenty Seconds To Send It Again.`;
            await acknowledge();
            if (isCurrentSend()) {
              setNotice({ ok: false, text: outcome.queued });
              (toast?.warning ?? toast?.info)?.(outcome.queued);
            }
            return;
          } else {
            succeed(
              `Sent ${fmt(amt)} ${kind === 'chips' ? 'Chips' : 'Promo Chips'} To ${who}.${landed ? landed + '.' : ''}`
            );
            recordRecentCashierSend({
              clubId: unionId,
              senderId: user.id,
              recipientId: target.data.user_id,
              amount: amt,
              destination: res.destination || (kind === 'promo' ? 'promo_wallet' : 'player_wallet'),
              direction: 'union_send',
            });
            if (res.wallet_after != null && spendsOpenWallet)
              setLiveBalanceIfCurrent(res.wallet_after);
          }
        } else {
          const r = clubSendRoute(walletKey, kind);
          if (r.kind === 'refused') throw new Error(r.reason);
          if (r.kind === 'promo') {
            /* THE PROMO ROUTE. Union promo wallet -> the club's PROMO WALLET
               (clubs.promo_balance), through fn_union_promo_send. Never the
               chip bank, never the club treasury: that is the 2026-09-05 bug. */
            const sent = (await unionApi.promoSend(
              unionId,
              amt,
              'club',
              target.data.id,
              apiNote(`${walletLabel} To ${target.data.name} Promo Wallet`),
              opId ?? undefined
            )) as { promoAfter?: number | null };
            succeed(`Sent ${fmt(amt)} Promo Chips Into ${theClub(target.data.name)} Promo Wallet.`);
            recordRecentCashierSend({
              clubId: unionId,
              senderId: user.id,
              recipientId: target.data.id,
              amount: amt,
              destination: 'club_promo_wallet',
              direction: 'union_send',
            });
            // The wallet's figure after the send, from the row that moved it,
            // rather than a subtraction on this screen.
            if (!spendsOpenWallet) {
              /* The union promo wallet moved, not the one on this desk. */
            } else if (typeof sent?.promoAfter === 'number')
              setLiveBalanceIfCurrent(sent.promoAfter);
            else setLiveBalanceIfCurrent((prev) => (prev === null ? null : prev - amt));
          } else {
            const sent = (await unionApi.sendToClub(
              unionId,
              target.data.id,
              amt,
              apiNote(`${walletLabel} To ${target.data.name} Club Bank`),
              opId ?? undefined
            )) as { unionBalanceAfter?: number | null };
            succeed(`Sent ${fmt(amt)} Chips Into ${theClub(target.data.name)} Club Bank.`);
            recordRecentCashierSend({
              clubId: unionId,
              senderId: user.id,
              recipientId: target.data.id,
              amount: amt,
              destination: 'club_bank',
              direction: 'union_send',
            });
            if (!spendsOpenWallet) {
              /* The union bank moved, not the wallet on this desk. */
            } else if (typeof sent?.unionBalanceAfter === 'number')
              setLiveBalanceIfCurrent(sent.unionBalanceAfter);
            else setLiveBalanceIfCurrent((prev) => (prev === null ? null : prev - amt));
          }
        }
      } else {
        if (target.type === 'club' && !ownUnion) {
          /* A PULL COMES BACK TO THE WALLET THAT IS OPEN. The promo wallet
             pulls from the club's Promo Wallet through
             fn_union_clawback_promo_from_club; the union bank pulls from the
             Club Bank through fn_union_clawback_from_club. Any other wallet is
             refused above rather than quietly pulling into the bank. Both
             calls carry an op id so a retried tap cannot pull twice. */
          const pr = clubPullRoute(walletKey);
          if (pr.kind === 'refused') throw new Error(pr.reason);
          const isPromoPull = pr.kind === 'promo';
          const {
            data: cbRes,
            error: cbErr,
            status: cbStatus,
          } = await supabase.rpc(
            isPromoPull ? 'fn_union_clawback_promo_from_club' : 'fn_union_clawback_from_club',
            {
              p_union_id: unionId,
              p_club_id: target.data.id,
              p_amount: amt,
              p_notes: isPromoPull
                ? apiNote(`${walletLabel} Pulled Back From ${target.data.name} Promo Wallet`)
                : apiNote(`${walletLabel} Pulled Back From ${target.data.name} Club Bank`),
              p_op_id: opId,
            }
          );
          if (cbErr) throw rpcFailure(cbErr, cbStatus, 'Clawback Failed');
          const cb = (cbRes ?? {}) as {
            success?: boolean;
            error?: string;
            duplicate?: boolean;
            promo_after?: number;
            union_balance?: number;
          };
          if (cb.success === false) {
            if (cb.duplicate) {
              await acknowledge();
              if (!isCurrentSend()) return;
              setAmount('');
              succeed('This Money Move Was Already Processed. The Wallet Is Refreshing.');
              try {
                onSent?.();
              } catch (callbackError) {
                reportError(callbackError, 'UnionWalletModal.on_sent_failed');
              }
              return;
            }
            const msg = cb.error || 'Clawback Failed';
            throw definitiveRefusal(
              msg.includes('insufficient club promo')
                ? 'The Club Promo Wallet Does Not Hold That Much.'
                : msg.includes('insufficient')
                  ? 'Club Has Insufficient Treasury Balance'
                  : msg
            );
          }
          succeed(
            isPromoPull
              ? `Pulled ${fmt(amt)} Promo Chips Back From ${theClub(target.data.name)} Promo Wallet.`
              : `Pulled ${fmt(amt)} Chips Back From ${theClub(target.data.name)} Club Bank.`
          );
          recordRecentCashierSend({
            clubId: unionId,
            senderId: user.id,
            recipientId: target.data.id,
            amount: amt,
            destination: isPromoPull ? 'club_promo_wallet' : 'club_bank',
            direction: 'union_pull',
          });
          const after = isPromoPull ? cb.promo_after : cb.union_balance;
          if (typeof after === 'number') setLiveBalanceIfCurrent(after);
          else setLiveBalanceIfCurrent((prev) => (prev === null ? null : prev + amt));
        } else if (memberClaimDestination && ownUnion && ownerPlan) {
          /* ONE TAP (Dan, 2026-12-31). The pull takes what the chosen wallet
             holds, then the rest from the member's other chip wallet. Nothing
             is confirmed twice. A remainder waits only when the owner ticked
             "Also Take The Rest"; any other remainder the server leaves open is
             released here, in the same tap. An earlier waiting claim of the
             owner's own on the same wallet is replaced by this one. */
          const claimClubId = target.type === 'member' ? target.data.club_id : target.data.id;
          let waitingCents = 0n;
          let waitingSource: OwnerClaimWalletSource | null = null;
          let replacedEarlier = false;
          let wholeMessage: string | null = null;
          let destinationAfter: number | null = null;
          const retire = async (scope: UnionWalletIntentScope, operationId: string) => {
            try {
              await acknowledgeDurableUnionWalletOperation(scope, operationId, rpc);
            } catch (error) {
              // The server intent stays for a safe replay of the same step.
              reportError(error, 'UnionWalletModal.intent_acknowledgement_failed');
            }
          };
          /* One wallet, one audited call under its own durable operation id,
             exactly as a single owner claim always was. */
          const claimOnce = async (step: OwnerPullStep, stepAmount: number | string) => {
            const scope: UnionWalletIntentScope = {
              userId: user.id,
              unionId,
              walletKey,
              signature: unionWalletIntentSignature({
                mode: 'pull',
                targetType: target.type,
                targetId: unionTargetId,
                kind: 'chips',
                amount: ownerPlan.whole ? amt : step.amount,
                sourceWallet:
                  target.type === 'member'
                    ? `${target.data.club_id}:${step.source}:${memberClaimDestination}:${stepAmount}`
                    : `owner:${selectedRoute.kind}:${stepAmount}`,
              }),
            };
            const operationId = await reserveDurableUnionWalletOperation(scope, rpc);
            const { data, error, status } = await supabase.rpc('fn_owner_wallet_claim_back', {
              p_club_id: claimClubId,
              p_union_id: unionId,
              p_from_user_id: unionTargetId,
              p_amount: stepAmount,
              p_source: step.source,
              p_destination: memberClaimDestination,
              p_op_id: operationId,
              p_reason: 'Union Owner Wallet Claim',
            });
            if (error) throw rpcFailure(error, status, 'Owner Claim Failed');
            return { data, scope, operationId };
          };
          for (const step of ownerPlan.steps) {
            const stepAmount = ownerPlan.whole
              ? exactAmount
              : ownerClaimAmount(step.amount.toFixed(2), step.amount);
            let answer = await claimOnce(step, stepAmount);
            if (
              isOpenClaimExistsRefusal(answer.data) &&
              answer.data.existing_actor_is_caller &&
              answer.data.existing_op_id
            ) {
              /* The owner's own earlier waiting claim on this wallet is never a
                 reason to refuse: it is released and this pull is sent again
                 once. Another owner's claim is theirs and still refuses. */
              await retire(answer.scope, answer.operationId);
              const { data: released, error: releaseError } = await supabase.rpc(
                'fn_cancel_owner_wallet_claim',
                { p_op_id: answer.data.existing_op_id }
              );
              if (releaseError || !released?.success) {
                if (isCurrentSend()) setOwnerClaimsAutoExpand((n) => n + 1);
                throw definitiveRefusal(answer.data.error || 'Owner Claim Refused');
              }
              replacedEarlier = true;
              answer = await claimOnce(step, stepAmount);
            }
            const data = answer.data;
            if (data?.success === false) {
              // A definitive refusal moved nothing, so its operation is retired.
              await retire(answer.scope, answer.operationId);
              if (isOpenClaimExistsRefusal(data) && isCurrentSend()) {
                setOwnerClaimsAutoExpand((n) => n + 1);
              }
              throw definitiveRefusal(data.error || 'Owner Claim Refused');
            }
            if (data?.success !== true)
              throw new Error('Owner Claim Receipt Is Missing. Retry The Same Claim.');
            // A receipt whose totals do not add up keeps its operation, so the
            // same pull can be repeated to learn what happened.
            const receipt = ownerClaimReceipt(data, stepAmount, walletLabel);
            await retire(answer.scope, answer.operationId);
            const stepCollected = ownerClaimCents(
              data.collected_amount_text ?? data.collected_amount
            );
            ownerCollectedCents += stepCollected;
            let released = false;
            if (
              receipt.hasOutstanding &&
              step.waits === 0 &&
              data.pending_reason !== 'platform_frozen'
            ) {
              /* The wallet paid out less than was asked. Nothing was asked to
                 wait, so nothing is left waiting behind this tap. */
              const { data: cancelled, error: cancelError } = await supabase.rpc(
                'fn_cancel_owner_wallet_claim',
                { p_op_id: answer.operationId }
              );
              released = !cancelError && Boolean(cancelled?.success);
            }
            if (receipt.hasOutstanding && !released) {
              waitingCents += ownerClaimCents(
                data.outstanding_amount_text ?? data.outstanding_amount
              );
              waitingSource = step.source;
            }
            if (ownerPlan.whole && !released) wholeMessage = receipt.message;
            if (stepCollected > 0n) {
              recordRecentCashierSend({
                clubId: unionId,
                senderId: user.id,
                recipientId: unionTargetId,
                amount: ownerPlan.whole ? amt : step.amount,
                destination: step.source,
                direction: 'union_pull',
              });
            }
            // Replayed instructions may already be included in the displayed balance.
            if (
              data.destination_balance_after != null &&
              Number.isFinite(Number(data.destination_balance_after))
            ) {
              destinationAfter = Number(data.destination_balance_after);
            }
          }
          if (!isCurrentSend()) return;
          const missingWhere = target.type === 'member' ? 'Their Wallets' : 'That Wallet';
          const message =
            (wholeMessage ??
              (ownerCollectedCents > 0n
                ? `Collected ${centsFigure(ownerCollectedCents)} From ${titleCase(unionTargetName)} Into ${walletLabel}.`
                : 'No Chips Collected Now.') +
                (waitingCents > 0n && waitingSource
                  ? ` ${centsFigure(waitingCents)} Is Taken When Chips Return To The ${pullSourceLabel(waitingSource)}.`
                  : '') +
                (ownerPlan.missing > 0 && ownerCollectedCents > 0n
                  ? ` ${exactChipFigure(ownerPlan.missing)} Was Not In ${missingWhere}.`
                  : '')) + (replacedEarlier ? ' Your Earlier Waiting Claim Was Replaced.' : '');
          if (waitingCents > 0n && ownerCollectedCents === 0n) {
            outcome.queued = message;
            setNotice({ ok: false, text: message });
          } else if (waitingCents > 0n) {
            outcome.partial = message;
            setNotice({ ok: true, text: message });
          } else if (ownerCollectedCents > 0n) {
            succeed(message);
          } else {
            // Nothing moved and nothing waits: the sheet stays open and says so.
            outcome.queued = message;
            setNotice({ ok: false, text: message });
          }
          if (waitingCents > 0n || replacedEarlier) setOwnerClaimsAutoExpand((n) => n + 1);
          if (destinationAfter !== null) setLiveBalanceIfCurrent(destinationAfter);
          setClaimWaitsForChips(false);
          setMemberWalletReload((n) => n + 1);
        }
      }
      await acknowledge();
      if (!isCurrentSend()) return;
      setAmount('');
      try {
        onSent?.();
      } catch (callbackError) {
        // Refresh failures do not turn a confirmed money movement into a
        // failure banner or invite the operator to submit it again.
        reportError(callbackError, 'UnionWalletModal.on_sent_failed');
      }
    } catch (err: any) {
      if (err?.duplicate === true) {
        await acknowledge();
        if (isCurrentSend()) {
          setAmount('');
          succeed('This Money Move Was Already Processed. The Wallet Is Refreshing.');
          try {
            onSent?.();
          } catch (callbackError) {
            reportError(callbackError, 'UnionWalletModal.on_sent_failed');
          }
        }
        return;
      }
      if (err?.definitive === true) await acknowledge();
      reportError(err, 'UnionWalletModal.action_failed');
      if (isCurrentSend()) {
        // Maintenance break refusal is definitive (2026-10-16).
        const reason = isPlatformFrozenError(err)
          ? PLATFORM_FROZEN_MESSAGE
          : err?.definitive === true
            ? safeErrorMessage(err, 'The Action Was Refused.')
            : safeErrorMessage(err, UNION_OUTCOME_UNKNOWN);
        setNotice({
          ok: false,
          /* An owner pull that took chips from one wallet before a later
             wallet failed says what it holds, so the figure is never a guess. */
          text:
            ownerCollectedCents > 0n
              ? `Collected ${centsFigure(ownerCollectedCents)} Into ${walletLabel}. The Rest Was Not Claimed: ${reason}`
              : reason,
        });
        if (ownerCollectedCents > 0n) {
          setMemberWalletReload((n) => n + 1);
          try {
            onSent?.();
          } catch (callbackError) {
            reportError(callbackError, 'UnionWalletModal.on_sent_failed');
          }
        }
      }
    } finally {
      busyRef.current = false;
      if (isMounted.current) setBusy(false);
    }
    if (!isCurrentSend()) return;
    if (outcome.confirmed) {
      toast?.success(outcome.confirmed);
      onClose();
    } else if (outcome.partial) {
      toast?.success(outcome.partial);
    } else if (outcome.queued) {
      (toast?.warning ?? toast?.info)?.(outcome.queued);
    }
  }, [
    toast,
    onClose,
    amount,
    target,
    busy,
    kind,
    mode,
    unionId,
    chipSource,
    walletLabel,
    walletKey,
    onSent,
    user?.id,
    ownUnion,
    claimSource,
    memberClaimDestination,
    amountRefusal,
    spendsOpenWallet,
    isMounted,
  ]);

  const pullTargetClubId =
    target?.type === 'member'
      ? target.data.club_id
      : target?.type === 'club'
        ? target.data.id
        : null;
  const pullTargetHolderId =
    target?.type === 'member'
      ? target.data.user_id
      : target?.type === 'club'
        ? target.data.id
        : null;
  const pullTargetSource: OwnerClaimWalletSource | null =
    mode === 'pull' && ownUnion && memberClaimDestination && target
      ? target.type === 'member'
        ? claimSource
        : walletKey === 'promo'
          ? 'club_promo_wallet'
          : 'club_bank'
      : null;
  const activeOpenClaim = useMemo(
    () =>
      mode === 'pull' && ownUnion && memberClaimDestination
        ? findOpenOwnerClaim(openOwnerClaims, {
            clubId: pullTargetClubId,
            holderId: pullTargetHolderId,
            source: pullTargetSource,
          })
        : null,
    [
      mode,
      ownUnion,
      memberClaimDestination,
      openOwnerClaims,
      pullTargetClubId,
      pullTargetHolderId,
      pullTargetSource,
    ]
  );

  /* ── THE PULL FOLLOWS THE CHIPS (incident 2026-12-31) ──────────────────────
     This sheet opened on Player Wallet for every member and never read what
     the member held, so an owner pull could be queued on an empty wallet
     while the chips sat in the Agent Wallet one option over. Each opening now
     reads the member's wallets fresh, prints each balance in the picker and
     opens on the wallet that holds the chips. The read is
     fn_owner_claim_wallet_search: it is the read the union owner is
     authorized for (owner_claim_authorized with the union id), where the club
     cashier's balance read asks for a cashier role inside the member's club. */
  const pullMember =
    sheetOpen && mode === 'pull' && ownUnion && memberClaimDestination && target?.type === 'member'
      ? target.data
      : null;
  const pullMemberId = pullMember?.user_id ?? null;
  const pullMemberClubId = pullMember?.club_id ?? null;
  /* The directory read is by text and returns 50 rows at most, so it is asked
     by the most exact handle first: the player number (one member, ranked
     first), then the username, then the display name. A member with no
     username whose display name matched many others used to come back unread. */
  const pullMemberQueries = [
    pullMember?.player_number,
    pullMember?.username,
    pullMember?.display_name,
  ]
    .map((handle) => (handle ?? '').trim().slice(0, 80))
    .filter((handle, index, all) => handle !== '' && all.indexOf(handle) === index);
  const pullMemberQueriesRef = useRef(pullMemberQueries);
  pullMemberQueriesRef.current = pullMemberQueries;
  const memberWalletKey = pullMemberId
    ? JSON.stringify([pullOpening, unionId, user?.id, pullMemberClubId, pullMemberId])
    : '';
  const memberWallets =
    memberWalletRead && memberWalletRead.key === memberWalletKey ? memberWalletRead : null;
  const memberBalances = memberWallets && !memberWallets.error ? memberWallets.balances : null;
  const memberHasAgentWallet =
    memberWallets && !memberWallets.error && memberWallets.hasAgentWallet !== null
      ? memberWallets.hasAgentWallet
      : target?.type === 'member'
        ? target.data.hasAgentWallet
        : undefined;
  const memberRole = target?.type === 'member' ? target.data.member_role || '' : '';
  const claimSourceOptions: ClaimSource[] =
    target?.type === 'member'
      ? OWNER_CLAIM_SOURCES.filter((source) => {
          if (source === 'player_wallet') return true;
          if (
            (source === 'promo_wallet' || source === 'member_promo_wallet') &&
            walletKey !== 'promo'
          )
            return false;
          if (source === 'member_promo_wallet') return true;
          if (memberHasAgentWallet != null) return memberHasAgentWallet;
          return ['owner', 'co_owner', 'admin', 'super_agent', 'agent', 'sub_agent'].includes(
            memberRole
          );
        })
      : [];
  const claimSourceOptionsRef = useRef(claimSourceOptions);
  claimSourceOptionsRef.current = claimSourceOptions;

  useEffect(() => {
    if (!isOpen || !memberWalletKey || !pullMemberId || !pullMemberClubId) return;
    let live = true;
    setMemberWalletRead(null);
    void (async () => {
      try {
        let row: Record<string, unknown> | undefined;
        for (const handle of pullMemberQueriesRef.current) {
          const { data, error } = await supabase.rpc('fn_owner_claim_wallet_search', {
            p_club_id: pullMemberClubId,
            p_query: handle,
            p_union_id: unionId,
          });
          if (error) throw error;
          if (!Array.isArray(data)) throw new Error('Wallet Balance Response Missing');
          row = data.find((item) => item.user_id === pullMemberId);
          if (row || !live) break;
        }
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
          setMemberWalletRead({
            key: memberWalletKey,
            balances,
            hasAgentWallet: row.agent_wallet != null || row.promo_wallet != null,
            error: null,
          });
      } catch (error) {
        reportError(error, 'UnionWalletModal.member_wallet_balances_failed');
        if (live)
          setMemberWalletRead({
            key: memberWalletKey,
            balances: {},
            hasAgentWallet: null,
            error: 'Their Wallet Balances Could Not Be Read.',
          });
      }
    })();
    return () => {
      live = false;
    };
  }, [isOpen, unionId, memberWalletKey, pullMemberId, pullMemberClubId, memberWalletReload]);

  /* Once the balances are read the sheet opens on the wallet that holds the
     chips. It decides once per opening: a wallet the owner picks is never moved. */
  useEffect(() => {
    if (!memberWalletKey || !memberWalletRead || memberWalletRead.key !== memberWalletKey) return;
    if (memberWalletRead.error || claimSourceSettledFor.current === memberWalletKey) return;
    claimSourceSettledFor.current = memberWalletKey;
    setClaimSource((current) =>
      preferredClaimSource(memberWalletRead.balances, current, claimSourceOptionsRef.current)
    );
  }, [memberWalletRead, memberWalletKey]);

  /* What one tap will do. Read by the plate, the preview line and the pull
     itself (through `ownerPullPlanRef`), so the three can never disagree. */
  const ownerPull = mode === 'pull' && ownUnion && Boolean(memberClaimDestination) && target;
  const requestedPull =
    ownerPull && !amountRefusal && Number(amount) > 0 && CENT_AMOUNT.test(amount.trim())
      ? Number(amount)
      : null;
  const memberPlan =
    ownerPull &&
    target.type === 'member' &&
    requestedPull !== null &&
    memberBalances &&
    memberBalances[claimSource] !== undefined
      ? planInstantClaim({
          requested: requestedPull,
          selected: claimSource,
          balances: memberBalances,
          allowed: claimSourceOptions,
          waitForChips: claimWaitsForChips,
          crossWallet: true,
        })
      : null;
  const clubPullSource = walletKey === 'promo' ? 'club_promo_wallet' : 'club_bank';
  const clubHeld = ownerPull && target.type === 'club' ? clubBalances.get(target.data.id) : null;
  const clubPullableCents = clubHeld
    ? Math.round(pullableFrom(clubHeld, pullRoute.kind === 'promo') * 100)
    : null;
  let ownerPullPlan: OwnerPullPlan | null = null;
  /** Chips the tap takes now; null when the balance behind it is unread. */
  let ownerPullTakesNow: number | null = null;
  if (ownerPull && requestedPull !== null) {
    const requestedCents = Math.round(requestedPull * 100);
    if (target.type === 'member') {
      if (memberPlan) {
        ownerPullPlan = {
          steps: memberPlan.steps,
          missing: memberPlan.missing,
          whole:
            memberPlan.steps.length === 1 &&
            Math.round(memberPlan.steps[0].amount * 100) === requestedCents,
        };
        ownerPullTakesNow = memberPlan.collectNow;
      } else {
        /* The balances are unread, which is unknown and never empty: the tap
           still takes what the chosen wallet holds now, and nothing waits. */
        ownerPullPlan = {
          steps: [
            {
              source: claimSource,
              amount: requestedPull,
              waits: claimWaitsForChips ? requestedPull : 0,
            },
          ],
          missing: 0,
          whole: true,
        };
      }
    } else if (clubPullableCents === null) {
      ownerPullPlan = {
        steps: [
          {
            source: clubPullSource,
            amount: requestedPull,
            waits: claimWaitsForChips ? requestedPull : 0,
          },
        ],
        missing: 0,
        whole: true,
      };
    } else {
      /* A club pull takes what that one club wallet holds now. A club's bank
         and its promo wallet are never crossed. */
      const takeNow = Math.min(requestedCents, clubPullableCents);
      const waits = claimWaitsForChips ? requestedCents - takeNow : 0;
      const asked = takeNow + waits;
      ownerPullPlan = {
        steps:
          asked > 0 ? [{ source: clubPullSource, amount: asked / 100, waits: waits / 100 }] : [],
        missing: (requestedCents - asked) / 100,
        whole: asked === requestedCents,
      };
      ownerPullTakesNow = takeNow / 100;
    }
  }
  ownerPullPlanRef.current = ownerPullPlan;
  const ownerPullEmpty = ownerPullPlan !== null && ownerPullPlan.steps.length === 0;
  const ownerPullWaits = ownerPullPlan?.steps.find((step) => step.waits > 0) ?? null;
  const ownerPullPreview = !ownerPull
    ? ''
    : memberPlan
      ? instantClaimPreview(memberPlan)
      : target.type === 'club' && ownerPullPlan && ownerPullTakesNow !== null
        ? [
            ownerPullTakesNow > 0 && (ownerPullWaits || ownerPullPlan.missing > 0)
              ? `Takes ${exactChipFigure(ownerPullTakesNow)} From The ${pullSourceLabel(clubPullSource)}.`
              : '',
            ownerPullWaits
              ? `${exactChipFigure(ownerPullWaits.waits)} Is Taken When Chips Return To The ${pullSourceLabel(clubPullSource)}.`
              : '',
            ownerPullPlan.missing > 0
              ? ownerPullTakesNow > 0
                ? `${exactChipFigure(ownerPullPlan.missing)} Is Not In The ${pullSourceLabel(clubPullSource)}.`
                : `No Chips In The ${pullSourceLabel(clubPullSource)} To Take.`
              : '',
          ]
            .filter(Boolean)
            .join(' ')
        : '';
  const claimAlternative =
    ownerPull && target.type === 'member' && memberBalances
      ? fundedClaimAlternative(memberBalances, claimSource, requestedPull ?? 0, claimSourceOptions)
      : null;
  /** The explicit "also take the rest" choice is offered only when there is a rest. */
  const offerWaitForChips =
    Boolean(ownerPull) &&
    (claimWaitsForChips || (ownerPullPlan !== null && ownerPullPlan.missing > 0));
  const waitForChipsLabel =
    ownerPull && target.type === 'club'
      ? pullSourceLabel(clubPullSource)
      : CLAIM_SOURCE_LABELS[claimSource];

  const canMint =
    useCashierMintScope(isOpen && walletKey === 'chips' && onMint ? unionId : null, user?.id) ===
    'union';
  if (!isOpen) return null;

  const isPromo = walletKey === 'promo';
  const balanceText = liveBalance === null ? 'Unavailable' : formatWalletChips(liveBalance);
  const afterText = (delta: number) =>
    liveBalance === null
      ? ''
      : ` This Wallet Would Hold ${formatWalletChips(chipCents(liveBalance + delta))} Afterwards.`;
  const sendDisabled =
    !target ||
    !(Number(amount) > 0) ||
    Boolean(amountRefusal) ||
    // An open claim of the owner's own never blocks: this pull replaces it.
    ownerPullEmpty ||
    !user?.id ||
    loading ||
    Boolean(directoryError) ||
    busy ||
    (mode === 'send' && target.type === 'club' && route.kind === 'refused') ||
    (mode === 'pull' && target.type === 'club' && pullRoute.kind === 'refused');

  /* ═══════════════════════════════════════════════════════════════════════
     ON THE WALLET DESK (Dan 2026-10-16)
     ═══════════════════════════════════════════════════════════════════════
     "When you click the union bank wallet, promo wallet or diamond wallet,
     they should look feel and function like this cashier functionality.
     Remove the bulky generic frames." Re-rendered, not rewritten: every
     route, guard, op-id reservation, RPC, refusal sentence and accessible
     name above this line is the one that was here.

     The wallet opens as the Cashier does: the identity row (the wallet's
     own art, its name, its balance), the directory of clubs and members as
     hairline rows you tap to select, and the painted action dock with
     Pull Back | Ledger | Send Out under a centred selection line. The
     amount is asked for on a riveted sheet, as the Cashier's Send Out asks
     for it on its own console. The riveted base always paints both plates,
     so the sheet carries Back on steel and the confirm on blue glass. */
  const verb = mode === 'pull' ? 'Pull' : 'Send';
  const targetName =
    target == null
      ? null
      : target.type === 'club'
        ? titleCase(target.data.name)
        : titleCase(target.data.display_name || target.data.username || 'Member');
  /* The visible word stays short so it cannot outgrow the painted plate; the
     accessible name carries the whole sentence, which is what the tests and a
     screen reader read. The visible word is contained in it either way. */
  const confirmLabel = busy ? (mode === 'send' ? 'Sending' : 'Pulling') : verb;
  const confirmName = !target
    ? `${verb} - Pick A Member Or Club`
    : mode === 'send'
      ? `Send To ${targetName}`
      : `Pull From ${targetName}`;
  const moreLedger = !readOnly && mode === 'ledger' && !ledgerError && ledger.length < ledgerTotal;

  const art = unionLogo;

  /** A club can be picked when this wallet has a send OR a pull route to clubs. */
  const clubsBlocked = route.kind === 'refused' && pullRoute.kind === 'refused';
  const pullAvailable =
    !readOnly &&
    !directoryError &&
    (target?.type === 'club'
      ? pullRoute.kind !== 'refused'
      : Boolean(target && ownUnion && memberClaimDestination));
  const sendOutReady =
    !(target?.type === 'member' && target.data.claimOnly) &&
    !readOnly &&
    Boolean(target) &&
    !directoryError &&
    !loading &&
    !busy;
  const openSheet = (next: 'send' | 'pull') => {
    if (next !== mode) setSearch('');
    setMode(next);
    /* Each opening starts from Player Wallet and a fresh balance read, then
       settles on the wallet that holds the chips (preferredClaimSource). */
    setClaimSource('player_wallet');
    setClaimWaitsForChips(false);
    claimSourceSettledFor.current = null;
    if (next === 'pull') setPullOpening((n) => n + 1);
    setNotice(null);
    setAmount('');
    setOwnerClaimsAutoExpand(0);
    setSheetOpen(true);
  };
  // Single active surface guard: never mount both the pull-sheet and ledger
  // OwnerWalletClaims instances simultaneously, preventing duplicate reads.
  const activeOwnerClaimsSurface: 'sheet' | 'ledger' | null =
    !readOnly && ownUnion && Boolean(memberClaimDestination)
      ? sheetOpen && mode === 'pull'
        ? 'sheet'
        : !sheetOpen && mode === 'ledger'
          ? 'ledger'
          : null
      : null;
  const dockLine = readOnly
    ? 'Read Only'
    : mode === 'ledger'
      ? `${walletLabel} Ledger`
      : target
        ? `${targetName} Selected`
        : 'Tap A Club Or Member To Select';

  /* PORTALED TO <body> (2026-10-17). Rendered in place, the desk lived inside
     the lobby's stacking context and the fixed bottom nav and global header
     painted over it: the dock's Pull Back, Ledger and Send Out could not be
     tapped. On <body> it is one full-screen layer over the whole app. */
  return createPortal(
    /* The shared focus trap holds Tab inside the desk and its sheet, moves
       focus in and returns it to the wallet tile that opened it. */
    <div ref={panelRef} className="wdesk__trap">
      <WalletDesk
        ariaLabel={`${walletLabel} Cashier`}
        sheet={
          !readOnly &&
          sheetOpen && (
            <div className="uwm-overlay" onClick={closeSheet}>
              <div
                ref={sheetTrapRef}
                className="uwm-dialog sc-held"
                data-popup-chassis="none"
                onClick={(e) => e.stopPropagation()}
              >
                <CashierDialogFrame
                  help="Move Chips Between This Union Wallet And The Selected Club Or Member. Check The Wallets And Amount First."
                  onClose={busy ? undefined : closeSheet}
                  className="uwm-console"
                  eyebrow={walletLabel}
                  title={balanceText}
                  pill={mode === 'pull' ? 'Pull Back' : 'Send Out'}
                  pillInk="blue"
                  plates={{
                    secondary: {
                      label: 'Back',
                      ink: 'silver',
                      onClick: closeSheet,
                      disabled: busy,
                      'aria-label': 'Back',
                    },
                    primary: {
                      label: confirmLabel,
                      ink: sendDisabled ? 'muted' : 'white',
                      // One tap. Nothing is confirmed twice (Dan 2026-12-31).
                      onClick: () => void send(),
                      disabled: sendDisabled,
                      'aria-label': confirmName,
                    },
                  }}
                >
                  <div className="uwm-field">
                    <span className="uwm-label sc-ink--blue">
                      {mode === 'pull' ? 'Pull From' : 'To'}
                    </span>
                    <span className="uwm-target-name sc-ink--silver">
                      {targetName}
                      {target?.type === 'member' && target.data.club_name
                        ? ` · ${titleCase(target.data.club_name)}`
                        : target?.type === 'club'
                          ? mode === 'pull'
                            ? pullRoute.kind === 'promo'
                              ? ' · Club Promo Wallet'
                              : ' · Club Bank'
                            : route.kind === 'promo'
                              ? ' · Club Promo Wallet'
                              : ' · Club Bank'
                          : ''}
                    </span>
                  </div>

                  {target?.type === 'club' &&
                    (() => {
                      const held = clubBalances.get(target.data.id);
                      if (!held) return null;
                      const promo =
                        mode === 'pull' ? pullRoute.kind === 'promo' : route.kind === 'promo';
                      const pullable = pullableFrom(held, promo);
                      return (
                        <div className="uwm-field">
                          <span className="uwm-label sc-ink--blue">
                            {promo ? 'Club Promo Wallet' : 'Club Bank Balance'}
                          </span>
                          <span className="uwm-target-name sc-ink--silver">
                            {formatWalletChips(promo ? held.promo : held.bank)}
                          </span>
                          {mode === 'pull' && !promo && held.floor > 0 && (
                            <div className="uwm-blurb">
                              {`Pullable ${formatWalletChips(pullable)}. The ${formatWalletChips(held.floor)} Opening Grant Stays In The Club.`}
                            </div>
                          )}
                        </div>
                      );
                    })()}

                  {mode === 'pull' && target?.type === 'member' && (
                    <div className="uwm-field">
                      <label className="uwm-label sc-ink--blue" htmlFor="uwm-claim-source">
                        Claim From Wallet
                      </label>
                      <select
                        id="uwm-claim-source"
                        className="uwm-input"
                        value={claimSource}
                        disabled={busy}
                        onChange={(event) => {
                          // A wallet the owner picks is never moved afterwards.
                          claimSourceSettledFor.current = memberWalletKey;
                          setClaimSource(event.target.value as ClaimSource);
                        }}
                      >
                        {claimSourceOptions.map((source) => {
                          const held = memberBalances?.[source];
                          return (
                            <option value={source} key={source}>
                              {CLAIM_SOURCE_LABELS[source]}
                              {memberWallets
                                ? `: ${held === undefined ? 'Unavailable' : formatWalletChips(held)}`
                                : ''}
                            </option>
                          );
                        })}
                      </select>
                      {memberWallets?.error && (
                        <div className="uwm-blurb sc-ink--red" role="alert">
                          {memberWallets.error}{' '}
                          <button
                            type="button"
                            className="wdesk__more"
                            disabled={busy}
                            onClick={() => setMemberWalletReload((value) => value + 1)}
                          >
                            Retry Balances
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {mode === 'send' && (
                    <div className="uwm-field">
                      <span className="uwm-label sc-ink--blue">
                        Send{' '}
                        <PromoPlayThroughHelp label="Where Each Send Comes From">
                          <p>
                            {isPromo
                              ? 'Chips Are Drawn From The Promo Wallet. A Player Receives Them As Cash.'
                              : walletKey === 'rake'
                                ? 'Chips Are Drawn From The Rake Wallet, To A Member Only.'
                                : 'Chips Are Drawn From The Union Bank. A Club Receives Them In Its Club Bank.'}
                          </p>
                          <p>
                            Promo Chips Are Drawn From The Union Promo Wallet. A Club Receives Them
                            In Its Promo Wallet; A Player As Cash; An Agent In Their Promo Float.
                          </p>
                        </PromoPlayThroughHelp>
                      </span>
                      <div className="uwm-kinds" role="group" aria-label="What To Send">
                        {SEND_KINDS.map((k) => (
                          <button
                            key={k}
                            type="button"
                            className={
                              kind === k ? 'uwm-kind sc-ink--white' : 'uwm-kind sc-ink--muted'
                            }
                            aria-pressed={kind === k}
                            onClick={() => setKind(k)}
                          >
                            {k === 'chips' ? 'Chips' : 'Promo'}
                          </button>
                        ))}
                      </div>
                      {clubRefusal && target?.type === 'club' && (
                        <div className="uwm-blurb sc-ink--red">{clubRefusal}</div>
                      )}
                    </div>
                  )}

                  <div className="uwm-field">
                    <label className="uwm-label sc-ink--blue" htmlFor="uwm-amount">
                      Amount
                    </label>
                    <input
                      id="uwm-amount"
                      className="uwm-input uwm-input--amount"
                      type="number"
                      inputMode="decimal"
                      min={mode === 'pull' && ownUnion ? '0.01' : '1'}
                      step={mode === 'pull' && ownUnion ? '0.01' : undefined}
                      placeholder="Amount"
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      aria-label={mode === 'pull' ? 'Chips To Pull Back' : 'Amount To Send'}
                    />
                    {amount.trim() !== '' && target && amountRefusal && (
                      <div className="uwm-blurb sc-ink--red" role="alert">
                        {amountRefusal}
                      </div>
                    )}
                    {Number(amount) > 0 && target && !amountRefusal && (
                      <div className="uwm-blurb">
                        {mode === 'pull'
                          ? ownUnion
                            ? `Claim ${money(Number(amount))} From ${targetName} Into ${walletLabel}.`
                            : `Pulling ${money(Number(amount))} From ${targetName}.${afterText(Number(amount))}`
                          : spendsOpenWallet
                            ? `Sending ${money(Number(amount))} To ${targetName}.${afterText(-Number(amount))}`
                            : `Sending ${money(Number(amount))} To ${targetName} From The Union ${kind === 'promo' ? 'Promo Wallet' : 'Bank'}.`}
                      </div>
                    )}
                  </div>

                  {notice && (
                    <div
                      role={notice.ok ? 'status' : 'alert'}
                      className={notice.ok ? 'uwm-notice sc-ink--green' : 'uwm-notice sc-ink--red'}
                    >
                      {notice.text}
                    </div>
                  )}
                  {activeOwnerClaimsSurface === 'sheet' && (
                    <OwnerWalletClaims
                      key={`pull:${unionId}:${user?.id}`}
                      unionId={unionId}
                      actionClassName="uwm-kind"
                      autoExpandKey={ownerClaimsAutoExpand}
                      selectedClubId={pullTargetClubId}
                      selectedHolderId={pullTargetHolderId}
                      selectedSource={pullTargetSource}
                      onOpenClaimsChange={setOpenOwnerClaims}
                      memberName={(id) => {
                        const member = roster.find((row) => row.user_id === id);
                        if (member) return member.display_name || member.username || undefined;
                        const club = clubs.find((row) => row.id === id);
                        return club?.name;
                      }}
                    />
                  )}
                  {activeOpenClaim && (
                    <div className="uwm-blurb" role="status">
                      {ownerClaimReplacesMessage(activeOpenClaim)}
                    </div>
                  )}
                  {offerWaitForChips && (
                    <label className="uwm-blurb">
                      <input
                        type="checkbox"
                        checked={claimWaitsForChips}
                        disabled={busy}
                        onChange={(event) => setClaimWaitsForChips(event.target.checked)}
                      />{' '}
                      Also Take The Rest When Chips Return To Their {waitForChipsLabel}
                    </label>
                  )}
                  {ownerPullPreview && <div className="uwm-blurb">{ownerPullPreview}</div>}
                  {!ownerPullPreview && claimAlternative && targetName && (
                    <div className="uwm-blurb">
                      {claimAlternativeMessage(targetName, claimSource, claimAlternative)}
                    </div>
                  )}
                </CashierDialogFrame>
              </div>
            </div>
          )
        }
        art={art}
        name={walletLabel}
        line={liveBalance === null ? 'Balance Unavailable' : `${balanceText} Chips`}
        onClose={requestClose}
        closeDisabled={busy}
        dockLine={dockLine}
        actions={
          /* Read only: the dock says so on its line and prints no control.
             A permanently disabled button repeating the line is a dead control. */
          readOnly
            ? []
            : [
                ...(canMint && onMint ? [{ label: 'Mint', onClick: onMint, disabled: busy }] : []),
                {
                  label: 'Pull Back',
                  lit: true,
                  onClick: () => openSheet('pull'),
                  disabled: !pullAvailable || busy,
                  'aria-label':
                    target?.type === 'club' || (target?.type === 'member' && ownUnion)
                      ? `Pull Back From ${targetName}`
                      : 'Pull Back - Pick A Club',
                },
                {
                  label: mode === 'ledger' ? 'Recipients' : 'Ledger',
                  pressed: mode === 'ledger',
                  onClick: () => {
                    setSheetOpen(false);
                    setNotice(null);
                    setOwnerClaimsAutoExpand(0);
                    setMode((m) => (m === 'ledger' ? 'send' : 'ledger'));
                  },
                  disabled: busy,
                  'aria-label': mode === 'ledger' ? 'Show Recipients' : 'Ledger',
                },
                {
                  label: 'Send Out',
                  onClick: () => openSheet('send'),
                  disabled: !sendOutReady,
                  'aria-label': target
                    ? `Send Out To ${targetName}`
                    : 'Send Out - Pick A Member Or Club',
                },
              ]
        }
      >
        {/* The balance is printed in the identity row; this is the same figure
          in a polite live region, so a screen reader hears the wallet move. */}
        <span className="wdesk__live" aria-live="polite">
          {walletLabel} Balance {balanceText}
        </span>

        {/* Two guards on the outbound flow, both on readOnly: the spin reserve
          is not a send source and must never grow a picker or a send
          (tests/config/spinReserveWalletView.test.ts). */}
        {readOnly && (
          <UnionTreasuryLog
            unionId={unionId}
            wallet={TREASURY_LOG_WALLET[walletKey]}
            walletLabel={walletLabel}
          />
        )}

        {readOnly && (
          <>
            <WalletDeskHeading
              title="Reserve Ledger"
              meta={
                <>
                  {reserveState === 'ready' ? `${reserveLedger.length} Entries ` : ''}
                  <PromoPlayThroughHelp label="What The Spin Reserve Is">
                    <p>
                      The Capital Every Spin Bonus Pool Is Seeded From, And Every Spin Prize Is Paid
                      Out Of. It Is Not A Send Source: Add Funds With Fund Spin Reserve On The
                      Wallet Tab.
                    </p>
                  </PromoPlayThroughHelp>
                </>
              }
            />
            <div className="wdesk__list">
              {reserveState === 'loading' ? (
                <div className="wdesk__empty" role="status">
                  Loading Ledger
                </div>
              ) : reserveState === 'error' ? (
                <div className="wdesk__empty wdesk__empty--bad" role="alert">
                  Could Not Load The Spin Reserve Ledger.{' '}
                  <button
                    type="button"
                    className="wdesk__more"
                    onClick={() => setDirectoryReload((value) => value + 1)}
                  >
                    Retry
                  </button>
                </div>
              ) : reserveLedger.length === 0 ? (
                <div className="wdesk__empty">
                  Nothing Has Moved Through This Wallet Yet. Seeding A Pool Or Funding The Reserve
                  Writes A Row Here.
                </div>
              ) : (
                reserveLedger.map((r) => {
                  const inbound = r.direction === 'credit';
                  return (
                    <WalletDeskRow
                      key={r.id}
                      name={r.notes ? titleCase(r.notes) : enumToTitleCase(r.tx_type)}
                      sub={`${when(r.created_at)}${r.balance_after != null ? ` · Balance ${formatWalletChips(r.balance_after)}` : ''}`}
                      figure={
                        <span className={inbound ? 'wdesk__in' : 'wdesk__out'}>
                          {`${inbound ? '+' : '-'}${money(r.amount)}`}
                        </span>
                      }
                    />
                  );
                })
              )}
            </div>
          </>
        )}

        {!readOnly && (
          <>
            {mode !== 'ledger' && (
              <>
                <WalletDeskHeading
                  title="Recipients"
                  meta={
                    loading
                      ? 'Loading'
                      : `${filtered.clubs.length.toLocaleString('en-US')} Clubs · ${filtered.roster.length.toLocaleString('en-US')} Members`
                  }
                />
                {ownUnion && memberClaimDestination && (
                  <label className="uwm-field">
                    Owner Claim Directory
                    <select
                      className="uwm-input"
                      value={claimSearchClub}
                      onChange={(event) => {
                        setClaimSearchClub(event.target.value);
                        setTarget(null);
                        setClaimMatches([]);
                        setSearch('');
                      }}
                    >
                      <option value="">Union Directory</option>
                      {clubs.map((club) => (
                        <option key={club.id} value={club.id}>
                          {club.name} · All Retained Wallets
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label className="wdesk__search">
                  <input
                    id="uwm-search"
                    placeholder="Search Clubs Or Members"
                    value={search}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      if (claimSearchClub) {
                        setTarget(null);
                        setClaimMatches([]);
                      }
                    }}
                    maxLength={claimSearchClub ? 80 : undefined}
                    aria-label="Search Clubs Or Members"
                  />
                </label>
                <div className="wdesk__list">
                  {loading || (ownUnion && claimSearchClub && claimSearchState === 'loading') ? (
                    <div className="wdesk__empty">Loading Directory</div>
                  ) : ownUnion && claimSearchClub && claimSearchState === 'error' ? (
                    <div className="wdesk__empty" role="alert">
                      Could Not Read Retained Wallets. Select The Club Again To Retry.
                    </div>
                  ) : directoryError ? (
                    <div className="wdesk__empty wdesk__empty--bad" role="alert">
                      {directoryError}{' '}
                      <button
                        type="button"
                        className="wdesk__more"
                        onClick={() => setDirectoryReload((value) => value + 1)}
                      >
                        Retry Directory
                      </button>
                    </div>
                  ) : filtered.clubs.length === 0 && filtered.roster.length === 0 ? (
                    <div className="wdesk__empty">No Targets Match.</div>
                  ) : (
                    <>
                      {filtered.clubs.map((c) => {
                        const on = target?.type === 'club' && target.data.id === c.id;
                        return (
                          <WalletDeskRow
                            key={`club-${c.id}`}
                            name={titleCase(c.name)}
                            sub={
                              route.kind === 'promo'
                                ? 'Into The Club Promo Wallet'
                                : route.kind === 'bank'
                                  ? 'Into The Club Bank'
                                  : pullRoute.kind !== 'refused'
                                    ? 'Pull Back Only From Here'
                                    : 'Not Available From Here'
                            }
                            tag={
                              route.kind === 'promo' || pullRoute.kind === 'promo'
                                ? 'Club Promo Wallet'
                                : 'Club Bank'
                            }
                            figure={(() => {
                              const held = clubBalances.get(c.id);
                              if (!held) return undefined;
                              return formatWalletChips(
                                route.kind === 'promo' || pullRoute.kind === 'promo'
                                  ? held.promo
                                  : held.bank
                              );
                            })()}
                            selected={on}
                            disabled={clubsBlocked}
                            title={
                              clubsBlocked
                                ? route.kind === 'refused'
                                  ? route.reason
                                  : undefined
                                : undefined
                            }
                            onSelect={() => {
                              setTarget({ type: 'club', data: c });
                              setNotice(null);
                            }}
                          />
                        );
                      })}
                      {filtered.roster.slice(0, 200).map((r) => {
                        const on =
                          target?.type === 'member' &&
                          target.data.user_id === r.user_id &&
                          target.data.club_id === r.club_id;
                        return (
                          <WalletDeskRow
                            key={`${r.user_id}-${r.club_id}`}
                            name={titleCase(r.display_name || r.username || r.user_id.slice(0, 8))}
                            sub={titleCase(r.club_name || '')}
                            tag={enumToTitleCase(r.member_role || 'member')}
                            selected={on}
                            onSelect={() => {
                              setTarget({ type: 'member', data: r });
                              setNotice(null);
                            }}
                          />
                        );
                      })}
                    </>
                  )}
                </div>
                {clubsBlocked && filtered.clubs.length > 0 && route.kind === 'refused' && (
                  <div className="wdesk__empty">{route.reason}</div>
                )}
              </>
            )}

            {mode === 'ledger' && (
              <>
                {activeOwnerClaimsSurface === 'ledger' && (
                  <OwnerWalletClaims
                    key={`${unionId}:${user?.id}`}
                    unionId={unionId}
                    actionClassName="uwm-kind"
                    autoExpandKey={ownerClaimsAutoExpand}
                    memberName={(id) => {
                      const member = roster.find((row) => row.user_id === id);
                      if (member) return member.display_name || member.username || undefined;
                      const club = clubs.find((row) => row.id === id);
                      return club?.name;
                    }}
                  />
                )}
                <UnionTreasuryLog
                  unionId={unionId}
                  wallet={TREASURY_LOG_WALLET[walletKey]}
                  walletLabel={walletLabel}
                />
                <WalletDeskHeading
                  title="Ledger"
                  meta={`${ledgerTotal.toLocaleString('en-US')} Entries · ${walletLabel}`}
                />
                {ledgerError && <div className="wdesk__empty wdesk__empty--bad">{ledgerError}</div>}
                {!ledgerError && ledgerTotals && (
                  <div className="wdesk__words" aria-label="Ledger Totals">
                    <span className="wdesk__headingMeta">
                      Received <span className="wdesk__in">{money(ledgerTotals.in)}</span>
                    </span>
                    <span className="wdesk__headingMeta">
                      Sent Out <span className="wdesk__out">{money(ledgerTotals.out)}</span>
                    </span>
                    <span className="wdesk__headingMeta">
                      Net <span>{money(ledgerTotals.net)}</span>
                    </span>
                  </div>
                )}
                <div className="wdesk__list">
                  {!ledgerError &&
                    ledger.map((r) => {
                      const inbound = r.direction === 'in';
                      const other = r.counterparty_name || null;
                      return (
                        <WalletDeskRow
                          key={r.id}
                          /* The category is a Postgres enum, so it reaches the screen
                       through the house transform: the copy gates never see a
                       value that came out of a row. */
                          name={enumToTitleCase(r.category)}
                          sub={
                            <>
                              <span>
                                {other
                                  ? inbound
                                    ? `From ${titleCase(other)}`
                                    : `To ${titleCase(other)}`
                                  : walletLabel}
                              </span>
                              <span>{` · ${when(r.created_at)}`}</span>
                              {r.notes && <span>{` · ${titleCase(r.notes)}`}</span>}
                              {r.actor_name && <span>{` · By ${titleCase(r.actor_name)}`}</span>}
                              {r.balance_after != null && (
                                <span className="wdesk__sep">
                                  Wallet After {formatWalletChips(Number(r.balance_after))}
                                </span>
                              )}
                            </>
                          }
                          figure={
                            <span className={inbound ? 'wdesk__in' : 'wdesk__out'}>
                              {`${inbound ? '+' : '-'}${money(r.amount)}`}
                            </span>
                          }
                        />
                      );
                    })}
                  {!ledgerError && !ledgerLoading && ledger.length === 0 && (
                    <div className="wdesk__empty">
                      Nothing Has Moved Through This Wallet Yet. Every Send, Sweep And Settlement
                      Writes A Row Here.
                    </div>
                  )}
                  {ledgerLoading && <div className="wdesk__empty">Loading Ledger</div>}
                  {moreLedger && (
                    <button
                      type="button"
                      className="wdesk__more"
                      onClick={() => void loadLedger(ledger.length)}
                      disabled={ledgerLoading}
                      aria-label="Load More Ledger Entries"
                    >
                      Load More
                    </button>
                  )}
                </div>
              </>
            )}
          </>
        )}

        {!sheetOpen && notice && (
          <div
            role={notice.ok ? 'status' : 'alert'}
            className={notice.ok ? 'wdesk__empty' : 'wdesk__empty wdesk__empty--bad'}
          >
            {notice.text}
          </div>
        )}
      </WalletDesk>
    </div>,
    document.body
  );
}

export default UnionWalletModal;
