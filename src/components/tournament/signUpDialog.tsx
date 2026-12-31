/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  signUpDialog — THE tournament buy-in confirmation. There is only one.
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Dan 2026-08-25 (binding): "You don't need a secondary confirmation for buy
 * ins. That's not needed."
 *
 * WHAT HE WAS SEEING. Registering from the tournament details page asked twice:
 *
 *   1. `TournamentDetails`' own "Sign Up" card — entry fee, bounty, start time,
 *      wallet balance, the unregister warning. Confirm.
 *   2. and then, immediately, `useTournamentRegistration.register`'s generic
 *      `confirmDialog({ title: 'Confirm Buy In' })` — "Register for X? This
 *      will debit 50 from your wallet." Confirm again.
 *
 * The two were unaware of each other: (1) lived in the page's local state, (2)
 * was buried in the hook every register button in the app funnels through. So
 * every path that used the hook WITHOUT its own card showed only the terse one,
 * and the one page with the good card showed both.
 *
 * Deleting (2) outright would have left those other paths taking money with no
 * confirmation at all. So instead the GOOD card is promoted to be the single
 * confirmation, and the hook shows it: one dialog, everywhere, with the numbers
 * a player actually needs before spending.
 *
 * Same imperative shape as `confirmDialog` — one `<SignUpHost/>` at the app
 * root, `await signUpDialog(...)` from anywhere, resolves true on Confirm and
 * false on cancel / backdrop / escape.
 *
 * ─── THIS FILE TAKES MONEY. THE RULES IT OBEYS ───────────────────────────────
 *
 * Every one of these is a defect found in the first version of this file during
 * an adversarial audit on 2026-08-25, hours after it shipped. Read them before
 * changing anything here.
 *
 *  R1  ONE REQUEST, ONE ANSWER. `settle` takes the request id it is answering
 *      and ignores anything that is not the current head. The first version
 *      popped the head unconditionally, so two settles in one React batch (a
 *      double-tapped Confirm, or Escape landing in the same batch as a click)
 *      resolved request #1 AND silently resolved queued request #2 `true` —
 *      confirming a buy-in for a tournament whose card the player never saw.
 *
 *  R2  NEVER RESOLVE INSIDE A STATE UPDATER. `head.resolve(...)` used to run
 *      inside the `setQueue` updater. React runs updaters twice under
 *      StrictMode and may discard a render under concurrent rendering; the
 *      thing on the other end of that resolve debits a wallet. Resolution now
 *      happens in the event handler, before the state change.
 *
 *  R3  A PENDING PROMISE MUST ALWAYS SETTLE. Unmount drains the queue and
 *      resolves everything `false`. The first version dropped them, and the
 *      caller (`useTournamentRegistration`) awaits this AFTER flipping its
 *      re-entrancy ref — so one hung promise bricked that Register button for
 *      the rest of the session, silently.
 *
 *  R4  ONE HOST WINS. The unmount cleanup only clears the module bridge if it
 *      still points at this host, so a remount during HMR cannot null out the
 *      live one.
 *
 *  R5  ON TOP OF EVERYTHING. z-index is the highest in the app. The first
 *      version used 1000 and the app has ~20 overlays above that, including the
 *      offline banner at 9999 — the sole buy-in confirmation was paintable-over.
 *
 *  R7  AN UNREADABLE BALANCE IS NOT A BALANCE OF ZERO. The gate reads
 *      `WalletService.readPlayerBalance`, which returns `balance: null` when
 *      the read failed. `getPlayerBalance` returns 0 for every failure — RPC
 *      error, RLS denial, an unresolvable club id — and the first version of
 *      this file gated on it, so a funded player could be shown "Insufficient
 *      Balance" and a disabled Confirm because a query did not come back.
 *      Unknown must always fail OPEN; the server RPC is the real gate.
 *
 *  R6  THE BALANCE IS CLUB-SCOPED. `getPlayerBalance` defaults to the AMBIENT
 *      club, so a global-lobby or union buy-in read the wrong wallet and could
 *      disable Confirm for a player who is funded in the right one. The club is
 *      passed in, and an unreadable balance never blocks — the server RPC is
 *      the real gate.
 */

