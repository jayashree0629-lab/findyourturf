import { useState } from "react";
import { PageHeader, useFlash, FlashBanner } from "../../components/common/adminUi";
import { LoadState, Tabs, DateRange } from "../../components/admin/kit";
import { useLoad, rupees, istDay } from "../../components/admin/helpers";
import { useAdminSession } from "../../services/adminSession";
import { getReport, downloadCsv } from "../../services/adminApi";
import { getTurfs } from "../../services/api";

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "bookings", label: "Bookings" },
  { id: "revenue", label: "Revenue" },
  { id: "payments", label: "Payments" },
  { id: "refunds", label: "Refunds" },
  { id: "registrations", label: "Registrations" },
  { id: "addons", label: "Add-ons" },
];

const Stat = ({ label, value, hint }) => (
  <div className="card" style={{ padding: "10px 14px" }}>
    <div className="muted">{label}</div>
    <div style={{ fontSize: 22, fontWeight: 800 }}>{value}</div>
    {hint && <div className="muted">{hint}</div>}
  </div>
);
const Grid = ({ children }) => <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 10, marginBottom: 14 }}>{children}</div>;

function Table({ head, rows }) {
  return (
    <div className="card" style={{ padding: 0, overflow: "hidden", marginBottom: 12 }}>
      <div className="table-responsive">
        <table className="data-table">
          <thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
          <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
        </table>
      </div>
    </div>
  );
}

function Body({ tab, data, groupBy }) {
  if (tab === "overview") {
    const { bookings: b, cashBook: c, registrations: r, addonOrders: a } = data;
    return (
      <>
        <Grid>
          <Stat label="Bookings" value={b.total} hint={`Pending ${b.byStatus.Pending} · Confirmed ${b.byStatus.Confirmed} · Cancelled ${b.byStatus.Cancelled}`} />
          <Stat label="Booked value" value={rupees(b.bookedValue)} hint="not cancelled" />
          <Stat label="Money held" value={rupees(b.held)} hint="recorded payments − refunds" />
          <Stat label="Refunds due" value={rupees(b.refundDue)} hint="cancelled bookings still holding money" />
          <Stat label="Not verified" value={b.unverifiedCount} hint={`${rupees(b.unverifiedAmount)} guessed, not counted`} />
        </Grid>
        <Grid>
          <Stat label="Cash book: received" value={rupees(c.payments)} hint={`${c.paymentCount} lines`} />
          <Stat label="Cash book: refunded" value={rupees(c.refunds)} hint={`${c.refundCount} lines`} />
          <Stat label="Cash book: net" value={rupees(c.net)} />
          <Stat label="Teams registered" value={r.total} hint={`Entry fees net ${rupees(r.entryFeesNet)}`} />
          <Stat label="Add-on orders" value={a.total} hint={`value ${rupees(a.value)}`} />
        </Grid>
      </>
    );
  }
  if (tab === "bookings") return <Table head={[groupBy, "Bookings", "Booked value", "Money held"]} rows={data.groups.map((g) => [g.label || g.key, g.bookings, rupees(g.bookedValue), rupees(g.held)])} />;
  if (tab === "revenue") return (
    <>
      <Grid><Stat label="Held (kept)" value={rupees(data.totals.held)} /><Stat label="Booked value" value={rupees(data.totals.bookedValue)} /><Stat label="Cash book net" value={rupees(data.cashBook.net)} /></Grid>
      <Table head={[groupBy, "Bookings", "Booked value", "Held", "Refund due", "Coupons", "Add-ons"]} rows={data.groups.map((g) => [g.label || g.key, g.bookings, rupees(g.bookedValue), rupees(g.held), rupees(g.refundDue), rupees(g.couponDiscount), rupees(g.addonsValue)])} />
    </>
  );
  if (tab === "payments" || tab === "refunds") return (
    <>
      {tab === "refunds" && data.refundsDue && <Grid><Stat label="Refunds still due" value={rupees(data.refundsDue.amount)} hint={`${data.refundsDue.bookings} booking(s)`} /></Grid>}
      <Grid><Stat label={tab === "payments" ? "Received" : "Refunded"} value={rupees(data.totals.amount)} hint={`${data.totals.count} lines`} /></Grid>
      <Table head={[groupBy, "Lines", "Amount"]} rows={data.groups.map((g) => [g.label || g.key, g.count, rupees(g.amount)])} />
    </>
  );
  if (tab === "registrations") return <Table head={["Event", "Teams", "Pending", "Confirmed", "Waiting", "Cancelled", "Seats", "Fees net"]} rows={data.events.map((e) => [e.event.eventName, e.teams, e.Pending, e.Confirmed, e.Waitlisted, e.Cancelled, `${e.seatsTaken}/${e.event.maxTeams}`, rupees(e.feeNet)])} />;
  if (tab === "addons") return <Table head={["Service", "Type", "Orders", "Confirmed", "Delivered", "Cancelled", "Value"]} rows={data.services.map((s) => [s.serviceName, s.type, s.orders, s.Confirmed, s.Completed, s.Cancelled, rupees(s.value)])} />;
  return null;
}

