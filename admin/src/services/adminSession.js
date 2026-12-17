// Who is signed in, and what may they do. The server decides (every route checks the permission); this only
// lets the screens hide menu items and buttons the role cannot use. Permissions come from GET /api/admin/me;
// until that answers, a built-in copy of the role table (docs/admin-roles.md) is used so the menu does not flicker.
import { useCallback, useEffect, useState } from "react";
import { getAdmin } from "./auth";
import { getMe } from "./adminApi";

const OWNER_ONLY = ["team.view", "team.manage", "activity.view"];
const OWNER_MANAGER = [
  "reports.view", "exports.run", "system.view", "finance.view", "bookings.cancelAny", "payments.refund", "payments.acceptLegacy",
  "turfs.manage", "turfs.delete", "owners.manage", "addons.manage", "coupons.manage", "coupons.delete", "events.manage",
  "events.delete", "tournaments.manage", "registrations.edit", "registrations.delete", "registrations.feeAdjust",
  "registrations.repair", "liveMatches.delete", "players.contact", "players.notes", "players.block", "players.manage",
  "enquiries.delete",
];

export function roleOf(admin) {
  const r = admin && admin.role;
  return r === "manager" || r === "staff" || r === "owner" ? r : "owner"; // an old account with no role counts as owner
}

function fallbackCan(role, permission) {
  if (role === "owner") return true;
  if (OWNER_ONLY.includes(permission)) return false;
  if (role === "manager") return true;
  return !OWNER_MANAGER.includes(permission);
}

export function useAdminSession() {
  const [admin, setAdmin] = useState(() => getAdmin());
  const [permissions, setPermissions] = useState(null);

  useEffect(() => {
    let alive = true;
    getMe()
      .then((data) => {
        if (!alive || !data || !data.admin) return;
        setAdmin((prev) => ({ ...(prev || {}), ...data.admin }));
        setPermissions(Array.isArray(data.permissions) ? data.permissions : null);
        // keep the stored copy's role in step with the server (a role change takes effect on the next request)
        try {
          const stored = JSON.parse(localStorage.getItem("admin") || "null");
          if (stored && stored.role !== data.admin.role) localStorage.setItem("admin", JSON.stringify({ ...stored, role: data.admin.role }));
        } catch {
          /* ignore */
        }
      })
      .catch(() => {
        /* 401 is handled globally; anything else leaves the built-in role table in use */
      });
    return () => {
      alive = false;
    };
  }, []);

  const role = roleOf(admin);
  const can = useCallback(
    (permission) => (permissions ? permissions.includes(permission) : fallbackCan(role, permission)),
    [permissions, role]
  );
  return { admin, role, can, permissionsLoaded: Boolean(permissions) };
}

// A role-only check for places that have no hook (for example the existing Sidebar's first render).
export function canByRole(permission) {
  return fallbackCan(roleOf(getAdmin()), permission);
}
