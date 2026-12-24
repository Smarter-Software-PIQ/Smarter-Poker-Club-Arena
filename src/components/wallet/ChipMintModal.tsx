/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  CHIP MINT — diamonds -> chips (Dan 2026-08-21, BINDING)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * "UNIONS ARE WHERE ALL THE CHIPS FLOW FROM. EVERY UNION SHOULD HAVE ITS OWN
 *  MINT - CONVERT DIAMONDS INTO CHIPS, 100 DIAMONDS EQUALS 10,000 CHIPS.
 *  CREATE A CHIP MINT INSIDE OF ALL UNION WALLETS, AND ALL STANDALONE CLUBS.
 *  IF A CLUB EVER JOINS THE UNION, THEIR CHIP MINT GETS TURNED OFF AND
 *  REVOKED."
 *
 * The modal is a thin skin over fn_mint_chips_from_diamonds (migration
 * 20260821), which owns ALL of the law server-side:
 *   - rate read from ca_bridge_rate (fn_ca_bridge_rate, diamonds per chip;
 *     100 since 2026-09-07) - the preview reads the same function;
 *   - diamonds burned through the whitelisted deduct_diamonds();
 *   - standalone club  -> owner/co_owner/admin mints into the CLUB BANK
 *     (clubs.chip_treasury, migration 20260823170000);
 *   - club in a union  -> mint REVOKED unless the caller owns/administers the
 *     union, in which case chips land in union_wallets.chip_balance.
 *
 * Dan 2026-08-23: the only entry point is inside the Club Bank Cashier. It
 * used to be a "+" on the wallet panel, which put a money-creation control one
 * tap from a balance on every owner's lobby, and offered it on union clubs
 * where the server could only ever refuse it. Minting is a Club Bank action.
 *
 * The standalone mint credits clubs.chip_treasury, NOT clubs.chip_pool. Those
 * were two different accounts and the panel only ever showed the first, so
 * "mint inside your Club Bank" would have moved a figure nobody could see.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * THE CONSOLE (#ClubArenaConsole). This was a rounded dark card with a border
 * and a shadow, a boxed balance strip, a bordered destination panel, a filled
 * input well, five rounded quick-amount pills, a boxed preview and two rounded
 * action lozenges.
 *
 * It is now Dan's approved spade master: CHIP MINT is engraved in the header
 * well with the rate as its subtitle, every figure prints as a ROW on the
 * black glass (label in the master's lit blue, figure in engraved silver), the
 * amount is a GROOVE cut in the glass, the five quick amounts are lit words,
 * and CANCEL / MINT CHIPS are the two plates painted into the foot. When the
 * server has already said this club may not mint there is only one thing to
 * do, so the foot becomes the flat closing cap and CLOSE is a lit word - the
 * foot never paints a plate with nothing on it.
 *
 * NOT ONE MONEY PATH MOVED. The busyRef double-tap guard, the per-amount
 * idempotency key held across a failure, the Escape guard, the body-scroll
 * lock, the destination pre-flight, the unmount guard and every figure's exact
 * `fmt` formatting are all exactly as they were. Nothing here abbreviates: the
 * diamonds burned and the chips created are the amounts about to move.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { ownProfile } from '../../lib/ownProfile';
import { useAuthUser } from '../../hooks/useAuthUser';
import { useBridgeRate } from '../../hooks/useBridgeRate';
import { masterBus } from '../../core/MasterBus';
import { useToast } from '../common/Toast';
import { formatDateTime } from '../../lib/date';
import { reportError } from '../../utils/errorReporter';
import { resolveClubUUID } from '../../utils/clubIdResolver';
import { classifyCashierRpcFailure } from '../../services/CashierResilience';
import {
  readChipMintReceipts,
  reserveChipMint,
  settleChipMint,
  unresolvedChipMints,
  type ChipMintReceipt,
} from '../../services/ChipMintRecovery';
import { safeErrorMessage } from '../../utils/safeErrorMessage';
import { SpadeConsole } from '../console/SpadeConsole';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { readCashierMintScope, type CashierMintScope } from '../../services/cashierMintScope';
import './ChipMintModal.css';

interface ChipMintModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** The club whose money surface opened the mint. The RPC routes union
   *  clubs to the union bank and refuses non-union-owners there. */
  clubId: string;
  scope?: CashierMintScope;
  onMinted?: () => void;
}

const fmt = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });
/** The spelling of a whole-diamond amount: digits only, no sign, no exponent. */
const WHOLE_DIAMONDS = /^\d+$/;

