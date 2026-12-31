import { useEffect, useRef, useState } from 'react';
import { reportError } from '../../../utils/errorReporter';
import { masterBus } from '../../../core/MasterBus';
import { KINGS_CLUB_UUID } from '../../../lib/constants';
import { createPortal } from 'react-dom';
import {
  claimChips,
  claimDestinations,
  returnLabels,
  chipAmount,
  labels,
  sourceLabels,
  loadCashier,
  sendChips,
} from './messengerChipTransfer.mjs';
import { isOfficialMessengerAccount } from './messengerDock.mjs';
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

export default function MessengerChips({ db, viewer, conversation, account }) {
  const recipient = conversation?.otherUser?.id;
  if (
    !account?.adminPath ||
    !recipient ||
    !conversation.pokerAlias ||
    conversation.is_group ||
    conversation.isAccounting ||
    conversation.otherUser.is_club_identity ||
    isOfficialMessengerAccount(conversation) ||
    !viewer ||
    viewer === recipient ||
    conversation.isJarvis ||
    conversation.kingsManager?.viewerId !== viewer ||
    conversation.kingsManager.playerId !== recipient
  )
    return null;
  return (
    <ChipAction
      key={[viewer, conversation.id, recipient, conversation.pokerAlias].join(':')}
      db={db}
      viewer={viewer}
      recipient={recipient}
      alias={conversation.pokerAlias}
    />
  );
}

const action = { ...blue, padding: '0 8px', fontSize: 13, whiteSpace: 'nowrap' };

function ChipAction({ db, viewer, recipient, alias }) {
  const [mode, setMode] = useState(null);
  const [balance, setBalance] = useState(null);
  const [revision, setRevision] = useState(0);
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
        payload?.userId === recipient && (!payload.clubId || payload.clubId === KINGS_CLUB_UUID);
      const affected =
        payload?.userId === viewer &&
        payload.clubId === KINGS_CLUB_UUID &&
        Array.isArray(payload.affectedUserIds) &&
        payload.affectedUserIds.includes(recipient);
      if (direct || affected) refresh();
    });
    loadCashier(db, viewer, recipient, () => live, false)
      .then(({ row }) => {
        if (!live) return;
        const player = Number.isFinite(row.player_wallet);
        const amount = player ? row.player_wallet : row.agent_wallet;
        setBalance(Number.isFinite(amount) ? { name: player ? 'Player' : 'Agent', amount } : false);
      })
      .catch(() => {
        if (live) setBalance(false);
      });
    return () => {
      live = false;
      window.removeEventListener('focus', refresh);
      unsubscribe();
    };
  }, [db, viewer, recipient, mode, revision]);

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 6,
        padding: '4px 8px',
        background: '#10243d',
        color: '#fff',
        flexShrink: 0,
      }}
    >
      <button
        type="button"
        title="Refresh Kings Club Balance"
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
          Kings Club · {balance ? balance.name : 'Balance'}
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
            claim={mode === 'claim'}
            close={() => setMode(null)}
          />,
          document.body
        )}
    </div>
  );
}

function Transfer({ db, viewer, recipient, alias, claim, close }) {
  const dialog = useRef(null);
  const busy = useRef(false);
  const [cashier, setCashier] = useState(null);
  const [source, setSource] = useState('club_bank');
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
    loadCashier(db, viewer, recipient, () => live)
      .then((result) => {
        if (!live) return;
        setCashier(result);
        if (result.wallets.length === 1) setWallet(result.wallets[0]);
        setPhase('ready');
      })
      .catch(() => {
        if (live) setError('Cannot Verify Kings Club Access Or Recipient. Close And Try Again.');
      });
    return () => {
      live = false;
      el.close();
    };
  }, [db, viewer, recipient, claim]);

  const value = chipAmount(amount);
  const sending = phase === 'sending';
  const done = phase === 'done';
  const locked = sending || phase === 'uncertain' || phase === 'refused';
  const available = claim ? cashier?.row[wallet] : cashier?.sources[source];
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
          clubId: KINGS_CLUB_UUID,
          senderId: viewer,
          direction,
          targets: [
            {
              recipientId: recipient,
              recipientName: alias.replace(/^@/, '') || 'This Player',
              amount: value,
              targetWallet: wallet,
              currentBalance: typeof cashier?.row?.[wallet] === 'number' ? cashier.row[wallet] : null,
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
        await claimChips(db, viewer, recipient, current, cashier, amount, wallet, claimInto);
        recordRecentCashierSend({
          clubId: KINGS_CLUB_UUID,
          senderId: viewer,
          recipientId: recipient,
          amount: value,
          destination: wallet,
          direction: 'claim',
        });
      } else {
        await sendChips(db, viewer, recipient, current, cashier, amount, wallet, source);
        recordRecentCashierSend({
          clubId: KINGS_CLUB_UUID,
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
          clubId: KINGS_CLUB_UUID,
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
            ' Declined. Close And Reopen To Check The Current Balance.'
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
      aria-label={claim ? 'Claim Back Kings Club Chips' : 'Send Kings Club Chips'}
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
        {cashier && !done && (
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
                {claim ? labels[wallet] : 'Available'}: {format(available)} Chips
              </div>
            )}
            <label>
              {claim ? 'Claim From' : 'Recipient Wallet'}
              <select
                style={field}
                value={wallet}
                disabled={locked || cashier.wallets.length === 1}
                onChange={(e) => {
                  setWallet(e.target.value);
                  if (claim) setClaimInto('');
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
                  ? 'Amount Exceeds The Selected Wallet Balance.'
                  : 'Amount Exceeds The ' + sourceLabels[source] + ' Balance.'}
              </span>
            )}
          </>
        )}
        {done && (
          <strong key="receipt" role="status">
            {format(value)} Chips {claim ? 'Claimed Back' : 'Confirmed'} · {labels[wallet]}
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
              border: '1px solid #f59e0b',
              background: 'rgba(245, 158, 11, 0.14)',
              color: '#fef3c7',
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
                  recordFailSafeMetric(claim ? 'duplicate_claim_cancelled' : 'duplicate_send_cancelled');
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
        {cashier && !done && phase !== 'refused' && !duplicatePrompt && (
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