const EXPORTS = [
  ["bookings.csv", "Bookings"], ["payments.csv", "Payments"], ["refunds.csv", "Refunds"], ["registrations.csv", "Registrations"], ["addon-orders.csv", "Add-on orders"],
];

function Exports({ from, to, turf }) {
  const { can } = useAdminSession();
  const [full, setFull] = useState(false);
  const [busy, setBusy] = useState("");
  const [flash, setFlash] = useFlash();
  const [next, setNext] = useState({}); // name -> next page number when the server said more rows remain

  const run = async (name) => {
    const page = next[name] || 1;
    setBusy(name);
    try {
      const r = await downloadCsv(name, { from, to, turf: name === "registrations.csv" ? "" : turf, page, limit: 1000, contact: full && can("players.contact") ? "full" : "masked" });
      setNext((n) => ({ ...n, [name]: r.hasMore ? page + 1 : 0 }));
      setFlash("success", `${r.filename} downloaded (${r.rows} rows in total${r.hasMore ? "; more rows remain, press the button again for the next part" : ""}).`);
    } catch (err) {
      setFlash("error", err.message);
    } finally {
      setBusy("");
    }
  };
  return (
    <div className="card" style={{ padding: 14, marginTop: 16 }}>
      <strong>Download as CSV</strong>
      <div className="muted">Uses the dates and turf above. Phone numbers and e-mails are masked unless you tick the box. Downloads are written to the activity log.</div>
      <FlashBanner flash={flash} onDismiss={() => setFlash(null)} />
      {can("players.contact") && <label style={{ display: "flex", gap: 6, margin: "8px 0" }}><input type="checkbox" checked={full} onChange={(e) => setFull(e.target.checked)} /> Include full phone numbers and e-mails</label>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
        {EXPORTS.map(([name, label]) => (
          <button key={name} className="btn btn-secondary btn-sm" disabled={Boolean(busy)} onClick={() => run(name)}>
            {busy === name ? "Preparing…" : next[name] > 1 ? `${label}: next part (${next[name]})` : label}
          </button>
        ))}
      </div>
    </div>
  );
}

export default function ReportsPage() {
  const [tab, setTab] = useState("overview");
  const [from, setFrom] = useState(istDay(-29));
  const [to, setTo] = useState(istDay(0));
  const [turf, setTurf] = useState("");
  const [groupBy, setGroupBy] = useState("");
  const turfs = useLoad(() => getTurfs(), []);
  const defaults = { bookings: "status", revenue: "day", payments: "method", refunds: "method" };
  const g = groupBy || defaults[tab] || "";
  const { data, loading, error, reload } = useLoad(() => getReport(tab, { from, to, turf: tab === "registrations" ? "" : turf, groupBy: g }), [tab, from, to, turf, g]);
  const options = { bookings: ["status", "turf", "day", "paymentStatus"], revenue: ["day", "turf"], payments: ["method", "day", "turf"], refunds: ["method", "day", "turf"] }[tab];
  const empty = data && ((data.groups && data.groups.length === 0) || (data.events && data.events.length === 0) || (data.services && data.services.length === 0));

  return (
    <div style={{ padding: 20 }}>
      <PageHeader title="Reports & exports" subtitle="Money figures come from the recorded payments and refunds. 'Held' follows bookings played in the range; the cash book follows the day each payment was typed in." />
      <div className="toolbar" style={{ gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
        <DateRange from={from} to={to} onFrom={setFrom} onTo={setTo} />
        <select className="form-control" style={{ width: 190 }} value={turf} onChange={(e) => setTurf(e.target.value)} aria-label="Turf" disabled={tab === "registrations"}>
          <option value="">All turfs</option>{(turfs.data || []).map((t) => <option key={t._id} value={t._id}>{t.name}</option>)}
        </select>
        {options && (
          <select className="form-control" style={{ width: 170 }} value={g} onChange={(e) => setGroupBy(e.target.value)} aria-label="Group by">
            {options.map((o) => <option key={o} value={o}>By {o}</option>)}
          </select>
        )}
      </div>
      <Tabs tabs={TABS} value={tab} onChange={(t) => { setTab(t); setGroupBy(""); }} />
      <LoadState loading={loading && !data} error={error} onRetry={reload} isEmpty={Boolean(empty) && !loading} emptyTitle="Nothing in this range" emptyText="Try a longer date range (up to 366 days).">
        {data && data.consistency && data.consistency.ok === false && <div className="alert-banner error" role="alert" style={{ marginBottom: 12 }}><span>Totals do not match the recorded lines for {data.consistency.mismatched} booking(s). Please tell a developer before relying on these numbers.</span></div>}
        {data && data.truncated && <div className="alert-banner" style={{ marginBottom: 12, background: "var(--bg-subtle)" }}><span>Showing part of the data. Narrow the dates for exact figures.</span></div>}
        <div style={{ opacity: loading ? 0.6 : 1 }}>{data && <Body tab={tab} data={data} groupBy={g} />}</div>
        {data && (data.notes || []).map((n, i) => <div key={i} className="muted">• {n}</div>)}
      </LoadState>
      <Exports from={from} to={to} turf={turf} />
    </div>
  );
}
