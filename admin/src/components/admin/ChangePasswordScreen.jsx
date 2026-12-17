// Shown instead of the whole admin site while an account still has only a temporary password.
import { useState } from "react";
import { changePassword } from "../../services/adminApi";
import { logoutAdmin } from "../../services/auth";

export default function ChangePasswordScreen({ onDone }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setError("");
    if (next !== again) return setError("The two new passwords are not the same.");
    setBusy(true);
    try {
      await changePassword(current, next);
      onDone();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="admin-auth-wrapper">
      <div className="admin-auth-card" style={{ maxWidth: 460, margin: "auto", padding: 28 }}>
        <h1 className="auth-title" style={{ marginTop: 0 }}>Choose a new password</h1>
        <p className="muted">You signed in with a temporary password. Choose your own to continue. Use at least 12 characters; avoid common passwords and your e-mail or name.</p>
        {error && <div className="alert-banner error" role="alert" style={{ marginBottom: 12 }}><span>{error}</span></div>}
        <form onSubmit={submit}>
          <div className="form-group"><label className="form-label">Temporary password</label><input className="form-control" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required /></div>
          <div className="form-group"><label className="form-label">New password</label><input className="form-control" type="password" autoComplete="new-password" minLength={12} value={next} onChange={(e) => setNext(e.target.value)} required /></div>
          <div className="form-group"><label className="form-label">New password again</label><input className="form-control" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} required /></div>
          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? "Saving…" : "Save new password"}</button>
            <button className="btn btn-secondary" type="button" onClick={() => { logoutAdmin(); window.dispatchEvent(new Event("admin-auth-changed")); }}>Sign out</button>
          </div>
        </form>
      </div>
    </div>
  );
}
