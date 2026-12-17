import { useRef, useState } from "react";
import { Pill, formatDate, PageHeader, useFlash, FlashBanner, ConfirmModal } from "../../components/common/adminUi";
import { LoadState, Pager, Field, FormModal, BusyButton } from "../../components/admin/kit";
import { useLoad, rupees, dash, METHODS } from "../../components/admin/helpers";
import { useAdminSession } from "../../services/adminSession";
import {
  listRegistrations, registrationSummary, getRegistration, setRegistrationStatus, promoteNext, recordEntryFee, refundEntryFee,
  setFeeWaiver, repairCounters, adminRequest, newRequestId,
} from "../../services/adminApi";

const STATUS_TONE = { Pending: "amber", Confirmed: "green", Waitlisted: "blue", Cancelled: "red" };
const restoreEvent = (id) => adminRequest(`/api/events/${id}/restore`, { method: "POST", body: {} });

function FeeForm({ mode, reg, onClose, onDone }) {
  const [f, setF] = useState({ amount: "", method: "Cash", reference: "", note: "" });
  const requestId = useRef(newRequestId());
  const refund = mode === "refund";
  const submit = async () => {
    const amount = Number(f.amount);
    if (!(amount > 0)) throw new Error("Enter an amount greater than zero.");
    const body = { amount, method: f.method, reference: f.reference.trim(), note: f.note.trim(), requestId: requestId.current };
    const r = await (refund ? refundEntryFee : recordEntryFee)(reg.id, body);
    onDone(r.message || (refund ? "Refund recorded." : "Entry fee recorded."));
  };
  return (
    <FormModal isOpen title={refund ? "Record an entry-fee refund" : "Record an entry fee"} onClose={onClose} onSubmit={submit} submitLabel="Record" danger={refund} maxWidth="440px">
      <p className="muted" style={{ marginTop: 0 }}>This only records money that was handed over or given back. Nothing is charged online.</p>
      <Field label="Amount (₹)"><input className="form-control" type="number" min="0.01" step="0.01" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} autoFocus required /></Field>
      <Field label="Method"><select className="form-control" value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>{METHODS.map((m) => <option key={m}>{m}</option>)}</select></Field>
      <Field label="Reference (optional)"><input className="form-control" maxLength={80} value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
      <Field label="Note (optional)"><input className="form-control" maxLength={200} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
    </FormModal>
  );
}

