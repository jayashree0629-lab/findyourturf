import { useState } from "react";
import { Pill, formatDate, PageHeader, useFlash, FlashBanner } from "../../components/common/adminUi";
import { LoadState, Pager, Tabs, Field, FormModal, BusyButton } from "../../components/admin/kit";
import { useLoad, rupees, istDay, bookingRef } from "../../components/admin/helpers";
import { adminNavigate } from "../../components/admin/navigation";
import { useAdminSession } from "../../services/adminSession";
import { listAddonOrders, getAddonOrder, addonOrderAction } from "../../services/adminApi";

const TONE = { Confirmed: "blue", Completed: "green", Cancelled: "red" };
const TYPES = ["photography", "videography", "coach", "equipment"];

function OrderDetail({ id, onClose, onChanged, setFlash }) {
  const { can } = useAdminSession();
  const { data, loading, error, reload } = useLoad(() => getAddonOrder(id), [id]);
  const [note, setNote] = useState(null);
  const [reason, setReason] = useState("");
  const o = data && data.order;
  const [money, setMoney] = useState(null);

  const act = async (action, body = {}) => {
    try {
      const r = await addonOrderAction(id, action, body);
      setFlash("success", r.message || "Done.");
      if (r.money) setMoney(r.money);
      reload();
      onChanged();
    } catch (err) {
      setFlash("error", err.message);
      reload();
    }
  };
  const m = money || (data && data.money);

  return (
    <FormModal isOpen title="Add-on order" onClose={onClose} onSubmit={async () => { await addonOrderAction(id, "note", { text: note ?? (o && o.adminNote) ?? "" }).then((r) => { setFlash("success", r.message || "Note saved."); reload(); onChanged(); }); }} submitLabel="Save note" hideSubmit={!can("addons.manage")} maxWidth="620px">
      <LoadState loading={loading && !data} error={error} onRetry={reload}>
        {o && (
          <>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10, marginBottom: 12 }}>
              <div><div className="muted">Service</div><strong>{o.serviceName}</strong><div className="muted">{o.type} × {o.quantity}</div></div>
              <div><div className="muted">When</div><strong>{formatDate(o.bookingDate, { utc: true })}</strong><div className="muted">{o.startTime}</div></div>
              <div><div className="muted">Customer</div><strong>{o.contactName}</strong><div className="muted">{o.contactPhone}</div></div>
              <div><div className="muted">Status</div><Pill tone={TONE[o.status]}>{o.status}</Pill></div>
              <div><div className="muted">Line total</div><strong>{rupees(o.lineTotal)}</strong></div>
              <div><div className="muted">Booking</div>
                {o.booking && <button type="button" className="btn btn-secondary btn-sm" onClick={() => adminNavigate("bookings", { bookingId: o.booking.id })}>{bookingRef(o.booking.id)} · {o.booking.paymentStatus || o.booking.bookingStatus}</button>}
              </div>
            </div>
            {m && (
              <div className="alert-banner" style={{ background: "var(--bg-subtle)", marginBottom: 12 }}>
                <span>{m.note || "Cancelling this order does not lower the booking price or refund anything."}{m.suggestedRefundUpTo > 0 ? ` If money must go back, record a refund on the booking (suggested up to ${rupees(m.suggestedRefundUpTo)}).` : ""}</span>
              </div>
            )}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
              {o.status === "Confirmed" && <BusyButton type="button" className="btn btn-primary btn-sm" onClick={() => act("complete")}>Mark delivered</BusyButton>}
              {can("addons.manage") && o.status === "Confirmed" && <BusyButton type="button" className="btn btn-outline-danger btn-sm" onClick={() => act("cancel", reason ? { reason } : {})}>Cancel order</BusyButton>}
              {can("addons.manage") && o.status === "Cancelled" && <BusyButton type="button" className="btn btn-secondary btn-sm" onClick={() => act("reinstate", reason ? { reason } : {})}>Bring back</BusyButton>}
            </div>
            {can("addons.manage") && (
              <>
                <Field label="Reason for cancelling / bringing back (optional)"><input className="form-control" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
                <Field label="Private note"><textarea className="form-control" rows={2} maxLength={300} value={note ?? o.adminNote ?? ""} onChange={(e) => setNote(e.target.value)} /></Field>
              </>
            )}
            {(data.history || []).length > 0 && (
              <div className="muted">
                {data.history.map((h, i) => <div key={i}>{formatDate(h.at, { time: true })} · {h.from} → {h.to}{h.by ? ` · ${h.by}` : ""}{h.reason ? ` · ${h.reason}` : ""}</div>)}
              </div>
            )}
          </>
        )}
      </LoadState>
    </FormModal>
  );
}