/** Where this mint will land, resolved before a single diamond is burned. */
type MintTarget =
  | { state: 'loading' }
  | { state: 'club'; clubUuid: string; label: string }
  | { state: 'union'; clubUuid: string; label: string }
  | { state: 'revoked'; label: string }
  | { state: 'denied'; label: string };

export default function ChipMintModal(props: ChipMintModalProps) {
  const { user } = useAuthUser();
  return props.isOpen ? (
    <ChipMintForm
      key={JSON.stringify([props.clubId, props.scope || 'club', user?.id])}
      {...props}
    />
  ) : null;
}

function ChipMintForm({ isOpen, onClose, clubId, scope = 'club', onMinted }: ChipMintModalProps) {
  const { user } = useAuthUser();
  const toast = useToast();
  const [diamonds, setDiamonds] = useState('');

  const [balance, setBalance] = useState<number | null>(null);
  // A diamond read that FAILED is not a balance of zero. The row prints
  // Unavailable and the presets stay disabled until a read succeeds.
  const [balanceFailed, setBalanceFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [target, setTarget] = useState<MintTarget>({ state: 'loading' });
  // The live rate the server charges at (fn_ca_bridge_rate). Until it is read
  // the preview says so and the mint stays shut: a guessed rate is how this
  // sheet came to print "100 Diamonds = 10K Chips" while the server credited 1.
  const { diamondsPerChip: rate, failed: rateFailed } = useBridgeRate(isOpen);
  /**
   * BEATS THE DOUBLE TAP THAT LANDS BEFORE `busy` RE-RENDERS.
   *
   * `if (!valid || busy) return` reads STATE, and React has not necessarily
   * re-rendered between the first tap and a second one 80ms later. This
   * function burns diamonds and creates chips. The ref flips synchronously
   * inside the handler, which is the only guard that can close the two-taps-
   * in-one-frame window from the client.
   */
  const busyRef = useRef(false);

  /**
   * The OTHER window is a response lost on the way back: the mint ran, the
   * client never heard, and the natural retry burns the diamonds again. A ref
   * guard cannot see that one - only a key the server recognises can.
   *
   * fn_mint_chips_from_diamonds takes an advisory lock on p_op_id BEFORE
   * deducting anything, and returns the original result with replayed:true if
   * it has seen the key.
   *
   * The key belongs to ChipMintRecovery, one per amount at this treasury, so
   * it outlives this sheet: it was a ref here until 2026-12-22, and closing
   * the sheet after a lost response forgot it. It is retired only by an answer
   * that settles the mint.
   */
  const [unresolved, setUnresolved] = useState<number[]>([]);
  /** The ledger's own record of this account's mints here, any device. */
  const [lastMint, setLastMint] = useState<ChipMintReceipt | null>(null);
  const [landed, setLanded] = useState<ChipMintReceipt[]>([]);

  /** Same unmount guard the cashier uses: setState after await, never blind. */
  const isMounted = useRef(true);
  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);

  /**
   * Escape closes and the page behind stops scrolling. Both are what a person
   * expects of a modal, WalletCashierModal (which is what stacks this one) has
   * had them since 2026-08-23, and neither was here - so on iOS the lobby
   * scrolled underneath the mint and a keyboard user had no way out but Cancel.
   * Guarded on busyRef so Escape can never abandon an in-flight mint.
   */
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busyRef.current) onClose();
    };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [isOpen, onClose]);

  /* Tab stays inside the sheet and focus returns to the cashier's control that
     opened it (launch audit D-11). The amount field takes first focus, as the
     autoFocus below already asked. */
  const panelRef = useFocusTrap<HTMLDivElement>(isOpen, '.cmm-input');

  /** The player's own diamonds, through the owner door (ruling 25). */
  const readBalance = useCallback(async (userId: string, live: () => boolean, fresh = false) => {
    const { data: prof, error: profError } = await (
      fresh ? ownProfile(userId, { fresh: true }) : ownProfile(userId)
    )
      .select('diamonds')
      .maybeSingle();
    if (profError) reportError(profError, 'ChipMintModal');
    if (!live()) return;
    setBalance(profError ? null : Number(prof?.diamonds) || 0);
    setBalanceFailed(Boolean(profError));
  }, []);

  const targetClub =
    target.state === 'club' || target.state === 'union' ? target.clubUuid : undefined;
  useEffect(() => {
    if (!user?.id || !targetClub) return;
    const userId = user.id;
    let live = true;
    setUnresolved(unresolvedChipMints(userId, targetClub));
    readChipMintReceipts(userId, targetClub)
      .then((answer) => {
        if (!live) return;
        setLastMint(answer.latest);
        setLanded(answer.landed);
        setUnresolved(unresolvedChipMints(userId, targetClub));
      })
      // The unanswered notice stays up: nothing was settled.
      .catch((e) => reportError(e, 'ChipMintModal.receipts'));
    return () => {
      live = false;
    };
  }, [user?.id, targetClub]);

  useEffect(() => {
    if (!isOpen || !user?.id) return;
    let live = true;
    setDiamonds('');
    setBalanceFailed(false);
    setTarget({ state: 'loading' });

    (async () => {
      await readBalance(user.id, () => live);

      // ── Destination pre-flight ──
      // AUDIT 2026-08-21: the caller may hand us a 6-digit club CODE
      // (ClubHomePage passes `resolvedClubId || clubId`), but the RPC takes a
      // uuid — an unresolved code failed only AFTER the user hit Mint, with a
      // raw postgres error. Resolve here, and while we are at it work out
      // whether this mint is even permitted so the panel can say where the
      // chips land (club pool vs union bank) or that the mint is revoked.
      const uuidResolved = (await resolveClubUUID(clubId)) || clubId;
      /* THE CLUB IS READ THROUGH THE ROLE-CHECKED PANEL (launch audit S-07,
         2026-10-09), not off the clubs table. fn_club_money_panel is SECURITY
         DEFINER, answers `authorized:false` with a reason for a stranger, and
         says in `scope` whether the caller is club staff ('club': the owner
         row or owner / co_owner / admin / manager) or union staff ('union':
         the union owner or a union admin), which is the exact pair of checks
         this pre-flight used to assemble from four table reads. A read that
         fails, or a refusal, falls to the denied side: nothing here can make
         a mint LOOK permitted that the RPC would refuse. */
      const [{ data: panelData, error: panelError }, permittedScope] = await Promise.all([
        supabase.rpc('fn_club_money_panel', { p_club_id: uuidResolved }),
        readCashierMintScope(uuidResolved),
      ]);
      if (!live) return;
      if (panelError) {
        reportError(panelError, 'ChipMintModal.preflight');
        setTarget({ state: 'denied', label: 'Mint Rights Could Not Be Checked' });
        return;
      }
      const panel = ((Array.isArray(panelData) ? panelData[0] : panelData) ?? {}) as {
        authorized?: boolean;
        reason?: string;
        scope?: string;
        club_name?: string | null;
        in_union?: boolean;
        union_id?: string | null;
      };
      if (panel.authorized !== true) {
        setTarget({
          state: 'denied',
          label:
            panel.reason === 'club_not_found'
              ? 'Club Not Found'
              : 'Only A Club Owner Or Admin May Mint',
        });
        return;
      }

      const unionId = panel.union_id ?? null;
      if (panel.in_union === true || unionId) {
        /* The union's NAME is the only thing still read from a table, for the
           label; the right to mint is the panel's `scope`, never this row. */
        const { data: union, error: unionError } = unionId
          ? await supabase.from('unions').select('name').eq('id', unionId).maybeSingle()
          : { data: null, error: null };
        if (!live) return;
        if (unionError) reportError(unionError, 'ChipMintModal.unionName');
        const unionName = (union?.name as string | undefined) || '';
        const mayMint =
          scope === 'union' &&
          permittedScope === 'union' &&
          panel.scope === 'union' &&
          unionId === uuidResolved;
        setTarget(
          mayMint
            ? { state: 'union', clubUuid: uuidResolved, label: `${unionName || 'Union'} Bank` }
            : { state: 'revoked', label: unionName || 'This Union' }
        );
        return;
      }

      // Standalone club: owner / co_owner / admin only. The panel's 'club'
      // scope also admits a manager, whom the RPC refuses, so the caller's own
      // membership row (self-scoped) narrows it; an owner with no row at all
      // is 'club' scoped by owner_id alone and keeps the right.
      if (
        scope !== 'club' ||
        permittedScope !== 'club' ||
        panel.scope !== 'club' ||
        panel.in_union !== false
      ) {
        setTarget({ state: 'denied', label: 'Only A Club Owner Or Admin May Mint' });
        return;
      }
      const { data: mem, error: memError } = await supabase
        .from('club_members')
        .select('role')
        .eq('club_id', uuidResolved)
        .eq('user_id', user.id)
        .maybeSingle();
      if (!live) return;
      if (memError) {
        reportError(memError, 'ChipMintModal.memberRole');
        setTarget({ state: 'denied', label: 'Mint Rights Could Not Be Checked' });
        return;
      }
      const role = String(mem?.role || '').toLowerCase();
      const mayMint = role !== 'manager';
      setTarget(
        mayMint
          ? { state: 'club', clubUuid: uuidResolved, label: `${panel.club_name || 'Club'} Bank` }
          : { state: 'denied', label: 'Only A Club Owner Or Admin May Mint' }
      );
    })();

    return () => {
      live = false;
    };
  }, [isOpen, user?.id, clubId, scope, readBalance]);

  if (!isOpen) return null;

  const d = Math.floor(Number(diamonds) || 0);
  const chips = rate ? Math.round((d / rate) * 100) / 100 : 0;
  const canMintHere = target.state === 'club' || target.state === 'union';
  /* An amount awaiting its answer may already have left the balance above, so
     that balance must not stand in the way of asking for its receipt. */
  const overBalance = balance !== null && d > balance && !unresolved.includes(d);
  /* THE SPELLING IS INSPECTED, NOT JUST THE VALUE (launch audit D-15):
     `Number('1e3')` floors to 1000 whole diamonds, so "1e3" burned a thousand
     the typist never saw written out. Diamonds are counted in whole units, so
     the amount is digits and nothing else. */
  const spelledWhole = WHOLE_DIAMONDS.test(diamonds.trim());
  // AUDIT: validity used to pass while `balance` was still null (loading), so
  // a fast tap could submit an amount the player does not hold.
  const valid =
    d > 0 && spelledWhole && balance !== null && !overBalance && canMintHere && rate !== null;

  const mint = async () => {
    if (!valid || busy || busyRef.current || (target.state !== 'club' && target.state !== 'union'))
      return;
    if (!user?.id) return;
    const userId = user.id;
    const club = target.clubUuid;
    busyRef.current = true;
    setBusy(true);
    try {
      const permission = await readCashierMintScope(club);
      if (!isMounted.current) return;
      if (permission !== scope) {
        setTarget({ state: 'denied', label: 'Mint Rights Could Not Be Verified' });
        return;
      }
      // Kept on the device before the request leaves, so a lost answer is
      // retried under the same key even after this sheet has closed.
      const { operationId, resumed } = reserveChipMint(userId, club, d);
      let settled = false;
      try {
        const { data, error, status } = await supabase.rpc('fn_mint_chips_from_diamonds', {
          // Resolved uuid from the pre-flight, never the raw route param.
          p_club_id: club,
          p_diamonds: d,
          p_op_id: operationId,
        });
        if (error) {
          // A refusal of THIS request says nothing about an earlier one that
          // got no answer, so a resumed key is kept.
          settled = !resumed && classifyCashierRpcFailure(error, status) === 'refused';
          throw error;
        }
        const res = data as {
          success?: boolean;
          error?: string;
          scope?: string;
          chips?: number;
          diamonds_after?: number;
          replayed?: boolean;
        } | null;
        if (res?.success === false) {
          settled = !resumed;
          throw new Error(res.error || 'Mint Refused');
        }
        if (res?.success !== true || res.scope !== scope)
          throw new Error('Mint Outcome Needs Verification');
        settled = true;
        if (!isMounted.current) return;
        setBalance(Number(res.diamonds_after) || 0);
        const minted = `${fmt(Number(res.chips) || chips)} Chips`;
        const bank = res.scope === 'union' ? 'Union Bank' : 'Club Bank';
        toast?.success?.(
          res.replayed
            ? `That Mint Had Already Gone Through. ${minted} Are In The ${bank}`
            : `Minted ${minted} Into The ${bank}`
        );
      } finally {
        if (settled) settleChipMint(userId, club, d, operationId);
        if (isMounted.current) setUnresolved(unresolvedChipMints(userId, club));
      }
      masterBus.emit('BALANCE_UPDATED', { source: 'chip_mint', userId });
      onMinted?.();
      onClose();
    } catch (e) {
      reportError(e, 'ChipMintModal.mint');
      if (isMounted.current) toast?.error?.(safeErrorMessage(e, 'Mint Failed'));
      // The burn may have landed: the figure on screen is re-read, not trusted.
      await readBalance(userId, () => isMounted.current, true);
    } finally {
      busyRef.current = false;
      if (isMounted.current) setBusy(false);
    }
  };

  return (
    <div
      className="cmm-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Chip Mint"
      onClick={() => !busy && onClose()}
    >
      <div ref={panelRef} className="cmm-panel sc-held" onClick={(e) => e.stopPropagation()}>
        <SpadeConsole
          onClose={busy ? undefined : onClose}
          as="div"
          eyebrow="Club Bank"
          title="Chip Mint"
          subtitle={
            rate
              ? `${fmt(rate)} Diamonds = 1 Chip`
              : rateFailed
                ? 'Rate Unavailable'
                : 'Reading Rate...'
          }
          // The pill slot is painted in the master: never leave it unlabelled.
          pill={
            target.state === 'loading'
              ? 'Checking'
              : busy
                ? 'Minting'
                : !canMintHere
                  ? 'Refused'
                  : balanceFailed || overBalance
                    ? 'Attention'
                    : 'Ready'
          }
          pillInk={
            target.state === 'loading' || busy
              ? 'gold'
              : !canMintHere || balanceFailed || overBalance
                ? 'red'
                : 'green'
          }
          {...(canMintHere
            ? {
                plates: {
                  secondary: {
                    label: 'Cancel',
                    onClick: onClose,
                    disabled: busy,
                    'aria-label': 'Cancel Chip Mint',
                  },
                  /* The blue glass carries the one thing this sheet exists to
                     do, and it is the only control that burns a diamond. */
                  primary: {
                    label: busy ? 'Minting...' : 'Mint Chips',
                    ink: 'white' as const,
                    onClick: mint,
                    disabled: !valid || busy,
                  },
                },
              }
            : { foot: 'foot' as const })}
        >
          <div className="cmm-rows">
            <div className="cmm-row">
              <span className="cmm-label sc-label sc-ink--blue">Your Diamonds</span>
              <span className="cmm-value sc-ink--silver">
                {balance === null ? (balanceFailed ? 'Unavailable' : '...') : fmt(balance)}
              </span>
            </div>

            {/* Where the chips land — resolved before anything is spent. */}
            {target.state === 'loading' && (
              <div className="cmm-row">
                <span className="cmm-label sc-label sc-ink--blue">Destination</span>
                <span className="cmm-value sc-ink--muted">Checking Mint Rights...</span>
              </div>
            )}
            {target.state === 'club' && (
              <div className="cmm-row">
                <span className="cmm-label sc-label sc-ink--blue">Minting Into</span>
                <span className="cmm-value sc-ink--silver">{target.label}</span>
              </div>
            )}
            {target.state === 'union' && (
              <div className="cmm-row">
                <span className="cmm-label sc-label sc-ink--blue">Minting Into</span>
                <span className="cmm-value sc-ink--gold">{target.label}</span>
              </div>
            )}
            {target.state === 'revoked' && (
              <div className="cmm-blocked sc-ink--red" role="alert">
                Chip Mint Is Revoked For Clubs Inside {target.label}. Chips Flow From The Union -
                Mint From The Union Instead.
              </div>
            )}
            {target.state === 'denied' && (
              <div className="cmm-blocked sc-ink--red" role="alert">
                {target.label}
              </div>
            )}
          </div>

          {canMintHere && (
            <>
              {lastMint && (
                <div className="cmm-rows">
                  <div className="cmm-row">
                    <span className="cmm-label sc-label sc-ink--blue">Your Last Mint</span>
                    <span className="cmm-value sc-ink--silver">
                      {fmt(lastMint.diamonds)} Diamonds, {formatDateTime(lastMint.at)}
                    </span>
                  </div>
                </div>
              )}
              {landed.length > 0 && (
                <div className="cmm-blocked sc-ink--green" role="status">
                  Your Unanswered Mint Of {landed.map((mint) => fmt(mint.diamonds)).join(' And ')}{' '}
                  Diamonds Went Through.
                </div>
              )}

              {/* The amount: a groove cut in the glass, no well and no rim. */}
              <input
                className="cmm-input"
                type="number"
                inputMode="numeric"
                min={1}
                step={100}
                value={diamonds}
                onChange={(e) => setDiamonds(e.target.value)}
                placeholder="Diamonds To Convert"
                aria-label="Diamonds To Convert"
                autoFocus
              />

              <div className="cmm-quick">
                {[100, 500, 1000, 10000].map((q) => (
                  <button
                    key={q}
                    type="button"
                    className="cmm-quick-word"
                    disabled={balance === null || q > balance}
                    onClick={() => setDiamonds(String(q))}
                  >
                    {fmt(q)}
                  </button>
                ))}
                <button
                  type="button"
                  className="cmm-quick-word cmm-max"
                  disabled={!balance}
                  onClick={() => setDiamonds(String(balance ?? 0))}
                >
                  Max
                </button>
              </div>

              <div className="cmm-rows">
                <div className={`cmm-row ${valid ? '' : 'cmm-row-dim'}`}>
                  <span className="cmm-label sc-label sc-ink--blue">You Receive</span>
                  <span className="cmm-value sc-ink--green">
                    {rate ? `${fmt(chips)} Chips` : rateFailed ? 'Unavailable' : '...'}
                  </span>
                </div>

                {unresolved.length > 0 && (
                  <div className="cmm-blocked sc-ink--red" role="alert">
                    A Mint Of {unresolved.map(fmt).join(' And ')} Diamonds Got No Answer And May
                    Have Gone Through. Check Your Diamonds Above: Minting The Same Amount Again
                    Cannot Burn Them Twice.
                  </div>
                )}

                {overBalance && (
                  <div className="cmm-blocked sc-ink--red" role="alert">
                    You Only Hold {fmt(balance ?? 0)} Diamonds.
                  </div>
                )}
                {diamonds.trim() !== '' && !spelledWhole && (
                  <div className="cmm-blocked sc-ink--red" role="alert">
                    Enter A Whole Number Of Diamonds.
                  </div>
                )}
              </div>
            </>
          )}

          {/* The refusal states have one thing to do, so the foot stays the
              flat cap and the action is a lit word on the glass. */}
          {!canMintHere && (
            <div className="cmm-close">
              <button type="button" className="cmm-close-word" disabled={busy} onClick={onClose}>
                Close
              </button>
            </div>
          )}
        </SpadeConsole>
      </div>
    </div>
  );
}