function Detail({ id, onClose, onChanged, setFlash }) {
  const { can } = useAdminSession();
  const { data, loading, error, reload } = useLoad(() => getRegistration(id), [id]);
  const [fee, setFee] = useState(null); // "payment" | "refund"
  const [status, setStatus] = useState("");
  const [note, setNote] = useState(null);
  const r = data && data.registration;

  const refresh = () => { reload(); onChanged(); };
  const changeStatus = async () => {
    try {
      const res = await setRegistrationStatus(id, { status });
      setFlash("success", res.message || `Status set to ${status}.`);
      setStatus("");
      refresh();
    } catch (err) {
      setFlash("error", err.message);
      if (err.code === "CHANGED") refresh();
    }
  };
  const saveNote = async () => {
    try {
      await setRegistrationStatus(id, { adminNote: note });
      setFlash("success", "Note saved.");
      setNote(null);
      reload();
    } catch (err) {
      setFlash("error", err.message);
    }
  };
  const waive = async (waived) => {
    try {
      const res = await setFeeWaiver(id, waived);
      setFlash("success", res.message || (waived ? "Fee waived." : "Waiver removed."));
      refresh();
    } catch (err) {
      setFlash("error", err.message);
    }
  };
  const statuses = can("registrations.edit") ? ["Pending", "Confirmed", "Waitlisted", "Cancelled"] : ["Confirmed"];

  return (
    <>
      <FormModal isOpen title="Registration" onClose={onClose} onSubmit={async () => onClose()} hideSubmit maxWidth="680px">
        <LoadState loading={loading && !data} error={error} onRetry={reload}>
          {r && (
            <>
              <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                <div><h3 style={{ margin: 0 }}>{r.teamName}</h3><div className="muted">{r.event && r.event.eventName}{r.event && r.event.archived ? " (archived event)" : ""}</div></div>
                <Pill tone={STATUS_TONE[r.status]}>{r.status}{r.waitlistPosition ? ` · #${r.waitlistPosition} in line` : ""}</Pill>
              </div>
              <div style={{ margin: "12px 0" }}>
                <div>Captain: <strong>{r.captainName}</strong> · {dash(r.captainPhone)} · {dash(r.captainEmail)}</div>
                <div className="muted">Team size {r.teamSize}{(r.players || []).length ? ` · ${r.players.map((p) => p.name).join(", ")}` : ""}</div>
              </div>
              <div className="card" style={{ padding: 12, marginBottom: 12 }}>
                <strong>Entry fee</strong> <Pill tone="slate">{r.fee.status}</Pill>
                <div className="muted">Fee {rupees(r.fee.fee)} · received {rupees(r.fee.received)} · refunded {rupees(r.fee.refunded)} · still due {rupees(r.fee.due)}</div>
                <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
                  {r.fee.fee > 0 && !r.fee.waived && <button type="button" className="btn btn-primary btn-sm" onClick={() => setFee("payment")}>Record entry fee</button>}
                  {can("registrations.feeAdjust") && r.fee.received - r.fee.refunded > 0 && <button type="button" className="btn btn-outline-danger btn-sm" onClick={() => setFee("refund")}>Record refund</button>}
                  {can("registrations.feeAdjust") && r.fee.fee > 0 && (r.fee.waived ? <BusyButton type="button" className="btn btn-secondary btn-sm" onClick={() => waive(false)}>Remove waiver</BusyButton> : r.fee.received - r.fee.refunded <= 0 && <BusyButton type="button" className="btn btn-secondary btn-sm" onClick={() => waive(true)}>Waive fee</BusyButton>)}
                </div>
                {(r.fee.entries || []).map((e) => <div key={e.id} className="muted">{formatDate(e.at, { time: true })} · {e.kind} {rupees(e.amount)} · {e.method}{e.by ? ` · ${e.by}` : ""}</div>)}
              </div>
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <select className="form-control" style={{ width: 170 }} value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Change status">
                  <option value="">Change status…</option>{statuses.filter((s) => s !== r.status).map((s) => <option key={s}>{s}</option>)}
                </select>
                <BusyButton type="button" className="btn btn-secondary btn-sm" disabled={!status} onClick={changeStatus}>Apply</BusyButton>
                {!can("registrations.edit") && <span className="muted">Your role can only confirm a team.</span>}
              </div>
              {can("registrations.edit") && (
                <div style={{ marginTop: 12 }}>
                  <Field label="Private note"><textarea className="form-control" rows={2} maxLength={500} value={note ?? r.adminNote ?? ""} onChange={(e) => setNote(e.target.value)} /></Field>
                  <BusyButton type="button" className="btn btn-secondary btn-sm" disabled={note === null} onClick={saveNote}>Save note</BusyButton>
                </div>
              )}
            </>
          )}
        </LoadState>
      </FormModal>
      {fee && <FeeForm mode={fee} reg={r} onClose={() => setFee(null)} onDone={(m) => { setFee(null); setFlash("success", m); refresh(); }} />}
    </>
  );
}

