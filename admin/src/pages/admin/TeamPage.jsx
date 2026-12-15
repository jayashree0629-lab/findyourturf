import { useState } from "react";
import { Pill, formatDate, PageHeader, useFlash, FlashBanner, ConfirmModal } from "../../components/common/adminUi";
import { LoadState, Field, FormModal } from "../../components/admin/kit";
import { useLoad } from "../../components/admin/helpers";
import { useAdminSession } from "../../services/adminSession";
import { listTeam, addTeamMember, updateTeamMember, teamAction } from "../../services/adminApi";

const ROLE_TEXT = { owner: "Owner (everything)", manager: "Manager (no team page or activity log)", staff: "Staff (front desk: no refunds or revenue)" };

// Shown once. The password lives only in this component's state and is dropped when the dialog closes.
function TempPassword({ info, onClose }) {
  const [copied, setCopied] = useState(false);
  if (!info) return null;
  return (
    <FormModal isOpen title="Give them this temporary password" onClose={onClose} onSubmit={async () => onClose()} submitLabel="I have noted it" maxWidth="460px">
      <div className="alert-banner error" style={{ marginBottom: 12 }}><span>This is shown only once and cannot be looked up later. They must choose a new password when they first sign in.</span></div>
      <div className="muted">For {info.email}</div>
      <div style={{ fontFamily: "monospace", fontSize: 20, fontWeight: 700, padding: "12px 0", wordBreak: "break-all" }} data-testid="temp-password">{info.password}</div>
      <button type="button" className="btn btn-secondary btn-sm" onClick={async () => { try { await navigator.clipboard.writeText(info.password); setCopied(true); } catch { setCopied(false); } }}>{copied ? "Copied" : "Copy"}</button>
      {info.expires && <div className="muted" style={{ marginTop: 8 }}>Valid until {formatDate(info.expires, { time: true })}.</div>}
    </FormModal>
  );
}