export default function AddonOrdersPage() {
  const [status, setStatus] = useState("Confirmed");
  const [type, setType] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState(null);
  const [flash, setFlash] = useFlash();
  const { data, loading, error, reload } = useLoad(() => listAddonOrders({ status, type, from, to, q, page, limit: 20, sort: "date" }), [status, type, from, to, q, page]);
  const counts = (data && data.statusCounts) || {};
  const rows = (data && data.orders) || [];
  const today = istDay(0);
  return (
    <div style={{ padding: 20 }}>
      <PageHeader title="Add-on orders" subtitle="Photographers, videographers, coaches and equipment ordered with bookings. Mark an order delivered on the playing day." />
      <FlashBanner flash={flash} onDismiss={() => setFlash(null)} />
      <Tabs
        tabs={["Confirmed", "Completed", "Cancelled"].map((s) => ({ id: s, label: `${s}${counts[s] !== undefined ? ` (${counts[s]})` : ""}` }))}
        value={status}
        onChange={(s) => { setStatus(s); setPage(1); }}
      />
      <div className="toolbar" style={{ gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
        <select className="form-control" style={{ width: 150 }} value={type} onChange={(e) => { setType(e.target.value); setPage(1); }} aria-label="Type">
          <option value="">All types</option>{TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <input type="date" className="form-control" style={{ width: 150 }} value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} aria-label="Playing day from" />
        <input type="date" className="form-control" style={{ width: 150 }} value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} aria-label="Playing day to" />
        <input className="form-control" style={{ width: 200 }} placeholder="Customer or service" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} aria-label="Search" />
      </div>
      <LoadState loading={loading && !data} error={error} onRetry={reload} isEmpty={!loading && rows.length === 0} emptyTitle={`No ${status.toLowerCase()} add-on orders`} emptyText="Orders appear here when players add services to a booking.">
        <div className="card" style={{ padding: 0, overflow: "hidden", opacity: loading ? 0.6 : 1 }}>
          <div className="table-responsive">
            <table className="data-table">
              <thead><tr><th>Playing day</th><th>Service</th><th>Customer</th><th>Total</th><th>Booking payment</th><th>Status</th><th /></tr></thead>
              <tbody>
                {rows.map((o) => (
                  <tr key={o.id} style={{ cursor: "pointer" }} onClick={() => setOpenId(o.id)}>
                    <td>{formatDate(o.bookingDate, { utc: true })}<div className="muted">{o.startTime}{String(o.bookingDate).slice(0, 10) === today ? " · today" : ""}</div></td>
                    <td><strong>{o.serviceName}</strong><div className="muted">{o.type} × {o.quantity}</div></td>
                    <td>{o.contactName}<div className="muted">{o.contactPhone}</div></td>
                    <td>{rupees(o.lineTotal)}</td>
                    <td>{o.booking && <Pill tone={o.booking.paymentStatus === "Paid" ? "green" : "amber"}>{o.booking.paymentStatus || "—"}</Pill>}</td>
                    <td><Pill tone={TONE[o.status]}>{o.status}</Pill></td>
                    <td onClick={(e) => e.stopPropagation()}><button className="btn btn-secondary btn-sm" onClick={() => setOpenId(o.id)}>Open</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <Pager page={page} hasMore={Boolean(data && data.hasMore)} total={data && data.total} onPage={setPage} label="orders" />
      </LoadState>
      {openId && <OrderDetail key={openId} id={openId} onClose={() => setOpenId(null)} onChanged={reload} setFlash={setFlash} />}
    </div>
  );
}