import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useInRouterContext, useNavigate } from 'react-router-dom';
import './signUpDialog.css';
import { WalletService } from '../../services/WalletService';
import { SpadeConsole } from '../console/SpadeConsole';
import { formatBuyIn, money, moneyExact, totalBuyIn } from '../../utils/buyIn';
import { reportError } from '../../utils/errorReporter';
import { loadSignUpArtwork, readySignUpArtwork } from './signUpArtwork';
import { freeBuyTicketCardValue, type FreeBuyTicketBook } from '../../utils/freeBuyTickets';
import { formatPrizeAtUnit, moneyWordAtUnit } from '../../utils/format';
import { CHIP_UNIT_CENTS, DIAMOND_UNIT_CENTS } from '../../../server/src/tournament/tournamentUnit';
import {
  FREEROLL_PROMO_DISCLOSURE,
  isFreerollTournamentLike,
} from '../../lib/freerollPromoDisclosure';
import { PromoRulesInlineLink } from '../legal/PromoRulesInlineLink';
// Never import the artwork catalogue into the initial app bundle. If it cannot
// load, the exact tournament name still identifies the purchase.
const LateArtwork = lazy(loadSignUpArtwork);
const DiamondsToChipsButton = lazy(() => import('../games/DiamondsToChipsButton'));

export interface SignUpDialogOptions {
  artworkTournament?: object;
  signal?: AbortSignal;
  /** Tournament name, shown as its own row. */
  name: string;
  /** `tournaments.buy_in_amount` — the prize-pool share. */
  buyInAmount: number;
  /** `tournaments.buy_in_fee` — the house cut. */
  buyInFee?: number | null;
  /** Bounty per head, when this is a bounty event. Omitted or 0 hides the row. */
  bountyAmount?: number | null;
  /**
   * THE UNIT THIS ENTRY IS PRICED IN (2026-09-21), read off the tournament's
   * own arena by `tournamentService.readTournamentUnitCents` - never guessed
   * from a figure. It decides two things on this card:
   *
   *   - the Bounty row's word. It printed "Chips" whatever the event was, so a
   *     Diamond bounty event offered a Chip head. At the chip unit the row is
   *     `money(...)` and "Chips", exactly as before; at a Diamond unit it is
   *     whole Diamonds and "Diamonds".
   *   - whether a CHIP WALLET is read at all. `fn_player_spendable_balance`
   *     falls back to the player's home chip club when the arena has no member
   *     row, so a Diamond sign-up printed a chip balance, gated Confirm on it
   *     and offered the chip cashier. A Diamond entry is paid from the Diamond
   *     wallet and refused by its own door in its own words
   *     (`insufficient_diamonds`), so no chip figure belongs on its card.
   *
   * `null` is "could not tell": the head shows the card's own unknown mark,
   * no wallet is read and a wallet debit needs a fresh confirmation after
   * the currency is known. Free entries and exact tickets have no debit.
   */
  unitCents: number | null;
  isPko?: boolean;
  isMysteryBounty?: boolean;
  /** ISO start time. Omitted hides the row (a Sit & Go has no clock). */
  startTime?: string | null;
  startsWhenFull?: boolean;
  /** Whose wallet to check. Omitted skips the balance row and the funds gate. */
  userId?: string | null;
  /**
   * Which club's chips this buy-in spends. See R6 — without it the balance is
   * read against whatever club the player was last looking at, which is the
   * wrong wallet for a global-lobby, XMTT or union-games entry.
   */
  clubId?: string | null;
  /** Actual tournament union scope, independent of the selected wallet club. */
  unionId?: string | null;
  /**
   * The tournament being entered. When set, the balance row reads the wallet
   * the ENTRY will be charged to (2026-10-12): a union event charges one of
   * the player's member clubs, never the union's house club that `clubId`
   * names, so reading by club showed 0 Chips to a player who could pay.
   */
  tournamentId?: string | null;
  /** Late registration reads differently from signing up before the off. */
  isLateRegistration?: boolean;
  /** Exact noncash entry instrument selected by the server before this opens. */
  tournamentTicketId?: string | null;
  promoChipBuyIn?: boolean;
  /**
   * The Free Buy ticket book this entry draws on (owner, 2026-11-06), read by
   * the registration hook. Null or absent prints no ticket row.
   */
  freeBuyTickets?: FreeBuyTicketBook | null;
  /** True when the event is a freeroll or Free Buy whose winnings pay in Promo Chips. */
  isFreeroll?: boolean;
}

