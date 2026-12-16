import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { resetPasswordWithToken } from "../services/auth";

// Opened from the link in the reset e-mail: /reset-password#token=...  The token is in the part after "#", so it is never
// sent to a server or written to a server log. It is removed from the address bar as soon as the page has read it.
export default function ResetPassword() {
  const navigate = useNavigate();
  const [token] = useState(() => new URLSearchParams(window.location.hash.replace(/^#/, "")).get("token") || "");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [loading, setLoading] = useState(false);

  if (token && window.location.hash) window.history.replaceState(null, "", window.location.pathname);

  async function submit(e) {
    e.preventDefault();
    setError("");
    if (password !== again) return setError("The two passwords are not the same.");
    setLoading(true);
    try {
      setDone(await resetPasswordWithToken(token, password));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="admin-auth-wrapper">
      <div className="admin-auth-card" style={{ maxWidth: 460 }}>
        <section className="auth-form-panel">
          <div className="auth-form-heading">
            <span className="auth-form-eyebrow">Admin portal</span>
            <h2>Choose a new password</h2>
            <p>Use at least 12 characters. Everyone signed in with the old password will be signed out.</p>
          </div>
          {!token ? (
            <div className="alert-banner error"><span>This reset link is not complete. Open the link from the e-mail again, or ask for a new one.</span></div>
          ) : done ? (
            <>
              <div className="alert-banner success"><span>{done}</span></div>
              <button type="button" className="auth-submit-btn" onClick={() => navigate("/", { replace: true })}>Go to sign in</button>
            </>
          ) : (
            <form className="auth-form" onSubmit={submit}>
              {error && <div className="alert-banner error" style={{ margin: "0 0 16px" }}><span>{error}</span></div>}
              <div className="form-group">
                <label className="form-label" htmlFor="rp-new">New password</label>
                <input id="rp-new" type="password" className="auth-input" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" required />
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="rp-again">Repeat the new password</label>
                <input id="rp-again" type="password" className="auth-input" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" required />
              </div>
              <button type="submit" className="auth-submit-btn" disabled={loading}>{loading ? "Saving..." : "Save new password"}</button>
            </form>
          )}
        </section>
      </div>
    </div>
  );
}
