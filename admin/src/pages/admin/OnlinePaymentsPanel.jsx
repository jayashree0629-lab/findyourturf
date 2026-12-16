import { useState } from "react";
import { Pill, formatDate, PageIntro, useFlash, FlashBanner } from "../../components/common/adminUi";
import { IconAward } from "../../components/common/Icons";
import { LoadState, Pager, Field, FormModal, BusyButton, DateRange } from "../../components/admin/kit";
import { useLoad, rupees, bookingRef } from "../../components/admin/helpers";
import { adminNavigate } from "../../components/admin/navigation";
import { useAdminSession } from "../../services/adminSession";
import {
  listOnlinePayments, onlinePaymentSummary, getOnlinePayment, refundOnlinePayment, syncOnlineRefund, reconcileOnlineOrder, newRequestId,
} from "../../services/adminApi";

// Online payments made through Razorpay (TEST MODE). Only a payment that Razorpay reports as captured AND that was added to the
// booking's ledger is money ("Counted"). Failed attempts and authorised-only payments are shown for support, never as revenue.

const STATUS_TONE = { captured: "green", failed: "red", authorized: "amber", created: "slate" };
const STATUS_LABEL = { captured: "Captured", failed: "Failed", authorized: "Authorised only", created: "Started" };
const REFUND_TONE = { processed: "green", pending: "amber", requested: "amber", failed: "red" };
const REFUND_LABEL = { processed: "Refunded", pending: "Refund pending at Razorpay", requested: "Refund requested", failed: "Refund failed" };

function paymentState(p) {
  if (p.status === "captured" && p.counted) return { tone: "green", label: "Paid · counted" };
  if (p.status === "captured" && p.needsRefund) return { tone: "red", label: "Received · refund needed" };
  if (p.status === "captured") return { tone: "amber", label: "Captured · being applied" };
  return { tone: STATUS_TONE[p.status] || "slate", label: STATUS_LABEL[p.status] || p.status };
}

function Summary() {
  const { data, loading, error, reload } = useLoad(() => onlinePaymentSummary(), []);
  if (error) return <div className="alert-banner error" role="alert"><span>{error}</span><button onClick={reload}>Retry</button></div>;
  if (!data) return loading ? <div className="muted" style={{ marginBottom: 12 }}>Loading totals…</div> : null;
  const cards = [
    ["Online (verified)", rupees(data.online.net), `${rupees(data.online.received)} received · ${rupees(data.online.refunded)} refunded`],
    ["Pay at turf (recorded)", rupees(data.payAtTurf.net), `${rupees(data.payAtTurf.received)} received · ${rupees(data.payAtTurf.refunded)} refunded`],
    ["Total money", rupees(data.total.net), "online + pay at turf"],
  ];
  const a = data.attention || {};
  return (
    <>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 10, marginBottom: 12 }}>
        {cards.map(([l, v, h]) => (
          <div key={l} className="card" style={{ padding: "10px 14px" }}><div className="muted">{l}</div><div style={{ fontSize: 22, fontWeight: 800 }}>{v}</div><div className="muted">{h}</div></div>
        ))}
      </div>
      {(a.capturedButNotApplied > 0 || a.capturedWaitingToApply > 0 || a.refundsInProgress > 0) && (
        <div className="alert-banner" style={{ background: "var(--bg-subtle)", marginBottom: 12 }}>
          <span>
            {a.capturedButNotApplied > 0 && <><strong>{a.capturedButNotApplied}</strong> payment(s) received by Razorpay but not applied to a booking: refund them. </>}
            {a.capturedWaitingToApply > 0 && <><strong>{a.capturedWaitingToApply}</strong> being applied: open and press “Check with Razorpay”. </>}
            {a.refundsInProgress > 0 && <><strong>{a.refundsInProgress}</strong> refund(s) in progress.</>}
          </span>
        </div>
      )}
      {data.note && <div className="muted" style={{ marginBottom: 10 }}>{data.note}</div>}
    </>
  );
}

