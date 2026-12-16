import { useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { loginAdmin, requestPasswordReset } from "../services/auth";
import { IconEye, IconEyeOff, IconAlertCircle, IconArrowLeft, IconShield } from "../components/common/Icons";
import SmartImage from "../components/common/SmartImage";

export default function AdminLogin({ onSuccess }) {
  const navigate = useNavigate();
  const location = useLocation();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [forgot, setForgot] = useState(false);
  const [notice, setNotice] = useState("");

  async function handleForgot(e) {
    e.preventDefault();
    setError("");
    setNotice("");
    setLoading(true);
    try {
      setNotice(await requestPasswordReset(email));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError("");
    setLoading(true);

    try {
      await loginAdmin(email, password);
      window.dispatchEvent(new Event("admin-auth-changed"));
      if (onSuccess) onSuccess();
      navigate(location.state?.from || "/admin", { replace: true });
    } catch (err) {
      setError(err.message || "Invalid email or password.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="admin-auth-wrapper">
      <div className="auth-ambient-orb orb-1" />
      <div className="auth-ambient-orb orb-2" />

      <div className="admin-auth-card">
        <section className="auth-brand-panel">
          <SmartImage
            src="/images/hero-pitch.webp"
            fallback="/images/floodlights.webp"
            fallbackLabel="FindYourTurf"
            alt=""
            eager
            wrapperClassName="auth-brand-photo"
          />
          <div className="auth-brand-badge">
            <IconShield size={28} />
          </div>
          <div className="auth-header">
            <span className="auth-subtitle">Sports Management Platform</span>
            <h1 className="auth-title">Turf Hub Admin</h1>
            <p className="auth-desc">Sign in to manage tournaments, fixtures and live scores</p>
          </div>
          <div className="auth-brand-note">
            <span className="auth-brand-note-dot" />
            One place to keep every game moving.
          </div>
        </section>

        <section className="auth-form-panel">
          <div className="auth-form-heading">
            <span className="auth-form-eyebrow">Admin portal</span>
            <h2>Welcome back</h2>
            <p>Enter your administrator credentials to continue.</p>
          </div>

          {error && (
            <div className="alert-banner error" style={{ margin: "0 0 20px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <IconAlertCircle size={18} />
                <span>{error}</span>
              </div>
            </div>
          )}

          {notice && (
            <div className="alert-banner success" style={{ margin: "0 0 20px" }}>
              <span>{notice}</span>
            </div>
          )}

          {forgot ? (
          <form className="auth-form" onSubmit={handleForgot}>
            <div className="form-group">
              <label className="form-label">Admin Email</label>
              <input type="email" className="auth-input" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="admin@turfhub.com" autoComplete="email" required />
            </div>
            <button type="submit" className="auth-submit-btn" disabled={loading}>
              {loading ? "Sending..." : "E-mail me a reset link"}
            </button>
            <button type="button" className="auth-back-link" style={{ background: "none", border: 0, cursor: "pointer" }} onClick={() => { setForgot(false); setNotice(""); setError(""); }}>
              <span>Back to sign in</span>
            </button>
          </form>
          ) : (
          <form className="auth-form" onSubmit={handleSubmit}>
            <div className="form-group">
              <label className="form-label">
                Admin Email
              </label>
              <input
                type="email"
                className="auth-input"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="admin@turfhub.com"
                autoComplete="email"
                required
              />
            </div>

            <div className="form-group">
              <label className="form-label">
                Password
              </label>
              <div className="auth-input-wrapper">
                <input
                  type={showPassword ? "text" : "password"}
                  className="auth-input"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter password"
                  autoComplete="current-password"
                  required
                />
                <button
                  type="button"
                  className="auth-input-toggle-btn"
                  onClick={() => setShowPassword(!showPassword)}
                  tabIndex="-1"
                  aria-label={showPassword ? "Hide password" : "Show password"}
                >
                  {showPassword ? <IconEyeOff size={18} /> : <IconEye size={18} />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              className="auth-submit-btn"
              disabled={loading}
            >
              {loading ? "Authenticating..." : "Sign In to Admin Portal"}
            </button>
            <button type="button" className="auth-back-link" style={{ background: "none", border: 0, cursor: "pointer" }} onClick={() => { setForgot(true); setError(""); }}>
              <span>Forgot your password?</span>
            </button>
          </form>
          )}

          <a
            className="auth-back-link"
            href="http://localhost:5173"
            target="_blank"
            rel="noopener noreferrer"
          >
            <IconArrowLeft size={16} />
            <span>Back to User Website</span>
          </a>
        </section>
      </div>
    </div>
  );
}