interface SignUpRequest {
  id: number;
  opts: SignUpDialogOptions;
  resolve: (value: boolean) => void;
}

let enqueue: ((req: SignUpRequest) => void) | null = null;
let counter = 0;

/**
 * THE HOST LOADS AFTER THE FIRST SCREEN (2026-12-31). Every register button is on a page that loads
 * this file too, so the host is there within a commit of the page. A tap that beats it waits for it,
 * briefly; one that never gets a host is answered false and says so, never left hanging (R3).
 */
export const HOST_WAIT_MS = 10_000;
const waiting = new Map<SignUpRequest, ReturnType<typeof setTimeout>>();

function waitForHost(req: SignUpRequest) {
  waiting.set(
    req,
    setTimeout(() => {
      waiting.delete(req);
      console.warn('[signUpDialog] SignUpHost not mounted - resolving false');
      req.resolve(false);
      if (req.opts.signal?.aborted) return;
      void import('../../core/MasterBus').then(({ masterBus }) =>
        masterBus.emit('SHOW_TOAST', {
          severity: 'warning',
          message: 'The Sign Up Window Did Not Open. Nothing Was Charged. Please Try Again.',
          source: 'signUpDialog',
        })
      );
    }, HOST_WAIT_MS)
  );
}

/**
 * Ask the player to confirm a tournament buy-in. Resolves true on confirm.
 *
 * Resolves FALSE when no host arrives. Never falls back to registering
 * unconfirmed: a missing dialog must cost a player nothing.
 */
export function signUpDialog(opts: SignUpDialogOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const req = { id: ++counter, opts, resolve };
    if (enqueue) enqueue(req);
    else waitForHost(req);
  });
}

