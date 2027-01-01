import { useEffect, useRef, useState } from 'react';
import { reportError } from '../../../utils/errorReporter';
import { masterBus } from '../../../core/MasterBus';
import { createPortal } from 'react-dom';
import {
  claimChips,
  claimDestinations,
  returnLabels,
  chipAmount,
  labels,
  sourceLabels,
  loadCashier,
  loadClubs,
  movable,
  openingClaim,
  openingSend,
  sendChips,
  usualReturn,
} from './messengerChipTransfer.mjs';
import { isOfficialMessengerAccount } from './messengerDock.mjs';
import { openingClub } from './messengerChipClubs.mjs';
import {
  DUPLICATE_CONFIRM_COOLDOWN_SECONDS,
  findRecentDuplicateCashierSends,
  formatDuplicateSendMessage,
  recordFailSafeMetric,
  recordRecentCashierSend,
} from '../../../services/cashierDuplicateSendGuard';

const blue = {
  minHeight: 44,
  padding: '0 16px',
  border: '1px solid #83beff',
  borderRadius: 10,
  cursor: 'pointer',
  font: '600 14px system-ui',
  background: 'linear-gradient(#155dbd, #103d86)',
  color: 'white',
};
const secondary = { background: 'linear-gradient(#233d59, #101f31)', borderColor: '#6c839c' };
const field = {
  display: 'block',
  boxSizing: 'border-box',
  width: '100%',
  minHeight: 46,
  marginTop: 6,
  padding: '8px 10px',
  background: '#0d1520',
  color: '#f4f9ff',
  border: '1px solid #6c839c',
  outlineColor: '#00d4ff',
  font: '16px system-ui',
  borderRadius: 8,
};
const format = (n) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });

/**
 * Send Chips and Claim Back inside a direct chat. The server names the clubs in which the viewer
 * may send chips to this person (fn_messenger_chip_clubs); with none there is nothing to show.
 */
export default function MessengerChips({ db, viewer, conversation, onClub }) {
  const recipient = conversation?.otherUser?.id;
  if (
    !recipient ||
    !conversation.pokerAlias ||
    conversation.is_group ||
    conversation.isAccounting ||
    conversation.otherUser.is_club_identity ||
    isOfficialMessengerAccount(conversation) ||
    !viewer ||
    viewer === recipient ||
    conversation.isJarvis
  )
    return null;
  return (
    <ChipClubs
      key={[viewer, conversation.id, recipient, conversation.pokerAlias].join(':')}
      db={db}
      viewer={viewer}
      recipient={recipient}
      alias={conversation.pokerAlias}
      chatClubId={conversation.clubId}
      onClub={onClub}
    />
  );
}

const action = { ...blue, padding: '0 8px', fontSize: 13, whiteSpace: 'nowrap' };

const bar = {
  fontFamily: 'system-ui',
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: 6,
  padding: '4px 8px',
  background: '#10243d',
  color: '#fff',
  flexShrink: 0,
};

function ChipClubs({ db, viewer, recipient, alias, chatClubId, onClub }) {
  const [clubs, setClubs] = useState(null);
  const [chosen, setChosen] = useState(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    loadClubs(db, viewer, recipient, () => live)
      .then((found) => {
        if (!live) return;
        // The same answer keeps the same objects, so a recheck never restarts a balance read.
        setClubs((held) => (JSON.stringify(held) === JSON.stringify(found) ? held : found));
        // A choice stays while its club is still offered.
        setChosen((id) =>
          found.some((club) => club.id === id)
            ? id
            : openingClub(found, { chatClubId, pathname: window.location.pathname })
        );
      })
      .catch(() => {
        // A recheck that could not be made changes nothing: each move is checked again anyway.
        if (live) setClubs((held) => (held?.length ? held : false));
      });
    return () => {
      live = false;
    };
  }, [db, viewer, recipient, chatClubId, attempt]);

  const club = (clubs || []).find(({ id }) => id === chosen) ?? null;
  const clubId = club?.id ?? null;
  // The player's name in this chat opens the record in the same club.
  useEffect(() => {
    onClub?.(clubId ? { viewerId: viewer, playerId: recipient, clubId } : null);
    return () => onClub?.(null);
  }, [onClub, viewer, recipient, clubId]);

  if (clubs === false)
    return (
      <div style={bar}>
        <span role="status" style={{ flex: 1, fontSize: 13 }}>
          Chip Transfers Could Not Be Checked.
        </span>
        <button
          type="button"
          style={{ ...action, ...secondary }}
          onClick={() => {
            setClubs(null);
            setAttempt((n) => n + 1);
          }}
        >
          Retry
        </button>
      </div>
    );
  if (!clubs?.length) return null;
  return (
    <div style={bar}>
      {clubs.length > 1 && (
        <select
          aria-label="Club For These Chips"
          value={chosen ?? ''}
          onChange={(event) => setChosen(event.target.value)}
          style={{ ...field, marginTop: 0, minHeight: 44, fontWeight: 600 }}
        >
          {!club && (
            <option value="" disabled>
              Choose A Club To Move Chips
            </option>
          )}
          {clubs.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      )}
      {club && (
        <ChipAction
          key={club.id + club.role}
          db={db}
          viewer={viewer}
          recipient={recipient}
          alias={alias}
          club={club}
          recheck={() => setAttempt((n) => n + 1)}
        />
      )}
    </div>
  );
}