export default function TeamPage() {
  const { admin: me } = useAdminSession();
  const [flash, setFlash] = useFlash();
  const { data, loading, error, reload } = useLoad(() => listTeam(), []);
  const [form, setForm] = useState(null); // {mode:"add"|"edit", id?, name, email, role}
  const [confirm, setConfirm] = useState(null); // {id, action, label, message}
  const [busy, setBusy] = useState(false);
  const [temp, setTemp] = useState(null);
  const rows = (data && data.admins) || [];
  const isMe = (a) => me && (String(a.id) === String(me.id));

  const save = async () => {
    if (form.mode === "add") {
      const r = await addTeamMember({ name: form.name.trim(), email: form.email.trim(), role: form.role });
      setTemp({ email: r.admin.email, password: r.temporaryPassword, expires: r.temporaryPasswordExpiresAt });
      setFlash("success", "Admin added.");
    } else {
      const r = await updateTeamMember(form.id, { name: form.name.trim(), role: form.role });
      setFlash("success", r.message || "Saved.");
    }
    setForm(null);
    reload();
  };
  const runAction = async () => {
    setBusy(true);
    try {
      const r = await teamAction(confirm.id, confirm.action);
      if (r.temporaryPassword) setTemp({ email: confirm.email, password: r.temporaryPassword, expires: r.temporaryPasswordExpiresAt });
      setFlash("success", r.message || "Done.");
      setConfirm(null);
      reload();
    } catch (err) {
      setFlash("error", err.message);
      setConfirm(null);
    } finally {
      setBusy(false);
    }
  };
  const ask = (a, action, label, message) => setConfirm({ id: a.id, email: a.email, action, label, message });

  return (
    <div style={{ padding: 20 }}>
      <PageHeader title="Admin team" subtitle="Who can sign in to this admin site, and what they may do. New people get a one-time temporary password.">
        <button className="btn btn-primary" onClick={() => setForm({ mode: "add", name: "", email: "", role: "staff" })}>Add admin</button>
      </PageHeader>
      <FlashBanner flash={flash} onDismiss={() => setFlash(null)} />
      <LoadState loading={loading && !data} error={error} onRetry={reload} isEmpty={!loading && rows.length === 0} emptyTitle="No admins found">
        <div className="card" style={{ padding: 0, overflow: "hidden" }}>
          <div className="table-responsive">
            <table className="data-table">
              <thead><tr><th>Name</th><th>Role</th><th>Status</th><th>Last sign-in</th><th style={{ textAlign: "right" }}>Actions</th></tr></thead>
              <tbody>
                {rows.map((a) => {
                  const pending = a.mustChangePassword;
                  const expired = pending && a.tempPasswordExpiresAt && new Date(a.tempPasswordExpiresAt) < new Date();
                  return (
                    <tr key={a.id}>
                      <td><strong>{a.name}</strong>{isMe(a) ? " (you)" : ""}<div className="muted">{a.email}</div></td>
                      <td>{a.role}{a.roleSaved === false ? <div className="muted">older account, counts as owner</div> : null}</td>
                      <td>
                        {!a.active ? <Pill tone="red">Switched off</Pill> : expired ? <Pill tone="amber">Invitation expired</Pill> : pending ? <Pill tone="amber">Invite pending</Pill> : <Pill tone="green">Active</Pill>}
                      </td>
                      <td>{a.lastLoginAt ? formatDate(a.lastLoginAt, { time: true }) : "Never"}</td>
                      <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                        <button className="btn btn-secondary btn-sm" onClick={() => setForm({ mode: "edit", id: a.id, name: a.name, email: a.email, role: a.role })}>Edit</button>{" "}
                        {!isMe(a) && <button className="btn btn-secondary btn-sm" onClick={() => ask(a, "reset-password", "Create temporary password", `Create a new temporary password for ${a.name}? Their old password stops working and they are signed out everywhere.`)}>New password</button>}{" "}
                        <button className="btn btn-secondary btn-sm" onClick={() => ask(a, "unlock", "Unlock", `Lift the sign-in lock for ${a.name}?`)}>Unlock</button>{" "}
                        {!isMe(a) && (a.active
                          ? <button className="btn btn-outline-danger btn-sm" onClick={() => ask(a, "deactivate", "Switch off", `Switch off ${a.name}? They are signed out at once and cannot sign in. Nothing is deleted and you can switch them back on.`)}>Switch off</button>
                          : <button className="btn btn-primary btn-sm" onClick={() => ask(a, "activate", "Switch on", `Switch ${a.name} back on?`)}>Switch on</button>)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
        {data && <p className="muted" style={{ marginTop: 8 }}>{data.activeOwners} active owner(s). The last active owner cannot be switched off or changed.</p>}
      </LoadState>

      <FormModal isOpen={Boolean(form)} title={form && form.mode === "add" ? "Add an admin" : "Edit admin"} onClose={() => setForm(null)} onSubmit={save} submitLabel={form && form.mode === "add" ? "Add admin" : "Save"}>
        {form && (
          <>
            <Field label="Name"><input className="form-control" value={form.name} maxLength={80} onChange={(e) => setForm({ ...form, name: e.target.value })} required autoFocus /></Field>
            {form.mode === "add" && <Field label="E-mail"><input className="form-control" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required /></Field>}
            <Field label="Role" hint={ROLE_TEXT[form.role]}>
              <select className="form-control" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} disabled={form.mode === "edit" && rows.find((r) => r.id === form.id) && isMe(rows.find((r) => r.id === form.id))}>
                <option value="staff">Staff</option><option value="manager">Manager</option><option value="owner">Owner</option>
              </select>
            </Field>
            {form.mode === "add" && <div className="muted">They cannot choose their own password: a temporary one is shown once after you add them.</div>}
          </>
        )}
      </FormModal>
      <ConfirmModal isOpen={Boolean(confirm)} title={confirm ? confirm.label : ""} message={confirm ? confirm.message : ""} confirmLabel={confirm ? confirm.label : "Confirm"} danger={confirm && confirm.action === "deactivate"} busy={busy} onConfirm={runAction} onClose={() => setConfirm(null)} />
      <TempPassword key={temp ? temp.email : "none"} info={temp} onClose={() => setTemp(null)} />
    </div>
  );
}