function Events({ setFlash, onPick }) {
  const { can } = useAdminSession();
  const [archived, setArchived] = useState("exclude");
  const { data, loading, error, reload } = useLoad(() => registrationSummary({ archived, limit: 50 }), [archived]);
  const [repair, setRepair] = useState(null);
  const [confirm, setConfirm] = useState(false);
  const rows = (data && data.events) || [];
  const drift = rows.some((e) => e.counter && e.counter.drift);

  const promote = async (eventId) => {
    try {
      const r = await promoteNext(eventId);
      setFlash("success", r.message || "The next team on the waiting list now has a seat.");
      reload();
    } catch (err) {
      setFlash("error", err.message);
    }
  };
  const restore = async (eventId) => {
    try {
      await restoreEvent(eventId);
      setFlash("success", "Event restored.");
      reload();
    } catch (err) {
      setFlash("error", err.message);
    }
  };
  const dryRun = async () => {
    try {
      setRepair(await repairCounters({ dryRun: true }));
    } catch (err) {
      setFlash("error", err.message);
    }
  };
  const apply = async () => {
    try {
      const r = await repairCounters({ dryRun: false, confirm: "apply-repair" });
      setFlash("success", r.message || "Seat counters repaired.");
      setRepair(null);
      setConfirm(false);
      reload();
    } catch (err) {
      setFlash("error", err.message);
      setConfirm(false);
    }
  };

  return (
    <>
      <div className="toolbar" style={{ gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
        <select className="form-control" style={{ width: 190 }} value={archived} onChange={(e) => setArchived(e.target.value)} aria-label="Archived events">
          <option value="exclude">Current events</option><option value="include">Current + archived</option><option value="only">Archived only</option>
        </select>
        {can("registrations.repair") && <button className="btn btn-outline btn-sm" onClick={dryRun}>Check seat counters</button>}
      </div>
      {repair && (
        <div className="alert-banner" style={{ background: "var(--bg-subtle)", marginBottom: 12 }}>
          <span>{repair.message || `${repair.changed} of ${repair.checked} event(s) need a repair.`}{(repair.events || []).map((e) => ` ${e.eventName}: ${e.before} → ${e.after}.`).join("")}</span>
          {repair.changed > 0 && <button className="btn btn-primary btn-sm" onClick={() => setConfirm(true)}>Apply repair</button>}
          <button onClick={() => setRepair(null)} aria-label="Dismiss">×</button>
        </div>
      )}
      {drift && <div className="alert-banner error" style={{ marginBottom: 12 }}><span>Some seat counters do not match the real number of teams. Use “Check seat counters”.</span></div>}
      <LoadState loading={loading && !data} error={error} onRetry={reload} isEmpty={!loading && rows.length === 0} emptyTitle="No events" emptyText="Events with registrations appear here.">
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: 12 }}>
          {rows.map((e) => (
            <div key={e.event.id} className="card" style={{ padding: 14 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                <strong>{e.event.eventName}</strong>
                {e.event.archived ? <Pill tone="slate">Archived</Pill> : e.seats.full ? <Pill tone="red">Full</Pill> : <Pill tone="green">Open</Pill>}
              </div>
              <div className="muted">{e.event.sport} · {formatDate(e.event.eventDate)} · fee {rupees(e.event.entryFee)}</div>
              <div style={{ margin: "8px 0" }}>Seats {e.seats.taken}/{e.seats.max} · pending {e.counts.pending} · confirmed {e.counts.confirmed} · <strong>waiting {e.counts.waitlisted}</strong> · cancelled {e.counts.cancelled}</div>
              {e.fees && e.fees.received !== null && <div className="muted">Fees received {rupees(e.fees.received)}, refunded {rupees(e.fees.refunded)}</div>}
              {e.counter && e.counter.drift && <div style={{ color: "var(--color-coral)" }}>Seat counter says {e.counter.stored}, real count {e.counter.actual}</div>}
              <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
                <button className="btn btn-secondary btn-sm" onClick={() => onPick(e.event.id)}>View teams</button>
                {can("registrations.edit") && e.counts.waitlisted > 0 && !e.seats.full && !e.event.archived && <BusyButton className="btn btn-primary btn-sm" onClick={() => promote(e.event.id)}>Promote next</BusyButton>}
                {can("events.delete") && e.event.archived && <BusyButton className="btn btn-secondary btn-sm" onClick={() => restore(e.event.id)}>Restore event</BusyButton>}
              </div>
            </div>
          ))}
        </div>
      </LoadState>
      <ConfirmModal isOpen={confirm} title="Repair seat counters?" message="This rewrites the stored seat numbers to match the real teams. It changes no registration and no money, and is written to the activity log." confirmLabel="Apply repair" onConfirm={apply} onClose={() => setConfirm(false)} />
    </>
  );
}

export default function RegistrationsPage() {
  const [view, setView] = useState("events");
  const [event, setEvent] = useState("");
  const [status, setStatus] = useState("");
  const [fee, setFee] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState(null);
  const [flash, setFlash] = useFlash();
  const reset = (fn) => (v) => { fn(v); setPage(1); };
  const list = useLoad(() => listRegistrations({ event, status, fee, q, page, limit: 20 }), [event, status, fee, q, page], { enabled: view === "teams" });
  const rows = (list.data && list.data.registrations) || [];

  return (
    <div style={{ padding: 20 }}>
      <PageHeader title="Tournament registrations" subtitle="Teams, seats, the waiting list and entry-fee records. Entry fees are record-keeping only; nothing is charged online.">
        <button className={`btn ${view === "events" ? "btn-primary" : "btn-outline"}`} onClick={() => setView("events")}>Events</button>
        <button className={`btn ${view === "teams" ? "btn-primary" : "btn-outline"}`} onClick={() => setView("teams")}>All teams</button>
      </PageHeader>
      <FlashBanner flash={flash} onDismiss={() => setFlash(null)} />
      {view === "events" ? (
        <Events setFlash={setFlash} onPick={(id) => { setEvent(id); setPage(1); setView("teams"); }} />
      ) : (
        <>
          <div className="toolbar" style={{ gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
            <select className="form-control" style={{ width: 150 }} value={status} onChange={(e) => reset(setStatus)(e.target.value)} aria-label="Status">
              <option value="">All statuses</option>{["Pending", "Confirmed", "Waitlisted", "Cancelled"].map((s) => <option key={s}>{s}</option>)}
            </select>
            <select className="form-control" style={{ width: 150 }} value={fee} onChange={(e) => reset(setFee)(e.target.value)} aria-label="Fee">
              <option value="">Any fee state</option><option value="unpaid">Unpaid</option><option value="received">Received</option><option value="waived">Waived</option><option value="refund_due">Refund due</option>
            </select>
            <input className="form-control" style={{ width: 220 }} placeholder="Team or captain" value={q} onChange={(e) => reset(setQ)(e.target.value)} aria-label="Search" />
            {event && <button className="btn btn-secondary btn-sm" onClick={() => reset(setEvent)("")}>Clear event filter ×</button>}
          </div>
          <LoadState loading={list.loading && !list.data} error={list.error} onRetry={list.reload} isEmpty={!list.loading && rows.length === 0} emptyTitle="No teams found" emptyText="Registrations appear here when teams sign up.">
            <div className="card" style={{ padding: 0, overflow: "hidden", opacity: list.loading ? 0.6 : 1 }}>
              <div className="table-responsive">
                <table className="data-table">
                  <thead><tr><th>Team</th><th>Event</th><th>Captain</th><th>Status</th><th>Entry fee</th><th>Registered</th><th /></tr></thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.id} style={{ cursor: "pointer" }} onClick={() => setOpenId(r.id)}>
                        <td><strong>{r.teamName}</strong></td>
                        <td>{r.event && r.event.eventName}{r.event && r.event.archived ? <div className="muted">archived</div> : null}</td>
                        <td>{r.captainName}<div className="muted">{dash(r.captainPhone)}</div></td>
                        <td><Pill tone={STATUS_TONE[r.status]}>{r.status}</Pill></td>
                        <td>{r.fee && r.fee.status}</td>
                        <td>{formatDate(r.createdAt)}</td>
                        <td onClick={(e) => e.stopPropagation()}><button className="btn btn-secondary btn-sm" onClick={() => setOpenId(r.id)}>Open</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            <Pager page={page} hasMore={Boolean(list.data && list.data.hasMore)} total={list.data && list.data.total} onPage={setPage} label="teams" />
          </LoadState>
        </>
      )}
      {openId && <Detail key={openId} id={openId} onClose={() => setOpenId(null)} onChanged={list.reload} setFlash={setFlash} />}
    </div>
  );
}