function Detail({ paymentId, onClose, onChanged }) {
  const { can } = useAdminSession();
  const [flash, setFlash] = useFlash();
  const { data, loading, error, reload } = useLoad(() => getOnlinePayment(paymentId), [paymentId]);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [requestId, setRequestId] = useState(() => newRequestId()); // one id per refund attempt: a double click refunds once
  const p = data && data.payment;
  const state = p && paymentState(p);

  const submitRefund = async () => {
    const res = await refundOnlinePayment(paymentId, { amount: amount === "" ? undefined : amount, reason, requestId });
    setRequestId(newRequestId());
    setAmount("");
    setReason("");
    const r = res.refund || {};
    setFlash("success", res.duplicate ? "That refund was already requested." : r.status === "processed" ? "Refund done. Razorpay confirmed it." : "Refund requested. It is not counted until Razorpay confirms it: use “Check with Razorpay”.");
    reload();
    onChanged();
  };
  const sync = async (refundId) => {
    try {
      const res = await syncOnlineRefund(paymentId, refundId);
      setFlash("success", `Razorpay says: ${REFUND_LABEL[(res.refund || {}).status] || "unknown"}.`);
    } catch (err) { setFlash("error", err.message); }
    reload();
    onChanged();
  };
  const reconcile = async () => {
    try {
      await reconcileOnlineOrder(p.orderId);
      setFlash("success", "Checked with Razorpay.");
    } catch (err) { setFlash("error", err.message); }
    reload();
    onChanged();
  };
  const canRefund = can("payments.refund") && p && p.refundableAmount > 0;

  return (
    <FormModal isOpen title="Online payment" onClose={onClose} onSubmit={submitRefund} submitLabel="Refund through Razorpay" danger hideSubmit={!canRefund} maxWidth="680px">
      <FlashBanner flash={flash} onDismiss={() => setFlash("", "")} />
      <LoadState loading={loading && !data} error={error} onRetry={reload}>
        {p && (
          <>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 10, marginBottom: 12 }}>
              <div><div className="muted">Status</div><Pill tone={state.tone}>{state.label}</Pill></div>
              <div><div className="muted">Amount</div><strong>{rupees(p.amount)}</strong><div className="muted">{p.method || "—"} · {p.mode === "mock" ? "fake test gateway" : "Razorpay test mode"}</div></div>
              <div><div className="muted">Refunded / refundable</div><strong>{rupees(p.refundedAmount)}</strong> / {rupees(p.refundableAmount)}</div>
              <div><div className="muted">Razorpay payment id</div><code>{p.paymentId}</code></div>
              <div><div className="muted">Razorpay order id</div><code>{p.orderId}</code></div>
              <div><div className="muted">Captured</div>{p.capturedAt ? formatDate(p.capturedAt, { time: true }) : "—"}{p.verifiedVia && <div className="muted">confirmed via {p.verifiedVia}</div>}</div>
            </div>
            {p.booking && (
              <div style={{ marginBottom: 12 }}>
                <div className="muted">Booking</div>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => adminNavigate("bookings", { bookingId: p.booking.id })}>
                  {bookingRef(p.booking.id)}{p.booking.turf ? ` · ${p.booking.turf}` : ""}{p.booking.status ? ` · ${p.booking.status}` : ""}
                </button>
                {p.booking.contactName && <span className="muted"> {p.booking.contactName} {p.booking.contactPhone}</span>}
              </div>
            )}
            {p.failure && <div className="alert-banner error" style={{ marginBottom: 12 }}><span><strong>Failed:</strong> {p.failure.description || p.failure.code || "No reason given"}{p.failure.reason ? ` (${p.failure.reason})` : ""}</span></div>}
            {p.needsRefund && <div className="alert-banner error" style={{ marginBottom: 12 }}><span>Razorpay received this money but it could not be added to a booking{p.unappliedReason ? ` (${p.unappliedReason})` : ""}. Refund it below.</span></div>}
            {p.status === "captured" && p.applyState === "pending" && can("payments.record") && (
              <div style={{ marginBottom: 12 }}><BusyButton type="button" className="btn btn-secondary btn-sm" onClick={reconcile}>Check with Razorpay</BusyButton></div>
            )}
            {p.refunds.length > 0 && (
              <div className="card" style={{ padding: 0, overflow: "hidden", marginBottom: 12 }}>
                <table className="data-table">
                  <thead><tr><th>Refund</th><th>Amount</th><th>State</th><th /></tr></thead>
                  <tbody>
                    {p.refunds.map((r) => (
                      <tr key={r.id}>
                        <td><code>{r.refundId || "not sent yet"}</code>{r.reason && <div className="muted">{r.reason}</div>}<div className="muted">{r.requestedBy} · {formatDate(r.requestedAt, { time: true })}</div></td>
                        <td>{rupees(r.amount)}</td>
                        <td><Pill tone={REFUND_TONE[r.status]}>{REFUND_LABEL[r.status] || r.status}</Pill>{r.failureReason && <div className="muted">{r.failureReason}</div>}</td>
                        <td>{can("payments.refund") && (r.status === "pending" || r.status === "requested") && <BusyButton type="button" className="btn btn-secondary btn-sm" onClick={() => sync(r.id)}>Check with Razorpay</BusyButton>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {canRefund ? (
              <>
                <Field label="Refund amount (₹)" hint={`Leave empty to refund everything that is left (${rupees(p.refundableAmount)}). Only Razorpay's confirmation puts it in the ledger.`}>
                  <input className="form-control" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={String(p.refundableAmount)} />
                </Field>
                <Field label="Reason (optional)"><input className="form-control" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
              </>
            ) : (
              p.status === "captured" && <div className="muted">{can("payments.refund") ? "Nothing left to refund on this payment." : "Only an owner or manager can refund."}</div>
            )}
          </>
        )}
      </LoadState>
    </FormModal>
  );
}

export default function OnlinePayments() {
  const { can } = useAdminSession();
  const [f, setF] = useState({ status: "", applyState: "", refunded: "", from: "", to: "", q: "" });
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(null);
  const [version, setVersion] = useState(0);
  const set = (k, v) => { setF((s) => ({ ...s, [k]: v })); setPage(1); };
  const { data, loading, error, reload } = useLoad(() => listOnlinePayments({ ...f, page, limit: 20 }), [f, page, version]);
  const rows = (data && data.payments) || [];
  return (
    <>
      <PageIntro icon={IconAward} title="Online payments (Razorpay test mode)">Only payments Razorpay reports as captured and that were added to the booking count as money. Failed or half-finished attempts are listed for support and are never revenue.</PageIntro>
      {can("finance.view") && <Summary key={version} />}
      <div className="toolbar" style={{ flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
        <select className="form-control" style={{ width: 150 }} value={f.status} onChange={(e) => set("status", e.target.value)} aria-label="Status">
          <option value="">Any status</option><option value="captured">Captured</option><option value="failed">Failed</option><option value="authorized">Authorised only</option><option value="created">Started</option>
        </select>
        <select className="form-control" style={{ width: 170 }} value={f.applyState} onChange={(e) => set("applyState", e.target.value)} aria-label="Counted">
          <option value="">Counted or not</option><option value="applied">Counted in ledger</option><option value="unapplied">Refund needed</option><option value="pending">Being applied</option>
        </select>
        <select className="form-control" style={{ width: 140 }} value={f.refunded} onChange={(e) => set("refunded", e.target.value)} aria-label="Refunds">
          <option value="">Any refund state</option><option value="1">Has refunds</option>
        </select>
        <DateRange from={f.from} to={f.to} onFrom={(v) => set("from", v)} onTo={(v) => set("to", v)} />
        <input className="form-control" style={{ width: 260 }} placeholder="pay_… , order_… or booking id" value={f.q} onChange={(e) => set("q", e.target.value)} aria-label="Search" />
      </div>
      <LoadState loading={loading && !data} error={error} onRetry={reload} isEmpty={!loading && rows.length === 0} emptyTitle="No online payments yet" emptyText="They appear here once a player pays online.">
        <div className="card" style={{ padding: 0, overflow: "hidden", opacity: loading ? 0.6 : 1 }}>
          <div className="table-responsive">
            <table className="data-table">
              <thead><tr><th>When</th><th>Status</th><th>Amount</th><th>Razorpay ids</th><th>Booking</th><th>Customer</th><th>Refunded</th><th /></tr></thead>
              <tbody>
                {rows.map((p) => {
                  const st = paymentState(p);
                  return (
                    <tr key={p.paymentId}>
                      <td>{formatDate(p.createdAt, { time: true })}</td>
                      <td><Pill tone={st.tone}>{st.label}</Pill>{p.failure && <div className="muted">{p.failure.description || p.failure.code}</div>}</td>
                      <td style={{ fontWeight: 700 }}>{rupees(p.amount)}<div className="muted">{p.method || ""}</div></td>
                      <td><code>{p.paymentId}</code><div className="muted"><code>{p.orderId}</code></div></td>
                      <td>{p.booking && p.booking.turf !== undefined ? <><strong>{bookingRef(p.booking.id)}</strong><div className="muted">{p.booking.turf} · {p.booking.status}</div></> : p.booking && bookingRef(p.booking.id)}</td>
                      <td>{p.booking && p.booking.contactName}<div className="muted">{p.booking && p.booking.contactPhone}</div></td>
                      <td>{p.refundedAmount > 0 ? rupees(p.refundedAmount) : "—"}</td>
                      <td><button className="btn btn-secondary btn-sm" onClick={() => setOpen(p.paymentId)}>{can("payments.refund") && p.refundableAmount > 0 ? "Details / refund" : "Details"}</button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
        <Pager page={page} hasMore={Boolean(data && data.hasMore)} total={data && data.total} onPage={setPage} label="payments" />
      </LoadState>
      {open && <Detail key={open} paymentId={open} onClose={() => setOpen(null)} onChanged={() => setVersion((v) => v + 1)} />}
    </>
  );
}
