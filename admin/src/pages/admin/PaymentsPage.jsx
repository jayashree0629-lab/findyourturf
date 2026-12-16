import { useState } from "react";
import { Pill, formatDate, PageHeader, PageIntro } from "../../components/common/adminUi";
import { IconAward } from "../../components/common/Icons";
import { LoadState, Pager, Tabs, DateRange } from "../../components/admin/kit";
import { useLoad, rupees, istDay, bookingRef, METHODS } from "../../components/admin/helpers";
import { adminNavigate } from "../../components/admin/navigation";
import { useAdminSession } from "../../services/adminSession";
import OnlinePayments from "./OnlinePaymentsPanel";
import { listPayments, paymentTotals, refundsDue, paymentClaims, unverifiedBookings, reconcileLedger } from "../../services/adminApi";

const OpenBooking = ({ id }) => (
  <button className="btn btn-secondary btn-sm" onClick={() => adminNavigate("bookings", { bookingId: id })}>Open booking</button>
);

function History({ staff }) {
  const [f, setF] = useState({ kind: "", method: "", from: "", to: "", q: "" });
  const [page, setPage] = useState(1);
  const set = (k, v) => { setF((s) => ({ ...s, [k]: v })); setPage(1); };
  const { data, loading, error, reload } = useLoad(() => listPayments({ ...f, page, limit: 20 }), [f, page]);
  const rows = (data && data.entries) || [];
  const t = data && data.totals;
  return (
    <>
      <div className="toolbar" style={{ flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
        <select className="form-control" style={{ width: 130 }} value={f.kind} onChange={(e) => set("kind", e.target.value)} aria-label="Kind">
          <option value="">All kinds</option><option value="payment">Payments</option><option value="refund">Refunds</option>
        </select>
        <select className="form-control" style={{ width: 130 }} value={f.method} onChange={(e) => set("method", e.target.value)} aria-label="Method">
          <option value="">All methods</option>{METHODS.map((m) => <option key={m}>{m}</option>)}
        </select>
        <DateRange from={f.from} to={f.to} onFrom={(v) => set("from", v)} onTo={(v) => set("to", v)} />
        <input className="form-control" style={{ width: 200 }} placeholder="Reference, name or phone" value={f.q} onChange={(e) => set("q", e.target.value)} aria-label="Search" />
      </div>
      {staff && <PageIntro icon={IconAward} title="Your entries">You see the payment lines you recorded yourself. Totals are for owners and managers.</PageIntro>}
      {t && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10, marginBottom: 12 }}>
          {[["Received", rupees(t.payments), `${t.paymentCount} lines`], ["Refunded", rupees(t.refunds), `${t.refundCount} lines`], ["Net", rupees(t.net), "received − refunded"]].map(([l, v, h]) => (
            <div key={l} className="card" style={{ padding: "10px 14px" }}><div className="muted">{l}</div><div style={{ fontSize: 22, fontWeight: 800 }}>{v}</div><div className="muted">{h}</div></div>
          ))}
        </div>
      )}
      <LoadState loading={loading && !data} error={error} onRetry={reload} isEmpty={!loading && rows.length === 0} emptyTitle="No payments recorded in these dates" emptyText="Try different filters.">
        <div className="card" style={{ padding: 0, overflow: "hidden", opacity: loading ? 0.6 : 1 }}>
          <div className="table-responsive">
            <table className="data-table">
              <thead><tr><th>When</th><th>Kind</th><th>Amount</th><th>Method</th><th>Booking</th><th>Customer</th><th>Recorded by</th><th /></tr></thead>
              <tbody>
                {rows.map((e) => (
                  <tr key={e.id}>
                    <td>{formatDate(e.recordedAt, { time: true })}</td>
                    <td><Pill tone={e.kind === "refund" ? "red" : "green"}>{e.kind === "refund" ? "Refund" : "Payment"}</Pill></td>
                    <td style={{ fontWeight: 700 }}>{rupees(e.amount)}</td>
                    <td>{e.method}{e.reference ? <div className="muted">{e.reference}</div> : null}</td>
                    <td>{e.booking ? <><strong>{bookingRef(e.booking.id)}</strong><div className="muted">{e.booking.turf && e.booking.turf.name}</div></> : "—"}</td>
                    <td>{e.booking ? <>{e.booking.contactName}<div className="muted">{e.booking.contactPhone}</div></> : "—"}</td>
                    <td className="muted">{e.recordedBy || "—"}</td>
                    <td>{e.booking && <OpenBooking id={e.booking.id} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <Pager page={page} hasMore={Boolean(data && data.hasMore)} total={data && data.total} onPage={setPage} label="lines" />
      </LoadState>
    </>
  );
}

function Totals() {
  const [groupBy, setGroupBy] = useState("day");
  const [from, setFrom] = useState(istDay(-29));
  const [to, setTo] = useState(istDay(0));
  const { data, loading, error, reload } = useLoad(() => paymentTotals({ groupBy, from, to }), [groupBy, from, to]);
  const groups = (data && data.groups) || [];
  return (
    <>
      <div className="toolbar" style={{ gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
        <select className="form-control" style={{ width: 150 }} value={groupBy} onChange={(e) => setGroupBy(e.target.value)} aria-label="Group by">
          <option value="day">By day</option><option value="turf">By turf</option><option value="method">By method</option><option value="kind">By kind</option>
        </select>
        <DateRange from={from} to={to} onFrom={setFrom} onTo={setTo} />
      </div>
      <LoadState loading={loading && !data} error={error} onRetry={reload} isEmpty={!loading && groups.length === 0} emptyTitle="No money recorded in these dates">
        {data && (
          <>
            <div className="card" style={{ padding: "10px 14px", marginBottom: 12 }}>
              <strong>{rupees(data.totals.payments)}</strong> received · <strong>{rupees(data.totals.refunds)}</strong> refunded · net <strong>{rupees(data.totals.net)}</strong>
              {data.note && <div className="muted" style={{ marginTop: 4 }}>{data.note}</div>}
            </div>
            <div className="card" style={{ padding: 0, overflow: "hidden" }}>
              <div className="table-responsive">
                <table className="data-table">
                  <thead><tr><th>{groupBy}</th><th>Received</th><th>Refunded</th><th>Net</th></tr></thead>
                  <tbody>{groups.map((g) => <tr key={g.key}><td>{g.label || g.key}</td><td>{rupees(g.payments)} <span className="muted">({g.paymentCount})</span></td><td>{rupees(g.refunds)} <span className="muted">({g.refundCount})</span></td><td style={{ fontWeight: 700 }}>{rupees(g.net)}</td></tr>)}</tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </LoadState>
    </>
  );
}

function RefundsDue() {
  const [page, setPage] = useState(1);
  const { data, loading, error, reload } = useLoad(() => refundsDue({ page, limit: 20 }), [page]);
  const rows = (data && data.bookings) || [];
  return (
    <LoadState loading={loading && !data} error={error} onRetry={reload} isEmpty={!loading && rows.length === 0} emptyTitle="No refunds due" emptyText="Every cancelled booking has been settled.">
      <PageIntro icon={IconAward} title={`${rupees(data && data.totalRefundDue)} to give back`}>Open a booking and record the refund once the money has been returned.</PageIntro>
      <div className="card" style={{ padding: 0, overflow: "hidden" }}>
        <div className="table-responsive">
          <table className="data-table">
            <thead><tr><th>Booking</th><th>Customer</th><th>Received</th><th>Refunded</th><th>Refund due</th><th /></tr></thead>
            <tbody>
              {rows.map((b) => (
                <tr key={b.id}>
                  <td><strong>{bookingRef(b.id)}</strong><div className="muted">{b.turf && b.turf.name} · {formatDate(b.bookingDate, { utc: true })}</div></td>
                  <td>{b.contactName}<div className="muted">{b.contactPhone}</div></td>
                  <td>{rupees(b.received)}</td><td>{rupees(b.refunded)}</td>
                  <td><Pill tone="red">{rupees(b.refundDue)}</Pill></td>
                  <td><OpenBooking id={b.id} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <Pager page={page} hasMore={Boolean(data && data.hasMore)} total={data && data.total} onPage={setPage} label="bookings" />
    </LoadState>
  );
}

function Claims() {
  const { data, loading, error, reload } = useLoad(() => paymentClaims({ limit: 50 }), []);
  const rows = (data && data.claims) || [];
  return (
    <LoadState loading={loading && !data} error={error} onRetry={reload} isEmpty={!loading && rows.length === 0} emptyTitle="No waiting claims" emptyText="Nobody has pressed “I have paid” on a split booking that is still unchecked.">
      <PageIntro icon={IconAward} title="A claim is not money">A teammate said they paid. Check, then open the booking and mark their share as paid to record the money.</PageIntro>
      <div className="card" style={{ padding: 0, overflow: "hidden" }}>
        <div className="table-responsive">
          <table className="data-table">
            <thead><tr><th>Teammate</th><th>Share</th><th>Claimed</th><th>Booking</th><th /></tr></thead>
            <tbody>
              {rows.map((c, i) => (
                <tr key={`${c.booking && c.booking.id}-${i}`}>
                  <td>{c.memberName || "Teammate"}<div className="muted">{c.memberPhone}</div></td>
                  <td>{rupees(c.share)}</td>
                  <td>{formatDate(c.claimedAt, { time: true })}</td>
                  <td>{c.booking && <><strong>{bookingRef(c.booking.id)}</strong><div className="muted">{c.booking.turf && c.booking.turf.name}</div></>}</td>
                  <td>{c.booking && <OpenBooking id={c.booking.id} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </LoadState>
  );
}

function Unverified() {
  const { data, loading, error, reload } = useLoad(() => unverifiedBookings({ limit: 50 }), []);
  const rows = (data && data.bookings) || [];
  return (
    <LoadState loading={loading && !data} error={error} onRetry={reload} isEmpty={!loading && rows.length === 0} emptyTitle="Nothing to verify" emptyText="No older bookings are waiting for their payment to be confirmed.">
      <PageIntro icon={IconAward} title="Older bookings: payment not verified">These were made before payments were recorded. Nothing counts as revenue until you accept the amount or record the real payment on the booking.</PageIntro>
      <div className="card" style={{ padding: 0, overflow: "hidden" }}>
        <div className="table-responsive">
          <table className="data-table">
            <thead><tr><th>Booking</th><th>Customer</th><th>Shown as paid</th><th>Still to pay</th><th /></tr></thead>
            <tbody>
              {rows.map((b) => (
                <tr key={b.id}>
                  <td><strong>{bookingRef(b.id)}</strong><div className="muted">{b.turf && b.turf.name} · {formatDate(b.bookingDate, { utc: true })}</div></td>
                  <td>{b.contactName}<div className="muted">{b.contactPhone}</div></td>
                  <td>{rupees(b.shownAsPaid)}</td><td>{rupees(b.stillToPay)}</td>
                  <td><OpenBooking id={b.id} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </LoadState>
  );
}

function Reconcile() {
  const { data, loading, error, reload } = useLoad(() => reconcileLedger(), []);
  return (
    <LoadState loading={loading && !data} error={error} onRetry={reload}>
      {data && (
        <div className="card" style={{ padding: 18 }}>
          {data.consistent ? (
            <div className="alert-banner success"><span>All good: {data.checked} booking(s) checked, every running total equals the sum of its lines.</span></div>
          ) : (
            <div className="alert-banner error" role="alert"><span>{data.inconsistent} of {data.checked} booking(s) disagree with their lines. Tell a developer; do not record more money on them until it is fixed.</span></div>
          )}
          {data.truncated && <p className="muted">Only part of the data was checked.</p>}
          {!data.consistent && (data.bookings || []).map((b) => (
            <div key={b.booking && b.booking.id} style={{ marginTop: 8 }}>{bookingRef(b.booking && b.booking.id)}: totals {rupees(b.receivedTotal)} / {rupees(b.refundedTotal)}, lines {rupees(b.linesPayments)} / {rupees(b.linesRefunds)}</div>
          ))}
          <button className="btn btn-outline btn-sm" style={{ marginTop: 12 }} onClick={reload}>Check again</button>
        </div>
      )}
    </LoadState>
  );
}

export default function PaymentsPage() {
  const { can } = useAdminSession();
  const tabs = [
    { id: "history", label: can("finance.view") ? "History" : "My entries" },
    { id: "online", label: "Online (Razorpay)" },
    can("finance.view") && { id: "totals", label: "Totals" },
    can("payments.refund") && { id: "refunds", label: "Refunds due" },
    { id: "claims", label: "Waiting claims" },
    can("payments.acceptLegacy") && { id: "unverified", label: "Not verified" },
    can("finance.view") && { id: "reconcile", label: "Ledger check" },
  ].filter(Boolean);
  const [tab, setTab] = useState("history");
  return (
    <div style={{ padding: 20 }}>
      <PageHeader title="Payments & refunds" subtitle="Every payment and refund an admin has recorded. Money counts only when it is recorded here or on the booking." />
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      {tab === "history" && <History staff={!can("finance.view")} />}
      {tab === "online" && <OnlinePayments />}
      {tab === "totals" && <Totals />}
      {tab === "refunds" && <RefundsDue />}
      {tab === "claims" && <Claims />}
      {tab === "unverified" && <Unverified />}
      {tab === "reconcile" && <Reconcile />}
    </div>
  );
}