function formatStart(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-US', {
    month: '2-digit',
    day: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/**
 * The way out of an empty wallet, which needs the router to take it.
 * SignUpHost itself must NOT ask for the router: it is mounted once at the app
 * root and is rendered on its own by tests that have no Router around it, and
 * useNavigate throws there. Asking for it here keeps that dependency inside the
 * one branch that only ever renders inside the running app, and outside a
 * router the door simply is not offered, because there is nowhere to go.
 */
function SignUpDiamondsDoor({
  clubId,
  onGo,
}: {
  clubId: string | null;
  onGo: (path: string) => void;
}) {
  const inRouter = useInRouterContext();
  if (!inRouter) return null;
  return <SignUpDiamondsDoorRouted clubId={clubId} onGo={onGo} />;
}

function SignUpDiamondsDoorRouted({
  clubId,
  onGo,
}: {
  clubId: string | null;
  onGo: (path: string) => void;
}) {
  const navigate = useNavigate();
  return (
    <Suspense fallback={null}>
      <DiamondsToChipsButton
        clubId={clubId}
        size="compact"
        onGo={(path) => {
          onGo(path);
          navigate(path);
        }}
      />
    </Suspense>
  );
}

/** Mount ONCE at the app root, beside ConfirmHost. */
export function SignUpHost() {
  const [queue, setQueue] = useState<SignUpRequest[]>([]);
  // An older wallet read must never appear on the next queued request,
  // even during the render before the balance effect runs.
  const [wallet, setWallet] = useState<{ id: number; balance: number | null } | null>(null);
  /**
   * THE QUEUE ITSELF. `queue` state exists only to trigger a render.
   *
   * R8 (2026-08-25, second audit): this ref used to be synced DURING RENDER
   * (`queueRef.current = queue`), which meant it lagged the truth by one
   * commit. A request enqueued in the same batch as an unmount was therefore
   * invisible to the cleanup below and its promise hung forever — which is
   * precisely the R3 failure, surviving R3's fix. It also made `settle` unable
   * to see a request that had only just been enqueued.
   *
   * The ref is now written SYNCHRONOUSLY by `enqueue` and by `settle`, before
   * any state update, so it is never behind. Writing a ref during render is
   * also forbidden by React (a discarded speculative render still mutates it),
   * and this removes the last one in the file.
   */
  const queueRef = useRef<SignUpRequest[]>([]);
  /** Ids already answered, so a second settle for the same request is a no-op. */
  const settledRef = useRef<Set<number>>(new Set());
  const cardRef = useRef<HTMLDivElement | null>(null);
  /** Where focus was before we stole it, so it can be given back. */
  const restoreFocusRef = useRef<Element | null>(null);

  /**
   * R1 + R2: resolve OUTSIDE the state updater, and only ever for the request
   * whose id was captured when the control was rendered.
   */
  const settle = useCallback((id: number, result: boolean) => {
    if (settledRef.current.has(id)) return;
    settledRef.current.add(id);
    const req = queueRef.current.find((r) => r.id === id);
    queueRef.current = queueRef.current.filter((r) => r.id !== id);
    if (req) req.resolve(result);
    setQueue(queueRef.current);
  }, []);

  useEffect(() => {
    const mine = (req: SignUpRequest) => {
      const { signal } = req.opts;
      if (signal?.aborted) {
        req.resolve(false);
        return;
      }
      if (
        req.opts.tournamentId &&
        req.opts.userId &&
        queueRef.current.some(
          ({ opts }) =>
            opts.tournamentId === req.opts.tournamentId && opts.userId === req.opts.userId
        )
      ) {
        req.resolve(false);
        return;
      }
      if (signal) {
        const close = () => settle(req.id, false);
        signal.addEventListener('abort', close, { once: true });
        const resolve = req.resolve;
        req.resolve = (value) => {
          signal.removeEventListener('abort', close);
          resolve(value);
        };
      }
      // Ref first, synchronously — see R8. State second, purely to re-render.
      queueRef.current = [...queueRef.current, req];
      setQueue(queueRef.current);
    };
    enqueue = mine;
    for (const [req, timer] of waiting) {
      clearTimeout(timer);
      waiting.delete(req);
      mine(req);
    }
    return () => {
      // R4: only stand down if this host is still the live one.
      if (enqueue === mine) enqueue = null;
      // R3: nothing may be left hanging. A pending buy-in prompt that never
      // settles brings its caller's Register button down with it.
      const pending = queueRef.current;
      queueRef.current = [];
      for (const req of pending) {
        if (settledRef.current.has(req.id)) continue;
        settledRef.current.add(req.id);
        req.resolve(false);
      }
    };
  }, [settle]);

  const current = queue[0] || null;
  const userId = current?.opts.userId;
  const clubId = current?.opts.clubId ?? null;
  const tournamentId = current?.opts.tournamentId ?? null;
  const usesTournamentTicket = Boolean(current?.opts.tournamentTicketId);
  /* A chip wallet belongs on this card only when the entry is priced in chips.
     `undefined` (an options object built without a unit) is treated as the
     unread answer it is. */
  const unit = current?.opts.unitCents;
  const unitCents = unit === CHIP_UNIT_CENTS || unit === DIAMOND_UNIT_CENTS ? unit : null;
  const pricedInChips = unitCents === CHIP_UNIT_CENTS;
  const pricedInDiamonds = unitCents === DIAMOND_UNIT_CENTS;

  // Read the balance when a request becomes current, not when the host mounts —
  // a figure fetched at app start would be stale by the time anyone buys in.
  useEffect(() => {
    let alive = true;
    if (!current || !userId || usesTournamentTicket || !pricedInChips) {
      setWallet(null);
      return;
    }
    setWallet(null);
    (async () => {
      try {
        /* R6: the club that owns this buy-in, not whichever club is ambient.
           R7: `readPlayerBalance`, NOT `getPlayerBalance` — see that method.
           getPlayerBalance collapses every failure into the number 0, so a
           refused RPC, an unresolvable club id or a dropped connection all
           arrived here as "you have no chips" and DISABLED Confirm for a
           funded player. `balance: null` means we could not find out, and the
           gate below treats that as unknown rather than as zero. */
        const r = await WalletService.readPlayerBalance(
          userId,
          tournamentId ? { clubId, tournamentId } : { clubId }
        );
        if (alive) setWallet({ id: current.id, balance: r.balance });
      } catch (e) {
        // readPlayerBalance already reports its own failures and returns null,
        // so this only catches something truly unexpected. Same rule: unknown,
        // never zero.
        reportError(e, 'SignUpHost.balance', { userId });
        if (alive) setWallet(null);
      }
    })();
    return () => {
      alive = false;
    };
  }, [current, userId, clubId, tournamentId, usesTournamentTicket, pricedInChips]);

  // Bind before paint so the first visible frame already accepts Escape and Tab.
  useLayoutEffect(() => {
    if (!current) return;
    const id = current.id;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        /* NOT `stopPropagation`. This listener is on `window` in the CAPTURE
           phase, which is the very first node in the propagation path, so
           stopping it there blocked Escape for EVERY deeper listener in the app
           — React's synthetic root included — for as long as this dialog was
           open. Cancelling the dialog is all that is wanted; nothing else in
           the tree is above it to conflict with. */
        e.preventDefault();
        settle(id, false);
        return;
      }
      // A modal that takes money must not let Tab wander onto the page behind
      // it. Two focusables (Cancel, Confirm) plus the close button, cycled.
      if (e.key !== 'Tab' || !cardRef.current) return;
      const focusables = cardRef.current.querySelectorAll<HTMLElement>('button:not([disabled])');
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      /* `inside` deliberately EXCLUDES the card element itself. When Confirm is
         disabled the open-effect focuses the card as a fallback, and
         `card.contains(card)` is true — so the old test thought focus was
         already inside a control and trapped nothing, letting Shift+Tab walk
         out onto the page behind a dialog that takes money. Anything that is
         not one of the buttons is treated as outside and pulled back in. */
      const inside =
        active instanceof Node && active !== cardRef.current
          ? cardRef.current.contains(active)
          : false;
      if (!inside) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [current, settle]);

  // Move focus in when a card opens, and hand it back when it closes.
  useEffect(() => {
    if (!current) return;
    restoreFocusRef.current = document.activeElement;
    const t = setTimeout(() => {
      const btn = cardRef.current?.querySelector<HTMLElement>('.btn-confirm:not([disabled])');
      (btn ?? cardRef.current)?.focus();
    }, 0);
    return () => {
      clearTimeout(t);
      const back = restoreFocusRef.current as HTMLElement | null;
      if (back && typeof back.focus === 'function' && document.contains(back)) back.focus();
    };
  }, [current]);

  if (!current) return null;

  return (
    <SignUpDialogCard
      current={current}
      wallet={wallet}
      unitCents={unitCents}
      cardRef={cardRef}
      settle={settle}
      clubId={clubId}
      usesTournamentTicket={usesTournamentTicket}
      pricedInDiamonds={pricedInDiamonds}
      pricedInChips={pricedInChips}
    />
  );
}

function SignUpDialogCard({
  current,
  wallet,
  unitCents,
  cardRef,
  settle,
  clubId,
  usesTournamentTicket,
  pricedInDiamonds,
  pricedInChips,
}: {
  current: SignUpRequest;
  wallet: { id: number; balance: number | null } | null;
  unitCents: number | null;
  cardRef: React.RefObject<HTMLDivElement | null>;
  settle: (id: number, result: boolean) => void;
  clubId: string | null;
  usesTournamentTicket: boolean;
  pricedInDiamonds: boolean;
  pricedInChips: boolean;
}) {
  const [entryFreeze, setEntryFreeze] = useState<{
    frozen: boolean;
    label: string | undefined;
    clock: string | null;
  }>({ frozen: false, label: undefined, clock: null });

  useEffect(() => {
    let cancelled = false;
    let unsub: (() => void) | null = null;
    let tick: ReturnType<typeof setInterval> | null = null;

    void Promise.all([
      import('../../hooks/useEntryFreeze'),
      import('../../utils/entryFreeze'),
      import('../../utils/serverClock'),
    ])
      .then(([freezeMod, utilMod, clockMod]) => {
        if (cancelled) return;
        const sync = () => {
          const freeze = freezeMod.getEntryFreeze();
          const now = clockMod.serverNow();
          const secondsLeft =
            freeze.frozen && freeze.endsAtMs !== null && freeze.endsAtMs > now
              ? utilMod.secondsUntil(freeze.endsAtMs, now)
              : null;
          setEntryFreeze({
            frozen: freeze.frozen,
            label: utilMod.entryFreezeLabel(freeze, now),
            clock: secondsLeft !== null ? utilMod.formatClock(secondsLeft) : null,
          });
        };
        unsub = freezeMod.subscribeEntryFreeze(sync);
        sync();
        tick = setInterval(sync, 1000);
      })
      .catch(() => {
        /* entry freeze guard is still enforced server-side */
      });

    return () => {
      cancelled = true;
      unsub?.();
      if (tick) clearInterval(tick);
    };
  }, []);

  // Decided once per card: swapping it mid-card would remount the picture.
  const [Artwork] = useState(() => readySignUpArtwork() ?? LateArtwork);

  const isMaintenanceFrozen = entryFreeze.frozen;
  const o = current.opts;
  const id = current.id;
  const { tournamentId, userId, isLateRegistration } = o;
  const balance = wallet?.id === id ? wallet.balance : null;
  const cost = totalBuyIn(o.buyInAmount, o.buyInFee ?? 0, o);
  const startLabel = o.startsWhenFull ? 'When Full' : formatStart(o.startTime);
  const short = !usesTournamentTicket && balance !== null && balance < cost;
  /* A CARD NOBODY CAN ANSWER LEAVES A RECORD (2026-12-24). The hidden Confirm
     raised no error, so it was known only because a player said so. A break or
     an empty wallet explains why someone closes and comes back; neither is a
     fault. */
  const explainedRef = useRef(false);
  explainedRef.current = isMaintenanceFrozen || short;
  const confirmedIdRef = useRef(0);
  useEffect(() => {
    const entry = { tournamentId, userId, late: isLateRegistration === true };
    const card = cardRef.current;
    const openedAt = Date.now();
    let closed = false;
    let stopWatching: (() => void) | undefined;
    // Loaded with the card, not with the app. A watch that cannot load must not
    // cost the player the card.
    const watching = import('../../lib/entryCardWatch').then(
      (watch) => {
        watch.noteEntryCardOpened(entry, openedAt);
        if (card && !closed) stopWatching = watch.watchEntryConfirm(card, entry);
        return watch;
      },
      () => null
    );
    // Cancel, the X, Escape, the browser's Back: every way out passes here.
    return () => {
      closed = true;
      stopWatching?.();
      if (confirmedIdRef.current === id || explainedRef.current) return;
      const closedAt = Date.now();
      void watching.then((watch) => watch?.noteEntryCardClosed(entry, closedAt));
    };
  }, [id, tournamentId, userId, isLateRegistration, cardRef]);
  const artworkRow = o.artworkTournament as
    | { free_buy?: boolean | null; tournament_type?: string | null }
    | undefined;
  const isFreeroll =
    o.isFreeroll ??
    isFreerollTournamentLike({
      buy_in_amount: o.buyInAmount,
      free_buy: artworkRow?.free_buy ?? (o.freeBuyTickets?.applies ? true : null),
      tournament_type: artworkRow?.tournament_type ?? null,
    });
  const missingCurrency =
    !usesTournamentTicket &&
    unitCents === null &&
    (Number(o.buyInAmount) > 0 || Number(o.buyInFee) > 0);
  /* The head, at the entry's unit. `--` is this card's own unknown mark, the
     one the balance row has always used for a figure it could not read. */
  const headText =
    unitCents === null
      ? '--'
      : `${
          pricedInChips ? money(o.bountyAmount || 0) : formatPrizeAtUnit(o.bountyAmount, unitCents)
        } ${moneyWordAtUnit(unitCents)}`;

  return (
    <div className="signup-overlay" onClick={() => settle(id, false)}>
      <div
        className="signup-modal"
        ref={cardRef}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`signup-title-${id}`}
      >
        {/* THE CONSOLE (#ClubArenaConsole, 2026-09-08). The card is Dan's
            approved spade master: the tournament name is the eyebrow, SIGN UP
            or LATE REGISTER is engraved in the header well, the state sits in
            the well's painted pill slot, the money prints as rows on the black
            glass, and CANCEL / CONFIRM are the two plates painted into the
            foot. `btn-confirm` stays on the primary plate because the
            open-effect above focuses it by that exact selector, and the focus
            trap cycles `button:not([disabled])` inside this card - both plates
            are buttons, so both are still trapped. The global `btn` dress is
            NOT on them: the plate is painted in the art and paints nothing
            itself, and `.btn`'s `justify-content: center` stops the plate's
            grid track from stretching, which collapsed the label's face to a
            fraction of the text and clipped CANCEL and CONFIRM (measured
            2026-09-13: a 25.8px face under a 36.9px word). The X in the corner
            is the console's own painted close zone (Dan 2026-09-23: "an X in
            the top right of every popup"), and it settles FALSE exactly as
            Cancel, Escape and the backdrop do - it is not a third foot
            control. */}
        <SpadeConsole
          onClose={() => settle(id, false)}
          as="div"
          className="signup-console"
          eyebrow={o.name}
          title={o.isLateRegistration ? 'Late Register' : 'Sign Up'}
          titleId={`signup-title-${id}`}
          pill={short ? 'Short' : o.isLateRegistration ? 'Late' : 'Entry'}
          pillInk={short ? 'red' : o.isLateRegistration ? 'gold' : 'blue'}
          plates={{
            secondary: {
              label: 'Cancel',
              className: 'btn-cancel',
              onClick: () => settle(id, false),
              'aria-label': 'Cancel Sign Up',
            },
            primary: {
              label: isMaintenanceFrozen ? (entryFreeze.label ?? 'Opening Shortly') : 'Confirm',
              ink: 'white' as const,
              className: 'btn-confirm',
              onClick: () => {
                confirmedIdRef.current = id;
                settle(id, true);
              },
              disabled: short || missingCurrency || isMaintenanceFrozen,
            },
          }}
        >
          {o.artworkTournament && !o.startsWhenFull && (
            <Suspense fallback={null}>
              <Artwork tournament={o.artworkTournament} variant="signup" />
            </Suspense>
          )}
          <div className="signup-row">
            <span className="signup-label sc-label sc-ink--blue">Tournament</span>
            <span className="signup-value sc-ink--silver">{o.name}</span>
          </div>

          {usesTournamentTicket ? (
            /* The server already picked the exact ticket; no chips move, so
               there is no figure to print and no balance to gate on. */
            <div className="signup-row total">
              <span className="signup-label sc-label sc-ink--blue">Entry</span>
              <span className="signup-value sc-ink--silver">
                {o.promoChipBuyIn ? 'Promo Chip Buy-In' : 'Tournament Ticket'}
              </span>
            </div>
          ) : (
            /* One line, not three. The player is deciding on the TOTAL; where it
               splits is the second question. See utils/buyIn formatBuyIn.
               EXACT, never compacted: this is the figure the server charges. */
            <div className="signup-row total">
              <span className="signup-label sc-label sc-ink--blue">Entry Fee</span>
              <span className="signup-value sc-ink--silver">
                {formatBuyIn(o.buyInAmount, o.buyInFee ?? 0, o)}
                {cost > 0 && unitCents !== null && (
                  <small className="signup-unit"> {moneyWordAtUnit(unitCents)}</small>
                )}
              </span>
            </div>
          )}

          {/* A free entry draws one of the player's five daily Free Buy
              tickets, from the book of the event's own gaming day. */}
          {o.freeBuyTickets?.applies && (
            <div className="signup-row">
              <span className="signup-label sc-label sc-ink--blue">Free Buy Ticket</span>
              <span className="signup-value sc-ink--silver">
                {freeBuyTicketCardValue(o.freeBuyTickets)}
              </span>
            </div>
          )}

          {(o.bountyAmount ?? 0) > 0 && (
            <div className="signup-row">
              <span className="signup-label sc-label sc-ink--blue">
                {o.isMysteryBounty ? 'Mystery Pool' : 'Bounty'}
              </span>
              <span className="signup-value signup-value--bounty">
                {headText}
                {o.isPko && ' (PKO)'}
                {/* A mystery head is what the entry puts in the chest pool,
                    not a flat bounty on the player (Dan 2026-10-22). */}
                {o.isMysteryBounty && ' Per Entry'}
              </span>
            </div>
          )}

          {startLabel && (
            <div className="signup-row">
              <span className="signup-label sc-label sc-ink--blue">Start Time</span>
              <span className="signup-value sc-ink--silver">{startLabel}</span>
            </div>
          )}

          {o.userId && !usesTournamentTicket && !pricedInDiamonds && (
            <div className="signup-row">
              <span className="signup-label sc-label sc-ink--blue">Your Balance</span>
              <span
                className={`signup-value${
                  balance === null ? '' : short ? ' signup-value--short' : ' signup-value--ok'
                }`}
              >
                {balance === null ? '--' : `${moneyExact(balance)} Chips`}
              </span>
            </div>
          )}

          {pricedInChips && !usesTournamentTicket && balance !== null && !short && cost > 0 && (
            <div className="signup-row">
              <span className="signup-label sc-label sc-ink--blue">After Entry</span>
              <span className="signup-value signup-value--ok">
                {moneyExact(balance - cost)} Chips
              </span>
            </div>
          )}

          {isMaintenanceFrozen && (
            <p
              className="signup-note signup-note--error"
              role="alert"
              data-testid="signup-maintenance-break-notice"
            >
              {entryFreeze.clock !== null
                ? `We Are On A 5-Minute Maintenance Break. You Can Register In ${entryFreeze.clock}.`
                : 'We Are On A Short Maintenance Break. Registration Will Reopen Shortly.'}
            </p>
          )}
          {missingCurrency && (
            <p className="signup-note signup-note--error" role="alert">
              Entry Currency Unavailable. Cancel And Reopen Registration To Check Again.
            </p>
          )}
          {short && (
            <p className="signup-note signup-note--error" role="alert">
              Insufficient Balance. Please Add Chips Via Your Cashier.
            </p>
          )}
          {short && (
            <SignUpDiamondsDoor
              clubId={clubId}
              onGo={() => {
                settle(id, false);
              }}
            />
          )}
          {isFreeroll && (
            <p
              className="signup-note signup-note--promo"
              data-testid="signup-freeroll-promo-disclosure"
            >
              {FREEROLL_PROMO_DISCLOSURE}{' '}
              <PromoRulesInlineLink
                label="Promo Rules"
                className="signup-promo-link"
                onNavigate={() => settle(id, false)}
              />
            </p>
          )}
          {/* True for any event you are entering BEFORE the off: a scheduled
              one until its clock, and a starts-when-full Sit And Go until its
              field fills and it launches (migration 20261122185915). A late
              registration cannot be unregistered. */}
          {o.isLateRegistration && (
            <p className="signup-note">Late Entries Cannot Be Unregistered</p>
          )}
          {!o.isLateRegistration && !!startLabel && (
            <p className="signup-note">You Can Unregister Any Time Before The Tournament Starts</p>
          )}
        </SpadeConsole>
      </div>
    </div>
  );
}

export default signUpDialog;
