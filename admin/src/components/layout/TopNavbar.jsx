import {
  IconMenu,
  IconSearch,
  IconRefresh,
  IconLogout,
} from "../common/Icons";
import { getAdmin, logoutAdmin } from "../../services/auth";
import NotificationBell from "../admin/NotificationBell";
import { useSocketState } from "../../services/useSocketState";

function handleLogout() {
  logoutAdmin();
  window.dispatchEvent(new Event("admin-auth-changed"));
}

export default function TopNavbar({
  title = "Dashboard",
  breadcrumb = "Overview",
  searchQuery = "",
  setSearchQuery = null,
  onRefresh = null,
  setMobileOpen,
}) {
  const socketState = useSocketState();
  const admin = getAdmin();

  return (
    <header className="admin-topbar">
      <div className="topbar-left">
        <button
          className="mobile-menu-btn"
          onClick={() => setMobileOpen(true)}
          aria-label="Open navigation menu"
        >
          <IconMenu size={20} />
        </button>

        <div className="topbar-title-block">
          <h1 className="topbar-page-title">{title}</h1>
          {breadcrumb !== title && (
            <span className="topbar-breadcrumb">{breadcrumb}</span>
          )}
        </div>
      </div>

      <div className="topbar-right">
        {setSearchQuery && (
          <div className="topbar-search-box">
            <IconSearch size={16} className="search-icon" />
            <input
              type="text"
              placeholder="Search tournaments, teams..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              aria-label="Search tournaments"
            />
          </div>
        )}

        <div className="live-sync-indicator" title={`Real-time connection: ${socketState}`} data-state={socketState} style={socketState === "connected" ? undefined : { opacity: 0.55 }}>
          <span className="pulse-dot" />
          <span>{socketState === "connected" ? "Live Gateway" : socketState === "connecting" ? "Connecting…" : "Offline"}</span>
        </div>

        {onRefresh && (
          <button
            className="topbar-icon-btn"
            onClick={onRefresh}
            title="Refresh data"
            aria-label="Refresh data"
          >
            <IconRefresh size={17} />
          </button>
        )}

        <NotificationBell />

        <div className="topbar-user-profile" title={admin?.email || "Admin account"}>
          <div className="user-avatar-circle" style={{ width: "36px", height: "36px" }}>
            {(admin?.name || "A").charAt(0).toUpperCase()}
          </div>
          <div className="topbar-user-text desktop-only">
            <span className="topbar-user-name">{admin?.name || "Admin"}</span>
          </div>
        </div>

        <button
          className="topbar-icon-btn"
          onClick={handleLogout}
          title="Sign out"
          aria-label="Sign out"
        >
          <IconLogout size={18} />
        </button>
      </div>
    </header>
  );
}
