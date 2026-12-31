import { useRef, useState, type CSSProperties, type FormEvent } from 'react';
import {
  formatChips as formatInvoiceChips,
  paymentReportLine,
  remainingAmount,
} from './invoiceDisplay.mjs';

type Report = {
  report_id: string;
  amount: number;
  note?: string | null;
  by_name?: string;
  reported_at?: string;
};
type Row = {
  id?: string;
  issuer_name?: string;
  can_mark_paid?: boolean;
  can_report_payment?: boolean;
  payment_report?: Report | null;
};
type Body = Record<string, unknown>;
type Answer = { ok: boolean; status: number; data?: { success?: boolean } | null };
type Props = {
  row: Row;
  request?: ((body: Body) => Promise<Answer>) | null;
  onChanged?: (() => unknown) | null;
};

const buttonStyle = {
  background: 'transparent',
  color: 'inherit',
  border: '1px solid currentColor',
  padding: '8px 12px',
  borderRadius: 8,
  cursor: 'pointer',
  font: 'inherit',
  fontWeight: 600,
};
const inputStyle: CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  padding: '6px 8px',
  font: 'inherit',
  marginTop: 3,
};
const UNCONFIRMED = 'Connection Problem. Tap Again To Finish.';

// The billed side says "I Sent This Payment"; the issuer sees it and either
// marks the invoice paid or answers Not Received. Neither changes a balance.
export default function PaymentReport({ row, request, onChanged }: Props) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<Body | null>(null);
  const sending = useRef(false);
  const report = row?.payment_report;
  const balance: number = remainingAmount(row) ?? 0;
  const send = async (body: Body, done: () => void) => {
    if (sending.current || !request || !onChanged) return;
    sending.current = true;
    setBusy(true);
    setError('');
    try {
      let answer: Answer;
      try {
        answer = await request(body);
      } catch {
        throw new Error(UNCONFIRMED);
      }
      if (answer.ok && answer.data?.success === true) {
        done();
        await onChanged();
        return;
      }
      if (answer.status >= 500) throw new Error(UNCONFIRMED);
      pending.current = null;
      if (answer.status === 409) await onChanged();
      throw new Error(
        answer.status === 409
          ? 'This Invoice Changed. Showing The Latest.'
          : answer.status === 403
            ? 'This Account Cannot Do That On This Invoice.'
            : 'That Could Not Be Saved.'
      );
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : UNCONFIRMED);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  if (!row?.id || !request || !onChanged) return null;
  if (report)
    return (
      <div
        data-payment-report={report.report_id}
        style={{
          marginTop: 10,
          padding: '8px 10px',
          border: '1px solid currentColor',
          borderRadius: 8,
          fontSize: 13,
          overflowWrap: 'anywhere',
        }}
      >
        <strong>{paymentReportLine(report)}</strong>
        {report.note && <div>{report.note}</div>}
        {row.can_mark_paid === true ? (
          <>
            <div style={{ margin: '4px 0 8px' }}>Mark The Invoice Paid Once You Have It.</div>
            <button
              type="button"
              style={buttonStyle}
              disabled={busy}
              onClick={() =>
                void send(
                  { action: 'answer_report', invoiceId: row.id, reportId: report.report_id },
                  () => {}
                )
              }
            >
              {busy ? 'Saving...' : 'Not Received'}
            </button>
          </>
        ) : (
          <div style={{ marginTop: 4 }}>
            The Balance Stays Open Until {row.issuer_name || 'The Issuer'} Confirms It.
          </div>
        )}
        {error && <div role="alert">{error}</div>}
      </div>
    );
  if (row.can_report_payment !== true || !(balance > 0)) return null;
  const chips = Number(amount);
  const valid =
    /^\d+(\.\d{1,2})?$/.test(amount) &&
    chips > 0 &&
    Math.round(chips * 100) <= Math.round(balance * 100);
  if (!open)
    return (
      <button
        type="button"
        data-invoice-action="report-payment"
        style={{ ...buttonStyle, marginTop: 10 }}
        onClick={() => {
          setAmount(balance.toFixed(2));
          setNote('');
          setError('');
          setOpen(true);
        }}
      >
        I Sent This Payment
      </button>
    );
  return (
    <form
      aria-label="I Sent This Payment"
      style={{ display: 'grid', gap: 8, marginTop: 10, fontSize: 13 }}
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        if (!valid && !pending.current) return;
        const body = (pending.current ||= {
          action: 'report_payment',
          invoiceId: row.id,
          operationId: globalThis.crypto.randomUUID(),
          amount: Math.round(chips * 100) / 100,
          note: note.trim() || null,
        });
        void send(body, () => {
          pending.current = null;
          setOpen(false);
        });
      }}
    >
      <label>
        Amount You Sent
        <input
          style={inputStyle}
          inputMode="decimal"
          value={amount}
          disabled={busy || !!pending.current}
          onChange={(event) => setAmount(event.target.value)}
        />
      </label>
      <label>
        Note (Optional)
        <input
          style={inputStyle}
          value={note}
          maxLength={256}
          disabled={busy || !!pending.current}
          onChange={(event) => setNote(event.target.value)}
        />
      </label>
      <div>This Tells {row.issuer_name || 'The Issuer'}. It Does Not Mark The Invoice Paid.</div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        <button type="submit" style={buttonStyle} disabled={busy || (!valid && !pending.current)}>
          {busy
            ? 'Sending...'
            : valid
              ? `Tell Them ${formatInvoiceChips(chips)} Was Sent`
              : 'Enter The Amount'}
        </button>
        <button
          type="button"
          style={buttonStyle}
          disabled={busy}
          onClick={() => {
            pending.current = null;
            setOpen(false);
            setError('');
          }}
        >
          Cancel
        </button>
      </div>
      {error && <div role="alert">{error}</div>}
    </form>
  );
}
