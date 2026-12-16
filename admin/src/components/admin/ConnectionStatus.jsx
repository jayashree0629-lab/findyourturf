import { useEffect, useState } from "react";
import { API_URL } from "../../services/config";
import { useSocketState } from "../../services/useSocketState";
import { describeBackend } from "./backendTarget";

// Live facts about where this admin site is connected and whether that connection works right now.
// Nothing here is a fixed label: the address comes from the site's own configuration, "Socket.IO" follows the real
// socket, and "Backend" is a real request to the server's health address.

function Row({ name, children, last }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 12, paddingBottom: last ? 0 : 8, borderBottom: last ? "none" : "1px solid var(--border-subtle)" }}>
      <span style={{ color: "var(--text-muted)" }}>{name}</span>
      {children}
    </div>
  );
}

export default function ConnectionStatus() {
  const socketState = useSocketState();
  const [backend, setBackend] = useState({ state: "checking", message: "" });
  const target = describeBackend(API_URL);

  useEffect(() => {
    let alive = true;
    const ping = async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const response = await fetch(`${API_URL}/`, { signal: controller.signal });
        const body = await response.json().catch(() => ({}));
        if (alive) setBackend(response.ok ? { state: "online", message: String(body.message || "") } : { state: "error", message: `HTTP ${response.status}` });
      } catch {
        if (alive) setBackend({ state: "offline", message: "" });
      } finally {
        clearTimeout(timer);
      }
    };
    ping();
    const id = setInterval(ping, 30000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  const socketBadge = { connected: ["badge badge-live", "Connected"], connecting: ["badge badge-upcoming", "Connecting…"], disconnected: ["badge badge-cancelled", "Disconnected"] }[socketState];
  const backendBadge = { online: ["badge badge-live", "Online"], checking: ["badge badge-upcoming", "Checking…"], offline: ["badge badge-cancelled", "Not reachable"], error: ["badge badge-cancelled", `Error ${backend.message}`] }[backend.state];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "12px", fontSize: "0.88rem" }}>
      <Row name="Backend server:"><span className={backendBadge[0]}>{backendBadge[1]}</span></Row>
      <Row name="Socket.IO service:"><span className={socketBadge[0]}>{socketBadge[1]}</span></Row>
      <Row name="Connected to:"><strong data-testid="backend-host">{target.host}</strong></Row>
      <Row name="Environment:" last><strong>{target.label}</strong></Row>
    </div>
  );
}
