import { useState } from "react";
import { Pill, formatDate, PageHeader, useFlash, FlashBanner, PageIntro } from "../../components/common/adminUi";
import { IconUsers } from "../../components/common/Icons";
import { LoadState, Pager, Field, FormModal, BusyButton } from "../../components/admin/kit";
import { useLoad, rupees, dash, bookingRef } from "../../components/admin/helpers";
import { adminNavigate } from "../../components/admin/navigation";
import { searchPlayers, getPlayer, addPlayerNote, blockPlayer, unblockPlayer } from "../../services/adminApi";

function Profile({ id, onClose, onChanged, setFlash }) {
  const { data, loading, error, reload } = useLoad(() => getPlayer(id), [id]);
  const [noteText, setNoteText] = useState("");
  const [dialog, setDialog] = useState(null); // "block" | "unblock"
  const [reason, setReason] = useState("");
  const p = data && data.player;
  const perms = (data && data.permissions) || {};

  const addNote = async () => {
    try {
      await addPlayerNote(id, noteText.trim());
      setNoteText("");
      setFlash("success", "Note added.");
      reload();
    } catch (err) {
      setFlash("error", err.message);
    }
  };
  const submitBlock = async () => {
    const r = await (dialog === "block" ? blockPlayer(id, reason.trim()) : unblockPlayer(id, reason.trim()));
    setFlash("success", r.message || "Done.");
    setDialog(null);
    setReason("");
    reload();
    onChanged();
  };

  return (
    <>
    <FormModal isOpen title="Player" onClose={onClose} onSubmit={async () => onClose()} hideSubmit maxWidth="760px">
      <LoadState loading={loading && !data} error={error} onRetry={reload}>
        {p && (
          <>
            <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 10, marginBottom: 12 }}>
              <div>
                <h3 style={{ margin: 0 }}>{p.name}</h3>
                <div className="muted">{dash(p.phone)} · {dash(p.email)}{p.contactHidden ? " (hidden for your role)" : ""}</div>
              </div>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                {p.blocked ? <Pill tone="red">Blocked</Pill> : <Pill tone="green">Active</Pill>}
                {perms.block && (p.blocked
                  ? <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setReason(""); setDialog("unblock"); }}>Unblock</button>
                  : <button type="button" className="btn btn-outline-danger btn-sm" onClick={() => { setReason(""); setDialog("block"); }}>Block</button>)}
              </div>
            </div>
            {p.blocked && p.blockedReason && <div className="alert-banner error" style={{ marginBottom: 12 }}><span>Blocked: {p.blockedReason}{p.blockedBy ? ` (by ${p.blockedBy})` : ""}. They cannot make new bookings, posts, chat messages or registrations; existing bookings stay valid.</span></div>}

            <h4>Bookings ({data.bookings.total})</h4>
            {data.bookings.totalBooked !== null && data.bookings.totalBooked !== undefined && <div className="muted">Booked value {rupees(data.bookings.totalBooked)} · recorded payments {rupees(data.bookings.totalPaidRecent)} (latest {data.bookings.basedOnLatest}) · {data.bookings.cancelled} cancelled</div>}
            {data.bookings.recent.length === 0 ? <p className="muted">No bookings.</p> : (
              <div className="table-responsive"><table className="data-table"><tbody>
                {data.bookings.recent.map((b) => (
                  <tr key={b.id}>
                    <td><strong>{bookingRef(b.id)}</strong><div className="muted">{b.turf && b.turf.name}</div></td>
                    <td>{formatDate(b.bookingDate, { utc: true })}<div className="muted">{b.startTime}</div></td>
                    <td>{b.status}</td>
                    <td>{b.payment && <Pill tone={b.payment.status === "Paid" ? "green" : "amber"}>{b.payment.status}</Pill>}</td>
                    <td><button type="button" className="btn btn-secondary btn-sm" onClick={() => adminNavigate("bookings", { bookingId: b.id })}>Open</button></td>
                  </tr>
                ))}
              </tbody></table></div>
            )}

            <h4>Tournament registrations ({data.registrations.total})</h4>
            {data.registrations.recent.length === 0 ? <p className="muted">None.</p> : data.registrations.recent.map((r) => <div key={r.id}>{r.teamName} · {r.event} · <Pill tone="slate">{r.status}</Pill></div>)}

            <h4>Add-on orders ({data.addonOrders.total})</h4>
            {data.addonOrders.recent.length === 0 ? <p className="muted">None.</p> : data.addonOrders.recent.map((a) => <div key={a.id}>{a.name} × {a.quantity} · {formatDate(a.date, { utc: true })} · {a.total === null ? "" : `${rupees(a.total)} · `}<Pill tone="slate">{a.status}</Pill></div>)}

            <h4>Community</h4>
            <div className="muted">{data.community.posts} post(s), {data.community.gamesHosted} game(s) hosted</div>

            {perms.notes && (
              <>
                <h4>Private notes ({p.notesCount})</h4>
                {(p.notes || []).map((n) => <div key={n.id} style={{ padding: "6px 0", borderBottom: "1px solid var(--border-subtle)" }}>{n.text}<div className="muted">{formatDate(n.at, { time: true })} · {n.by}{n.system ? " · system" : ""}</div></div>)}
                <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
                  <input className="form-control" maxLength={500} placeholder="Add a private note (2–500 characters)" value={noteText} onChange={(e) => setNoteText(e.target.value)} />
                  <BusyButton type="button" className="btn btn-primary btn-sm" disabled={noteText.trim().length < 2} onClick={addNote}>Add note</BusyButton>
                </div>
                <div className="muted">Notes can be added but not edited or deleted.</div>
              </>
            )}
          </>
        )}
      </LoadState>
    </FormModal>

      <FormModal isOpen={Boolean(dialog)} title={dialog === "block" ? "Block this player?" : "Unblock this player?"} onClose={() => setDialog(null)} onSubmit={submitBlock} submitLabel={dialog === "block" ? "Block player" : "Unblock"} danger={dialog === "block"} maxWidth="440px">
        {dialog === "block" && <p className="muted" style={{ marginTop: 0 }}>They will not be able to make new bookings, posts, comments, chat messages, game requests or tournament registrations. Existing bookings are not changed. The block follows their mobile number.</p>}
        <Field label={dialog === "block" ? "Reason (required, 3–200 characters)" : "Reason (optional)"}>
          <input className="form-control" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
        </Field>
      </FormModal>
    </>
  );
}

