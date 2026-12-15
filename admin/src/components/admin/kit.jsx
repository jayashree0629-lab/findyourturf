// Small building blocks shared by the new admin pages. They only use the existing classes and theme variables.
import { useEffect, useRef, useState } from "react";
import EmptyState from "../common/EmptyState";
import Modal from "../common/Modal";

// Loading / error / empty / content in one place.
export function LoadState({ loading, error, onRetry, isEmpty, emptyTitle = "Nothing to show", emptyText = "", children }) {
  if (loading) {
    return (
      <div className="card" style={{ padding: 32, textAlign: "center", color: "var(--text-secondary)" }} role="status">
        Loading…
      </div>
    );
  }
  if (error) {
    return (
      <div className="alert-banner error" role="alert" style={{ marginBottom: 12 }}>
        <span>{error}</span>
        {onRetry && (
          <button onClick={onRetry} aria-label="Try again" style={{ fontWeight: 700 }}>
            Try again
          </button>
        )}
      </div>
    );
  }
  if (isEmpty) return <div className="card"><EmptyState title={emptyTitle} description={emptyText} /></div>;
  return children;
}

export function Field({ label, hint, children }) {
  return (
    <div className="form-group" style={{ marginBottom: 12 }}>
      {label && <label className="form-label">{label}</label>}
      {children}
      {hint && <div className="muted" style={{ marginTop: 4 }}>{hint}</div>}
    </div>
  );
}

export function Pager({ page, hasMore, total, onPage, label = "results" }) {
  if (!total && page === 1 && !hasMore) return null;
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "10px 4px", flexWrap: "wrap" }}>
      <span className="muted">{typeof total === "number" ? `${total} ${label}` : ""} · page {page}</span>
      <span style={{ display: "flex", gap: 8 }}>
        <button className="btn btn-secondary btn-sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
        <button className="btn btn-secondary btn-sm" disabled={!hasMore} onClick={() => onPage(page + 1)}>Next</button>
      </span>
    </div>
  );
}

export function Tabs({ tabs, value, onChange }) {
  return (
    <div className="filter-pills-group" style={{ marginBottom: 14, flexWrap: "wrap" }}>
      {tabs.map((t) => (
        <button key={t.id} className={`filter-pill ${value === t.id ? "active" : ""}`} onClick={() => onChange(t.id)}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

// A button that is disabled while its async action runs (money buttons must never fire twice).
export function BusyButton({ onClick, children, className = "btn btn-primary", disabled, busyLabel = "Working…", ...rest }) {
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);
  return (
    <button
      {...rest}
      className={className}
      disabled={disabled || busy}
      onClick={async (e) => {
        if (busy) return;
        setBusy(true);
        try {
          await onClick(e);
        } finally {
          if (mounted.current) setBusy(false);
        }
      }}
    >
      {busy ? busyLabel : children}
    </button>
  );
}

// Modal with a form: Save is disabled while the request is in flight; the server's error stays inside the dialog.
export function FormModal({ isOpen, ...props }) {
  return isOpen ? <FormModalBody {...props} /> : null;
}

function FormModalBody({ title, onClose, onSubmit, submitLabel = "Save", danger = false, children, maxWidth = "520px", hideSubmit = false }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (e) => {
    e && e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await onSubmit();
    } catch (err) {
      setError(err.message || "That did not work.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal isOpen onClose={busy ? () => {} : onClose} title={title} maxWidth={maxWidth}>
      <form onSubmit={submit}>
        <div className="modal-body" style={{ padding: 0 }}>
          {error && (
            <div className="alert-banner error" role="alert" style={{ marginBottom: 12 }}>
              <span>{error}</span>
            </div>
          )}
          {children}
        </div>
        <div className="modal-footer" style={{ padding: "12px 0 0" }}>
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>Close</button>
          {!hideSubmit && (
            <button type="submit" className={`btn ${danger ? "btn-coral" : "btn-primary"}`} disabled={busy}>
              {busy ? "Working…" : submitLabel}
            </button>
          )}
        </div>
      </form>
    </Modal>
  );
}



export function DateRange({ from, to, onFrom, onTo }) {
  return (
    <>
      <input type="date" className="form-control" style={{ width: 150 }} value={from} onChange={(e) => onFrom(e.target.value)} aria-label="From date" />
      <input type="date" className="form-control" style={{ width: 150 }} value={to} onChange={(e) => onTo(e.target.value)} aria-label="To date" />
    </>
  );
}