function ChipAction({ db, viewer, recipient, alias, club, recheck }) {
  const [mode, setMode] = useState(null);
  const [balance, setBalance] = useState(null);
  const [revision, setRevision] = useState(0);
  const recheckClubs = useRef(recheck);
  recheckClubs.current = recheck;
  useEffect(() => {
    // The dialog reads a fresh snapshot of its own. Recheck on return,
    // including dismissal after an interrupted or unconfirmed transfer.
    setBalance(null);
    if (mode) return;
    let live = true;
    const refresh = () => setRevision((n) => n + 1);
    window.addEventListener('focus', refresh);
    // A Cashier or Player Record transfer can finish with this chat open.
    // Recheck staff access and read the balance, never apply the event amount.
    const unsubscribe = masterBus.subscribe('BALANCE_UPDATED', ({ payload }) => {
      // A direct transfer names the player. The club Cashier keeps userId
      // for the operator and can confirm several recipients in a single batch.
      const direct =
        payload?.userId === recipient && (!payload.clubId || payload.clubId === club.id);
      const affected =
        payload?.userId === viewer &&
        payload.clubId === club.id &&
        Array.isArray(payload.affectedUserIds) &&
        payload.affectedUserIds.includes(recipient);
      if (direct || affected) refresh();
    });
    loadCashier(db, viewer, recipient, club, () => live, false)
      .then(({ row }) => {
        if (!live) return;
        const player = Number.isFinite(row.player_wallet);
        const amount = player ? row.player_wallet : row.agent_wallet;
        setBalance(Number.isFinite(amount) ? { name: player ? 'Player' : 'Agent', amount } : false);
      })
      .catch(() => {
        if (!live) return;
        setBalance(false);
        // The club may have closed, or one of the two may have left it.
        recheckClubs.current();
      });
    return () => {
      live = false;
      window.removeEventListener('focus', refresh);
      unsubscribe();
    };
  }, [db, viewer, recipient, club, mode, revision]);

  return (
    <>
      <button
        type="button"
        title={`Refresh ${club.name} Balance`}
        onClick={() => setRevision((n) => n + 1)}
        style={{
          ...action,
          flex: '1 1 88px',
          background: 'transparent',
          color: '#00d4ff',
          border: 0,
          padding: 0,
          textAlign: 'left',
          whiteSpace: 'normal',
          overflowWrap: 'anywhere',
        }}
      >
        <span style={{ display: 'block', fontSize: 11, color: '#e4f0ff' }}>
          {club.name} · {balance ? balance.name : 'Balance'}
        </span>
        <span aria-live="polite">
          {balance === null
            ? 'Checking…'
            : balance
              ? format(balance.amount) + ' Chips'
              : 'Unavailable'}
        </span>{' '}
        <span aria-hidden="true">↻</span>
      </button>
      <div style={{ display: 'flex', gap: 6 }}>
        <button type="button" style={action} aria-haspopup="dialog" onClick={() => setMode('send')}>
          Send Chips
        </button>
        <button
          type="button"
          style={{ ...action, ...secondary }}
          aria-haspopup="dialog"
          onClick={() => setMode('claim')}
        >
          Claim Back
        </button>
      </div>
      {mode &&
        createPortal(
          <Transfer
            db={db}
            viewer={viewer}
            recipient={recipient}
            alias={alias}
            club={club}
            claim={mode === 'claim'}
            close={() => setMode(null)}
          />,
          document.body
        )}
    </>
  );
}

