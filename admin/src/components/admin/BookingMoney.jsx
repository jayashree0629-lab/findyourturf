// Payment ledger panel for one booking: history, record payment, record refund, accept an older booking's "paid".
// Rendered inside the existing booking details dialog. The server enforces every rule; this only explains and prevents double sends.
import { useRef, useState } from "react";
import { Pill, formatDate } from "../common/adminUi";
import { FormModal, Field, LoadState, BusyButton } from "./kit";
import { useLoad, rupees, METHODS } from "./helpers";
import { useAdminSession } from "../../services/adminSession";
import { getBookingPayments, recordPayment, recordRefund, acceptLegacyPayment, newRequestId } from "../../services/adminApi";

function MoneyForm({ kind, booking, payment, open, onClose, onDone }) {
  const [form, setForm] = useState({ amount: "", method: "Cash", reference: "", note: "", payerPhone: "" });
  const requestId = useRef(newRequestId());   // one id per opened form: a double click is recorded once
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const isRefund = kind === "refund";
  const max = isRefund ? Math.max(0, payment.amountPaid || 0) : payment.amountPending;
  const submit = async () => {
    const amount = Number(form.amount);
    if (!(amount > 0)) throw new Error("Enter an amount greater than zero.");
    const body = { amount, method: form.method, reference: form.reference.trim(), note: form.note.trim(), requestId: requestId.current };
    if (form.payerPhone) body.payerPhone = form.payerPhone;
    const data = await (isRefund ? recordRefund : recordPayment)(booking._id, body);
    onDone(data.message || (isRefund ? "Refund recorded." : "Payment recorded."));
  };
  const members = booking.paymentPlan === "split" ? [{ name: `${booking.contactName} (organiser)`, phone: booking.contactPhone }, ...(booking.splitMembers || [])] : [];
  return (
    <FormModal isOpen={open} title={isRefund ? "Record a refund" : "Record a payment"} onClose={onClose} onSubmit={submit} submitLabel={isRefund ? "Record refund" : "Record payment"} danger={isRefund}>
      <p className="muted" style={{ marginTop: 0 }}>
        {isRefund
          ? `Only record this after the money has really been given back. Most you can refund: ${rupees(max)}.`
          : `Only record money that has really been received. Still to pay: ${rupees(max)}.`}
      </p>
      <Field label="Amount (₹)"><input className="form-control" type="number" min="0.01" step="0.01" inputMode="decimal" value={form.amount} onChange={(e) => set("amount", e.target.value)} autoFocus required /></Field>
      <Field label="Method">
        <select className="form-control" value={form.method} onChange={(e) => set("method", e.target.value)}>{METHODS.map((m) => <option key={m}>{m}</option>)}</select>
      </Field>
      {members.length > 0 && !isRefund && (
        <Field label="Paid by">
          <select className="form-control" value={form.payerPhone} onChange={(e) => set("payerPhone", e.target.value)}>
            <option value="">Organiser</option>
            {members.slice(1).map((m) => <option key={m.phone} value={m.phone}>{m.name || "Teammate"}</option>)}
          </select>
        </Field>
      )}
      <Field label="Reference (optional)"><input className="form-control" maxLength={80} value={form.reference} onChange={(e) => set("reference", e.target.value)} placeholder="UPI reference, receipt number…" /></Field>
      <Field label="Note (optional)"><input className="form-control" maxLength={200} value={form.note} onChange={(e) => set("note", e.target.value)} /></Field>
    </FormModal>
  );
}

export default function BookingMoneyPanel({ booking, onChanged, onMessage }) {
  const { can } = useAdminSession();
  const [form, setForm] = useState(null); // "payment" | "refund"
  const { data, loading, error, reload } = useLoad(() => getBookingPayments(booking._id), [booking._id, booking.payment && booking.payment.paymentStatus, booking.payment && booking.payment.amountPaid]);
  const p = (data && data.payment) || booking.payment || {};
  const cancelled = booking.status === "Cancelled";
  const legacy = p.verified === false && p.unverifiedPaid > 0;

  const done = (message) => {
    setForm(null);
    onMessage && onMessage("success", message);
    reload();
    onChanged && onChanged();
  };
  const accept = async () => {
    try {
      const r = await acceptLegacyPayment(booking._id);
      onMessage && onMessage("success", r.message || "Accepted.");
      reload();
      onChanged && onChanged();
    } catch (err) {
      onMessage && onMessage("error", err.message);
    }
  };

  return (
    <div style={{ marginTop: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <strong>Payment record</strong>
        <span style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {can("payments.record") && !cancelled && p.amountPending > 0 && <button className="btn btn-primary btn-sm" onClick={() => setForm("payment")}>Record payment</button>}
          {can("payments.refund") && (p.amountPaid > 0 || p.refundDue > 0) && <button className="btn btn-outline-danger btn-sm" onClick={() => setForm("refund")}>Record refund</button>}
        </span>
      </div>
      {legacy && (
        <div className="alert-banner" style={{ margin: "10px 0", background: "var(--bg-subtle)" }}>
          <span>This older booking was shown as paid ({rupees(p.unverifiedPaid)}) but no payment was ever recorded, so it does not count as revenue yet.</span>
          {can("payments.acceptLegacy") && !cancelled && <BusyButton className="btn btn-secondary btn-sm" onClick={accept}>Accept {rupees(p.unverifiedPaid)} as received</BusyButton>}
        </div>
      )}
      {p.refundDue > 0 && <div className="alert-banner error" style={{ margin: "10px 0" }}><span>Refund due: {rupees(p.refundDue)} is still held for this cancelled booking.</span></div>}
      <LoadState loading={loading && !data} error={error} onRetry={reload} isEmpty={Boolean(data) && data.entries.length === 0 && !legacy} emptyTitle="No payments recorded yet" emptyText="Money counts only once it is recorded here.">
        {data && data.entries.length > 0 && (
          <div className="table-responsive" style={{ marginTop: 8 }}>
            <table className="data-table">
              <thead><tr><th>When</th><th>Kind</th><th>Amount</th><th>Method</th><th>By</th></tr></thead>
              <tbody>
                {data.entries.map((e) => (
                  <tr key={e.id}>
                    <td>{formatDate(e.recordedAt, { time: true })}</td>
                    <td><Pill tone={e.kind === "refund" ? "red" : "green"}>{e.kind === "refund" ? "Refund" : "Payment"}</Pill></td>
                    <td style={{ fontWeight: 700 }}>{rupees(e.amount)}</td>
                    <td>{e.method}{e.reference ? <div className="muted">{e.reference}</div> : null}</td>
                    <td className="muted">{e.recordedBy || "—"}{e.source && e.source !== "admin" ? ` (${e.source})` : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </LoadState>
      {data && data.claims && data.claims.length > 0 && (
        <div className="muted" style={{ marginTop: 8 }}>
          Waiting “I have paid” claim{data.claims.length === 1 ? "" : "s"} (not money yet): {data.claims.map((c) => c.name || c.phone).join(", ")}. Check, then mark the share as paid above.
        </div>
      )}
      {data && data.consistent === false && <div className="alert-banner error" style={{ marginTop: 8 }}><span>The running totals disagree with the lines. Please tell a developer before recording more money.</span></div>}
      <MoneyForm key={`p-${form}`} kind="payment" open={form === "payment"} booking={booking} payment={p} onClose={() => setForm(null)} onDone={done} />
      <MoneyForm key={`r-${form}`} kind="refund" open={form === "refund"} booking={booking} payment={p} onClose={() => setForm(null)} onDone={done} />
    </div>
  );
}
