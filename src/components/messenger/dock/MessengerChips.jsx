import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  claimChips,
  chipAmount,
  labels,
  loadCashier,
  sendChips,
} from './messengerChipTransfer.mjs';

const blue = {
  minHeight: 44,
  padding: '0 16px',
  border: 0,
  borderRadius: 9,
  cursor: 'pointer',
  font: '600 14px system-ui',
  background: '#165cbe',
  color: 'white',
};
const field = {
  display: 'block',
  boxSizing: 'border-box',
  width: '100%',
  minHeight: 46,
  marginTop: 6,
  padding: '8px 10px',
  background: '#fff',
  color: '#10253c',
  border: '1px solid #9cb0c7',
  font: '16px system-ui',
  borderRadius: 8,
};
const format = (n) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });

export default function MessengerChips({ db, viewer, conversation, account }) {
  const recipient = conversation?.otherUser?.id;
  if (
    !account.adminPath ||
    conversation.is_group ||
    conversation.isAccounting ||
    conversation.otherUser.is_club_identity ||
    !viewer ||
    !recipient ||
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

const action = { ...blue, padding: '0 10px', fontSize: 13, whiteSpace: 'nowrap' };

function ChipAction({ db, viewer, recipient, alias }) {
  const [mode, setMode] = useState(null);
  const [balance, setBalance] = useState(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    // The dialog reads a fresh snapshot of its own. Recheck on return,
    // including dismissal after an interrupted or unconfirmed transfer.
    if (mode) return;
    let live = true;
    const refresh = () => setRevision((n) => n + 1);
    window.addEventListener('focus', refresh);
    setBalance(null);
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
        background: '#eaf3fe',
        color: '#18365b',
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
          color: '#18365b',
          padding: 0,
          textAlign: 'left',
          whiteSpace: 'normal',
          overflowWrap: 'anywhere',
        }}
      >
        <span style={{ display: 'block', fontSize: 11 }}>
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
          style={{ ...action, background: '#304a66' }}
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
  const [wallet, setWallet] = useState('');
  const [amount, setAmount] = useState('');
  const [phase, setPhase] = useState('loading');
  const [error, setError] = useState('');
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    let live = true;
    loadCashier(db, viewer, recipient, () => live, !claim)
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
  const available = claim ? cashier?.row[wallet] : cashier?.balance;
  const allowed = value && wallet && Number.isFinite(available) && value <= available;
  const bank = claim && wallet === 'promo_wallet' ? 'Kings Club Promo Wallet' : 'Kings Club Bank';
  const player = <strong data-user-content>@{alias.replace(/^@/, '')}</strong>;
  const dismiss = () => {
    if (!busy.current) close();
  };
  async function confirm() {
    if (busy.current || !allowed || done || phase === 'refused') return;
    busy.current = true;
    setPhase('sending');
    setError('');
    try {
      const submit = claim ? claimChips : sendChips;
      await submit(db, viewer, recipient, () => dialog.current?.open, cashier, amount, wallet);
      setPhase('done');
    } catch (failure) {
      if (failure?.message === 'Claim Refused') {
        setPhase('refused');
        setError('Claim Declined. Close And Reopen To Check The Current Balance.');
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
        border: '1px solid #90aac4',
        background: '#10243d',
        color: '#fff',
        textAlign: 'left',
        boxShadow: '0 16px 70px #00173266',
        font: '15px/1.45 system-ui',
      }}
    >
      <div style={{ display: 'grid', gap: 14 }}>
        <strong style={{ fontSize: 20 }}>{claim ? 'Claim Back' : 'Send Chips'}</strong>
        <div style={{ overflowWrap: 'anywhere' }}>
          {claim ? (
            <>
              {player} → {wallet ? bank : 'Kings Club'}
            </>
          ) : (
            <>
              {bank} → {player}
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
            {Number.isFinite(available) && (
              <div>
                {claim ? labels[wallet] : 'Available'}: {format(available)} Chips
              </div>
            )}
            <label>
              {claim ? 'Claim From' : 'Recipient Wallet'}
              <select
                style={field}
                value={wallet}
                disabled={locked || cashier.wallets.length === 1}
                onChange={(e) => setWallet(e.target.value)}
              >
                {cashier.wallets.length > 1 && <option value="">Select Wallet</option>}
                {cashier.wallets.map((key) => (
                  <option key={key} value={key}>
                    {labels[key]} · {format(cashier.row[key])}
                  </option>
                ))}
              </select>
            </label>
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
                  : 'Amount Exceeds The Club Bank Balance.'}
              </span>
            )}
          </>
        )}
        {done && (
          <strong key="receipt" role="status">
            {format(value)} Chips {claim ? 'Claimed Back' : 'Confirmed'} · {labels[wallet]}
          </strong>
        )}
        {error && (
          <div key="error" role="alert">
            {error}
          </div>
        )}
        {cashier && !done && phase !== 'refused' && (
          <button
            type="button"
            style={{ ...blue, opacity: allowed && !sending ? 1 : 0.6 }}
            disabled={!allowed || sending}
            onClick={confirm}
          >
            {sending
              ? 'Sending...'
              : phase === 'uncertain'
                ? 'Retry Same Transfer'
                : claim
                  ? 'Confirm Claim Back'
                  : 'Confirm Transfer'}
          </button>
        )}
        <button
          type="button"
          style={{ ...blue, background: '#304a66' }}
          onClick={dismiss}
          disabled={sending}
        >
          {done ? 'Done' : 'Close'}
        </button>
      </div>
    </dialog>
  );
}
