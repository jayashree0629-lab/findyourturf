import { useState } from "react";
import { Pill, formatDate, PageHeader } from "../../components/common/adminUi";
import { LoadState, Pager, DateRange } from "../../components/admin/kit";
import { useLoad } from "../../components/admin/helpers";
import { listActivity, activitySummary, listTeam } from "../../services/adminApi";

const TONE = { success: "green", failed: "amber", denied: "red" };

export default function ActivityPage() {
  const [f, setF] = useState({ from: "", to: "", admin: "", action: "", outcome: "" });
  const [page, setPage] = useState(1);
  const set = (k, v) => { setF((s) => ({ ...s, [k]: v })); setPage(1); };
  const summary = useLoad(() => activitySummary(24), []);
  const team = useLoad(() => listTeam(), []);
  const { data, loading, error, reload } = useLoad(() => listActivity({ ...f, page, limit: 30 }), [f, page]);
  const rows = (data && data.entries) || [];
  const s = summary.data;
  return (
    <div style={{ padding: 20 }}>
      <PageHeader title="Activity log" subtitle="Who did what, and every refused attempt. Kept 12 months. Passwords, phone numbers and typed values are never stored." />
      {s && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10, marginBottom: 14 }}>
          {[["Actions (24h)", s.totals.success], ["Failed", s.totals.failed], ["Refused (no permission)", s.totals.denied], ["Failed sign-ins", s.totals.failedSignIns], ["Sign-in locks", s.totals.signInLocks]].map(([l, v]) => (
            <div key={l} className="card" style={{ padding: "10px 14px" }}><div className="muted">{l}</div><div style={{ fontSize: 22, fontWeight: 800 }}>{v}</div></div>
          ))}
        </div>
      )}
      <div className="toolbar" style={{ gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
        <DateRange from={f.from} to={f.to} onFrom={(v) => set("from", v)} onTo={(v) => set("to", v)} />
        <select className="form-control" style={{ width: 200 }} value={f.admin} onChange={(e) => set("admin", e.target.value)} aria-label="Admin">
          <option value="">All admins</option>{((team.data && team.data.admins) || []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        <select className="form-control" style={{ width: 140 }} value={f.outcome} onChange={(e) => set("outcome", e.target.value)} aria-label="Outcome">
          <option value="">Any outcome</option><option value="success">Success</option><option value="failed">Failed</option><option value="denied">Denied</option>
        </select>
        <input className="form-control" style={{ width: 190 }} placeholder="Action, e.g. payments.refund" maxLength={60} value={f.action} onChange={(e) => set("action", e.target.value)} aria-label="Action" />
      </div>
      <LoadState loading={loading && !data} error={error} onRetry={reload} isEmpty={!loading && rows.length === 0} emptyTitle="No activity found for these filters">
        <div className="card" style={{ padding: 0, overflow: "hidden", opacity: loading ? 0.6 : 1 }}>
          <div className="table-responsive">
            <table className="data-table">
              <thead><tr><th>When</th><th>Admin</th><th>Action</th><th>Outcome</th><th>Detail</th></tr></thead>
              <tbody>
                {rows.map((e) => (
                  <tr key={e.id}>
                    <td>{formatDate(e.at, { time: true })}</td>
                    <td>{e.admin ? <>{e.admin.email}<div className="muted">{e.admin.role}</div></> : "—"}</td>
                    <td><strong>{e.action}</strong><div className="muted">{e.method} {e.route}</div></td>
                    <td><Pill tone={TONE[e.outcome] || "slate"}>{e.outcome}</Pill>{e.amount ? <div className="muted">₹{e.amount}</div> : null}</td>
                    <td>{e.detail || e.reason || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <Pager page={page} hasMore={Boolean(data && data.hasMore)} total={data && data.total} onPage={setPage} label="entries" />
      </LoadState>
    </div>
  );
}
