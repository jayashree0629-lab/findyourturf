import { useCallback, useEffect, useRef, useState } from "react";
import Modal from "./Modal";

// A transient success/error banner that clears itself.
export function useFlash() {
  const [flash, setFlashState] = useState(null);
  const timer = useRef(null);

  const setFlash = useCallback((type, message) => {
    clearTimeout(timer.current);
    setFlashState(message ? { type, message } : null);
    if (message) timer.current = setTimeout(() => setFlashState(null), 5000);
  }, []);

  useEffect(() => () => clearTimeout(timer.current), []);
  return [flash, setFlash];
}

export function FlashBanner({ flash, onDismiss }) {
  if (!flash) return null;
  return (
    <div
      className={`alert-banner ${flash.type === "error" ? "error" : "success"}`}
      style={{ marginBottom: 12 }}
      role={flash.type === "error" ? "alert" : "status"}
    >
      <span>{flash.message}</span>
      {onDismiss && (
        <button onClick={onDismiss} aria-label="Dismiss">
          ×
        </button>
      )}
    </div>
  );
}

export function PageHeader({ title, subtitle, children }) {
  return (
    <div
      style={{
        display: "flex",
        justifyContent: "space-between",
        alignItems: "flex-start",
        flexWrap: "wrap",
        gap: 12,
        marginBottom: 16,
      }}
    >
      <div>
        <h2 style={{ margin: 0 }}>{title}</h2>
        {subtitle && <p style={{ margin: "4px 0 0", color: "var(--text-secondary)", fontSize: 13, maxWidth: 640 }}>{subtitle}</p>}
      </div>
      {children && <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>{children}</div>}
    </div>
  );
}

const TONES = {
  green: { background: "var(--color-emerald-subtle)", color: "var(--color-emerald)", borderColor: "var(--border-default)" },
  amber: { background: "var(--color-amber-subtle)", color: "var(--color-amber-text)", borderColor: "var(--border-default)" },
  red: { background: "var(--color-coral-subtle)", color: "var(--color-coral)", borderColor: "var(--border-default)" },
  blue: { background: "var(--color-indigo-subtle)", color: "var(--color-indigo)", borderColor: "var(--border-default)" },
  slate: { background: "var(--bg-subtle)", color: "var(--text-secondary)", borderColor: "var(--border-subtle)" },
};

export function Pill({ tone = "slate", children }) {
  return (
    <span
      style={{
        ...TONES[tone],
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        padding: "2px 10px",
        borderRadius: 999,
        fontSize: 12,
        fontWeight: 700,
        border: "1px solid",
        whiteSpace: "nowrap",
      }}
    >
      {children}
    </span>
  );
}

export function EmptyBox({ icon: Icon, title, text }) {
  return (
    <div style={{ padding: 40, textAlign: "center", color: "var(--text-secondary)" }}>
      {Icon && (
        <span style={{ opacity: 0.4, display: "inline-flex" }}>
          <Icon size={38} />
        </span>
      )}
      <h3 style={{ margin: "8px 0 4px" }}>{title}</h3>
      {text && <p style={{ margin: 0 }}>{text}</p>}
    </div>
  );
}

export function ConfirmModal({ isOpen, title, message, confirmLabel = "Confirm", danger = false, busy = false, onConfirm, onClose }) {
  return (
    <Modal isOpen={isOpen} onClose={busy ? () => {} : onClose} title={title} maxWidth="440px">
      <div className="modal-body">
        <p style={{ margin: 0, color: "var(--text-secondary)", lineHeight: 1.6 }}>{message}</p>
      </div>
      <div className="modal-footer">
        <button className="btn btn-secondary" onClick={onClose} disabled={busy}>
          Go back
        </button>
        <button className={`btn ${danger ? "btn-coral" : "btn-primary"}`} onClick={onConfirm} disabled={busy}>
          {busy ? "Working…" : confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

// `utc: true` is for booking/play dates, which are stored as a calendar day at
// UTC midnight; everything else (created-at etc.) shows in local time.
export function formatDate(value, { time = false, utc = false } = {}) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    ...(time ? { hour: "numeric", minute: "2-digit" } : {}),
    ...(utc ? { timeZone: "UTC" } : {}),
  });
}

export function money(n) {
  return `₹${Number(n || 0).toLocaleString("en-IN")}`;
}

// A short "what is this page for" note, shown at the top of sections that
// aren't self-explanatory.
export function PageIntro({ icon: Icon, title, children }) {
  return (
    <div className="page-intro">
      {Icon && (
        <span className="page-intro-ico">
          <Icon size={17} />
        </span>
      )}
      <div>
        <strong>{title}</strong>
        {children}
      </div>
    </div>
  );
}

// Search box + optional A–Z / Z–A style sort used at the top of list pages.
export const SORT_OPTIONS = [
  { id: "name_asc", label: "Name: A to Z" },
  { id: "name_desc", label: "Name: Z to A" },
];

export function sortByName(list, sortId, getName = (x) => x.name) {
  const copy = [...list];
  const cmp = (a, b) => String(getName(a) || "").localeCompare(String(getName(b) || ""), undefined, { sensitivity: "base" });
  copy.sort(sortId === "name_desc" ? (a, b) => cmp(b, a) : cmp);
  return copy;
}