export default function PlayersPage() {
  const [q, setQ] = useState("");
  const [blocked, setBlocked] = useState(false);
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState(null);
  const [flash, setFlash] = useFlash();
  const { data, loading, error, reload } = useLoad(() => searchPlayers({ q, blocked: blocked ? "true" : "", page, limit: 20 }), [q, blocked, page]);
  const rows = (data && data.players) || [];
  return (
    <div style={{ padding: 20 }}>
      <PageHeader title="Players" subtitle="Everyone who has signed up on the site. Open a profile to see bookings, add private notes or block someone." />
      <FlashBanner flash={flash} onDismiss={() => setFlash(null)} />
      {data && data.contactHidden && <PageIntro icon={IconUsers} title="Contact details are hidden for your role">Search by name, or type the full 10-digit mobile number to find one player.</PageIntro>}
      <div className="toolbar" style={{ gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
        <input className="form-control" style={{ width: 260 }} placeholder="Search name or mobile number" value={q} maxLength={60} onChange={(e) => { setQ(e.target.value); setPage(1); }} aria-label="Search players" />
        <label style={{ display: "flex", alignItems: "center", gap: 6 }}><input type="checkbox" checked={blocked} onChange={(e) => { setBlocked(e.target.checked); setPage(1); }} /> Blocked only</label>
      </div>
      <LoadState loading={loading && !data} error={error} onRetry={reload} isEmpty={!loading && rows.length === 0} emptyTitle="No players found" emptyText="Try another name or number.">
        <div className="card" style={{ padding: 0, overflow: "hidden", opacity: loading ? 0.6 : 1 }}>
          <div className="table-responsive">
            <table className="data-table">
              <thead><tr><th>Name</th><th>Mobile</th><th>E-mail</th><th>Last visit</th><th>Status</th><th /></tr></thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.id} style={{ cursor: "pointer" }} onClick={() => setOpenId(p.id)}>
                    <td><strong>{p.name}</strong>{p.signedUpWithGoogle ? <div className="muted">Google sign-in</div> : null}</td>
                    <td>{dash(p.phone)}</td><td>{dash(p.email)}</td>
                    <td>{formatDate(p.lastVisitedAt)}</td>
                    <td>{p.blocked ? <Pill tone="red">Blocked</Pill> : <Pill tone="green">Active</Pill>}</td>
                    <td onClick={(e) => e.stopPropagation()}><button className="btn btn-secondary btn-sm" onClick={() => setOpenId(p.id)}>Profile</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <Pager page={page} hasMore={Boolean(data && data.hasMore)} total={data && data.total} onPage={setPage} label="players" />
      </LoadState>
      {openId && <Profile key={openId} id={openId} onClose={() => setOpenId(null)} onChanged={reload} setFlash={setFlash} />}
    </div>
  );
}