function Transfer({ db, viewer, recipient, alias, club, claim, close }) {
  const dialog = useRef(null);
  const busy = useRef(false);
  const [cashier, setCashier] = useState(null);
  const [source, setSource] = useState('');
  const [send, setSend] = useState('');
  const [claimInto, setClaimInto] = useState('');
  const [wallet, setWallet] = useState('');
  const [amount, setAmount] = useState('');
  const [phase, setPhase] = useState('loading');
  const [error, setError] = useState('');
  const [duplicatePrompt, setDuplicatePrompt] = useState('');
  const [duplicateCooldown, setDuplicateCooldown] = useState(0);
  useEffect(() => {
    setDuplicatePrompt('');
    setDuplicateCooldown(0);
  }, [amount, wallet, source, recipient, claim]);
  useEffect(() => {
    if (!duplicatePrompt) {
      setDuplicateCooldown(0);
      return undefined;
    }
    setDuplicateCooldown(DUPLICATE_CONFIRM_COOLDOWN_SECONDS);
    const id = window.setInterval(() => {
      setDuplicateCooldown((prev) => {
        if (prev <= 1) {
          window.clearInterval(id);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [duplicatePrompt]);
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    let live = true;
    loadCashier(db, viewer, recipient, club, () => live)
      .then((result) => {
        if (!live) return;
        setCashier(result);
        // One tap: the form opens on the wallets that hold the chips (CLAUDE.md 10.91).
        const opening = claim ? openingClaim(result) : openingSend(result);
        setWallet(opening.wallet);
        if (claim) {
          setClaimInto(opening.claimInto);
          setSend(opening.send);
        } else setSource(opening.source);
        setPhase('ready');
      })
      .catch(() => {
        if (live) setError(`Cannot Verify ${club.name} Access Or Recipient. Close And Try Again.`);
      });
    return () => {
      live = false;
      el.close();
    };
  }, [db, viewer, recipient, club, claim]);

  const value = chipAmount(amount);
  const sending = phase === 'sending';
  const done = phase === 'done';
  const locked = sending || phase === 'uncertain' || phase === 'refused';
  const available = movable(cashier, { claim, source, wallet, send });
  const undo = claim && cashier?.staff === false;
  const returns = claim ? claimDestinations(cashier, wallet) : [];
  const allowed =
    value &&
    wallet &&
    Number.isFinite(available) &&
    value <= available &&
    (!claim || returns.includes(claimInto));
  const managerLabel = claim ? returnLabels[claimInto] : sourceLabels[source];
  const player = <strong data-user-content>@{alias.replace(/^@/, '')}</strong>;
  const dismiss = () => {
    if (!busy.current) close();
  };
  async function confirm(skipDuplicateCheck = false) {
    if (busy.current || !allowed || done || phase === 'refused') return;
    busy.current = true;
    setPhase('sending');
    setError('');
    try {
      const current = () => dialog.current?.open;
      if (!skipDuplicateCheck && phase !== 'uncertain') {
        const direction = claim ? 'claim' : 'send';
        const matches = await findRecentDuplicateCashierSends({
          clubId: club.id,
          senderId: viewer,
          direction,
          targets: [
            {
              recipientId: recipient,
              recipientName: alias.replace(/^@/, '') || 'This Player',
              amount: value,
              targetWallet: wallet,
              currentBalance:
                typeof cashier?.row?.[wallet] === 'number' ? cashier.row[wallet] : null,
            },
          ],
        });
        if (!current()) return;
        if (matches.length > 0) {
          recordFailSafeMetric(claim ? 'duplicate_claim_shown' : 'duplicate_send_shown');
          setDuplicatePrompt(formatDuplicateSendMessage(matches, direction));
          setPhase('ready');
          return;
        }
      }
      if (skipDuplicateCheck) {
        recordFailSafeMetric(claim ? 'duplicate_claim_confirmed' : 'duplicate_send_confirmed');
      }
      setDuplicatePrompt('');
      if (claim) {
        await claimChips(db, viewer, recipient, current, cashier, amount, wallet, claimInto, send);
        recordRecentCashierSend({
          clubId: club.id,
          senderId: viewer,
          recipientId: recipient,
          amount: value,
          destination: wallet,
          direction: 'claim',
        });
      } else {
        await sendChips(db, viewer, recipient, current, cashier, amount, wallet, source);
        recordRecentCashierSend({
          clubId: club.id,
          senderId: viewer,
          recipientId: recipient,
          amount: value,
          destination: wallet,
          direction: 'send',
        });
      }
      setPhase('done');
      try {
        masterBus.emit('BALANCE_UPDATED', {
          source: 'cashier',
          clubId: club.id,
          userId: recipient,
        });
      } catch (failure) {
        reportError(failure, 'MessengerChips.balance_refresh');
      }
    } catch (failure) {
      if (failure?.message === 'Claim Refused' || failure?.message === 'Send Refused') {
        setPhase('refused');
        setError(
          (claim ? 'Claim' : 'Transfer') +
            ' Declined. ' +
            (failure.sentence ? failure.sentence.replace(/[.\s]*$/, '. ') : '') +
            'Close And Reopen To Check The Current Balance.'
        );
        return;
      }
      setPhase('uncertain');
      setError(
        failure?.message === 'SECOND_FACTOR_REQUIRED'
          ? 'Verify Your Authenticator Code Before Moving Chips.'
          : 'Transfer Not Confirmed. Check Cashier History Or Retry This Same Transfer.'
      );
    } finally {
      busy.current = false;
    }
  }
  return (
    <dialog
      ref={dialog}
      aria-label={claim ? `Claim Back ${club.name} Chips` : `Send ${club.name} Chips`}
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault();
        dismiss();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        margin: 'auto',
        width: 'min(380px, calc(100vw - 24px))',
        boxSizing: 'border-box',
        maxHeight: '90dvh',
        overflowY: 'auto',
        padding: 20,
        borderRadius: 16,
        colorScheme: 'dark',
        border: '1px solid #4276a9',
        background: 'linear-gradient(#10243d, #0d1520)',
        color: '#fff',
        textAlign: 'left',
        boxShadow: '0 16px 70px #00173266',
        font: '15px/1.45 system-ui',
      }}
    >
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 12 }}>
        <strong style={{ fontSize: 20 }}>{claim ? 'Claim Back' : 'Send Chips'}</strong>
        <div
          data-user-content
          style={{ color: '#00d4ff', fontWeight: 600, overflowWrap: 'anywhere' }}
        >
          {club.name}
        </div>
        <div style={{ overflowWrap: 'anywhere' }}>
          {claim ? (
            <>
              {player}
              {managerLabel && <> → {managerLabel}</>}
            </>
          ) : (
            <>
              {managerLabel} → {player}
            </>
          )}
        </div>
        {!cashier && !error && (
          <div key="loading" role="status">
            Checking Wallets...
          </div>
        )}
        {undo && !done && !cashier.sends.length && (
          <div key="no-sends" role="status">
            No Chips To Take Back. An Agent Can Take Back A Send From The Agent Wallet For Ten
            Minutes.
          </div>
        )}
        {cashier && !done && !(undo && !cashier.sends.length) && (
          <>
            {!claim && (
              <label>
                Send From
                <select
                  style={field}
                  value={source}
                  disabled={locked}
                  onChange={(e) => setSource(e.target.value)}
                >
                  {Object.entries(cashier.sources).map(([key, balance]) => (
                    <option key={key} value={key}>
                      {sourceLabels[key]} · {format(balance)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {Number.isFinite(available) && (
              <div style={{ color: '#00d4ff', fontWeight: 600 }}>
                {undo ? 'Can Be Taken Back' : claim ? labels[wallet] : 'Available'}:{' '}
                {format(available)} Chips
              </div>
            )}
            {undo ? (
              <label>
                Your Send
                <select
                  style={field}
                  value={send}
                  disabled={locked || cashier.sends.length === 1}
                  onChange={(e) => {
                    const next = cashier.sends.find((one) => one.transaction_id === e.target.value);
                    setSend(next.transaction_id);
                    setWallet(next.destination);
                    setClaimInto(usualReturn(cashier, next.destination));
                  }}
                >
                  {cashier.sends.map((one) => (
                    <option key={one.transaction_id} value={one.transaction_id}>
                      {format(one.remaining)} · {labels[one.destination]}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <label>
                {claim ? 'Claim From' : 'Recipient Wallet'}
                <select
                  style={field}
                  value={wallet}
                  disabled={locked || cashier.wallets.length === 1}
                  onChange={(e) => {
                    setWallet(e.target.value);
                    if (claim) setClaimInto(usualReturn(cashier, e.target.value));
                  }}
                >
                  {cashier.wallets.length > 1 && <option value="">Select Wallet</option>}
                  {cashier.wallets.map((key) => (
                    <option key={key} value={key}>
                      {labels[key]} · {format(cashier.row[key])}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {claim && (
              <label>
                Claim Into
                <select
                  style={field}
                  value={claimInto}
                  disabled={locked || !returns.length}
                  onChange={(e) => setClaimInto(e.target.value)}
                >
                  <option value="">
                    {!wallet
                      ? 'Choose Claim From First'
                      : returns.length
                        ? 'Select Return Wallet'
                        : 'No Eligible Wallet'}
                  </option>
                  {returns.map((key) => (
                    <option key={key} value={key}>
                      {returnLabels[key]} · {format(cashier.sources[key])}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {claim && wallet === 'promo_wallet' && (
              <span style={{ fontSize: 13, color: '#c2d4e8' }}>
                Promo Chips Can Only Return To A Promo Wallet.
              </span>
            )}
            <label>
              Amount
              <input
                style={field}
                inputMode="decimal"
                autoComplete="off"
                value={amount}
                disabled={locked}
                onChange={(e) => setAmount(e.target.value)}
              />
            </label>
            {amount && !value && (
              <span key="invalid" role="alert">
                Enter A Positive Amount With Up To Two Decimal Places.
              </span>
            )}
            {value && value > available && (
              <span key="balance" role="alert">
                {claim
                  ? undo
                    ? 'Amount Exceeds What Can Be Taken Back.'
                    : 'Amount Exceeds The Selected Wallet Balance.'
                  : 'Amount Exceeds The ' + sourceLabels[source] + ' Balance.'}
              </span>
            )}
          </>
        )}
        {done && (
          <strong key="receipt" role="status">
            {format(value)} Chips {claim ? 'Claimed Back' : 'Confirmed'} · {club.name} ·{' '}
            {labels[wallet]}
            {claim && <> → {managerLabel}</>}
          </strong>
        )}
        {error && (
          <div key="error" role="alert">
            {error}
          </div>
        )}
        {duplicatePrompt && !done && (
          <div
            key="duplicate-warning"
            role="alert"
            style={{
              padding: 12,
              borderRadius: 10,
              border: '1px solid #0866ff',
              background: 'rgba(8, 102, 255, 0.14)',
              color: '#dbeafe',
              fontSize: 13,
              lineHeight: 1.45,
            }}
          >
            <div style={{ fontWeight: 700, marginBottom: 6 }}>
              {claim ? 'Duplicate Claim Check' : 'Duplicate Send Check'}
            </div>
            <div>{duplicatePrompt}</div>
            <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
              <button
                type="button"
                style={{ ...blue, ...secondary, flex: 1 }}
                disabled={sending}
                onClick={() => {
                  recordFailSafeMetric(
                    claim ? 'duplicate_claim_cancelled' : 'duplicate_send_cancelled'
                  );
                  setDuplicatePrompt('');
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                style={{
                  ...blue,
                  flex: 1,
                  background: 'linear-gradient(#c2410c, #9a3412)',
                  borderColor: '#fb923c',
                  opacity: sending || duplicateCooldown > 0 ? 0.6 : 1,
                }}
                disabled={sending || duplicateCooldown > 0}
                onClick={() => confirm(true)}
              >
                {duplicateCooldown > 0
                  ? `${claim ? 'Claim Anyway' : 'Send Anyway'} (${duplicateCooldown}s)`
                  : claim
                    ? 'Claim Anyway'
                    : 'Send Anyway'}
              </button>
            </div>
          </div>
        )}
        {cashier &&
          !done &&
          phase !== 'refused' &&
          !duplicatePrompt &&
          !(undo && !cashier.sends.length) && (
            <button
              type="button"
              style={{ ...blue, opacity: allowed && !sending ? 1 : 0.6 }}
              disabled={!allowed || sending}
              onClick={() => confirm(false)}
            >
              {sending
                ? claim
                  ? 'Claiming...'
                  : 'Sending...'
                : phase === 'uncertain'
                  ? 'Retry Same Transfer'
                  : claim
                    ? 'Confirm Claim Back'
                    : 'Confirm Transfer'}
            </button>
          )}
        <button
          type="button"
          style={{ ...blue, ...secondary }}
          onClick={dismiss}
          disabled={sending}
        >
          {done ? 'Done' : 'Close'}
        </button>
      </div>
    </dialog>
  );
}
