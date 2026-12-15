// The bell in the top bar: unread count (polled about once a minute), the list, mark read / read all, jump to the item.
import { useEffect, useRef, useState } from "react";
import { IconBell } from "../common/Icons";
import { formatDate } from "../common/adminUi";
import { adminNavigate } from "./navigation";
import { notificationCount, listNotifications, markNotificationRead, markAllNotificationsRead } from "../../services/adminApi";

function openTarget(n) {
  const t = n.targets || {};
  if (n.type === "ledger_mismatch") return adminNavigate("payments", {});
  if (t.booking) return adminNavigate("bookings", { bookingId: t.booking });
  if (t.registration || t.event) return adminNavigate("registrations", {});
  if (t.admin || n.type === "sign_in_locked") return adminNavigate("team", {});
  return undefined;
}

export default function NotificationBell() {
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const [state, setState] = useState({ items: [], loading: false, error: "" });
  const box = useRef(null);

  useEffect(() => {
    let alive = true;
    const poll = () => notificationCount().then((d) => alive && setUnread(d.unread || 0)).catch(() => { /* keep the last badge */ });
    poll();
    const timer = setInterval(poll, 60000);
    return () => { alive = false; clearInterval(timer); };
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const load = async () => {
    setState((s) => ({ ...s, loading: true, error: "" }));
    try {
      const d = await listNotifications({ limit: 15 });
      setState({ items: d.notifications || [], loading: false, error: "" });
      setUnread(d.unreadCount ?? 0);
    } catch (err) {
      setState((s) => ({ ...s, loading: false, error: err.message }));
    }
  };
  const toggle = () => { const next = !open; setOpen(next); if (next) load(); };
  const click = async (n) => {
    try { if (!n.read) { await markNotificationRead(n.id); setUnread((u) => Math.max(0, u - 1)); } } catch { /* ignore */ }
    setOpen(false);
    openTarget(n);
  };
  const readAll = async () => {
    try { await markAllNotificationsRead(); setUnread(0); setState((s) => ({ ...s, items: s.items.map((i) => ({ ...i, read: true })) })); } catch (err) { setState((s) => ({ ...s, error: err.message })); }
  };

  return (
    <div ref={box} style={{ position: "relative" }}>
      <button className="topbar-icon-btn" title="Notifications" aria-label={`Notifications${unread ? `, ${unread} unread` : ""}`} onClick={toggle}>
        <IconBell size={18} />
        {unread > 0 && <span className="notification-badge" />}
      </button>
      {open && (
        <div className="card" role="dialog" aria-label="Notifications" style={{ position: "absolute", right: 0, top: "calc(100% + 8px)", width: 340, maxWidth: "88vw", zIndex: 60, padding: 0, boxShadow: "0 12px 32px rgba(0,0,0,.18)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 14px", borderBottom: "1px solid var(--border-subtle)" }}>
            <strong>Notifications{unread ? ` (${unread})` : ""}</strong>
            <button className="btn btn-secondary btn-sm" onClick={readAll} disabled={!unread}>Mark all read</button>
          </div>
          <div style={{ maxHeight: 360, overflowY: "auto" }}>
            {state.loading && <div style={{ padding: 16 }} className="muted">Loading…</div>}
            {state.error && <div className="alert-banner error" style={{ margin: 10 }}><span>{state.error}</span></div>}
            {!state.loading && !state.error && state.items.length === 0 && <div style={{ padding: 16 }} className="muted">You're all caught up.</div>}
            {state.items.map((n) => (
              <button key={n.id} onClick={() => click(n)} style={{ display: "block", width: "100%", textAlign: "left", padding: "10px 14px", border: 0, borderBottom: "1px solid var(--border-subtle)", background: n.read ? "transparent" : "var(--bg-subtle)", cursor: "pointer" }}>
                <div style={{ fontWeight: n.read ? 500 : 800 }}>{n.title}</div>
                {n.detail && <div className="muted">{n.detail}</div>}
                <div className="muted" style={{ fontSize: 11 }}>{formatDate(n.createdAt, { time: true })}</div>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
