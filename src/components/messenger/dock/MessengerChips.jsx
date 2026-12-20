import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { chipAmount, labels, loadCashier, sendChips } from './messengerChipTransfer.mjs';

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

function ChipAction({ db, viewer, recipient, alias }) {
  const [open, setOpen] = useState(false);
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        padding: '4px 12px',
        background: '#eaf3fe',
        color: '#18365b',
        flexShrink: 0,
      }}
    >
      <strong style={{ font: '600 13px system-ui' }}>Kings Club</strong>
      <button type="button" style={blue} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        Send Chips
      </button>
      {open &&
        createPortal(
          <Transfer
            db={db}
            viewer={viewer}
            recipient={recipient}
            alias={alias}
            close={() => setOpen(false)}
          />,
          document.body
        )}
    </div>
  );
}

function Transfer({ db, viewer, recipient, alias, close }) {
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
  }, [db, viewer, recipient]);

  const value = chipAmount(amount);
  const sending = phase === 'sending';
  const done = phase === 'done';
  const locked = sending || phase === 'uncertain';
  const allowed = value && wallet && cashier && value <= cashier.balance;
  const dismiss = () => {
    if (!busy.current) close();
  };
  async function confirm() {
    if (busy.current || !allowed || done) return;
    busy.current = true;
    setPhase('sending');
    setError('');
    try {
      await sendChips(db, viewer, recipient, () => dialog.current?.open, cashier, amount, wallet);
      setPhase('done');
    } catch (failure) {
      setPhase('uncertain');
      setError(
        failure?.message === 'SECOND_FACTOR_REQUIRED'
          ? 'Verify Your Authenticator Code Before Sending Chips.'
          : 'Transfer Not Confirmed. Check Cashier History Or Retry This Same Transfer.'
      );
    } finally {
      busy.current = false;
    }
  }
  return (
    <dialog
      ref={dialog}
      aria-label="Send Kings Club Chips"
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
        <strong style={{ fontSize: 20 }}>Send Chips</strong>
        <div style={{ overflowWrap: 'anywhere' }}>
          Kings Club Bank → <strong data-user-content>@{alias.replace(/^@/, '')}</strong>
        </div>
        {!cashier && !error && (
          <div key="loading" role="status">
            Checking Wallets...
          </div>
        )}
        {cashier && !done && (
          <>
            <div>Available: {format(cashier.balance)} Chips</div>
            <label>
              Recipient Wallet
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
            {value > cashier.balance && (
              <span key="balance" role="alert">
                Amount Exceeds The Club Bank Balance.
              </span>
            )}
          </>
        )}
        {done && (
          <strong key="receipt" role="status">
            {format(value)} Chips Confirmed · {labels[wallet]}
          </strong>
        )}
        {error && (
          <div key="error" role="alert">
            {error}
          </div>
        )}
        {cashier && !done && (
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
