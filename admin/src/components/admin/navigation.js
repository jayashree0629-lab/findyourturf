// Menu entries and in-app jumps for the new admin pages. The existing Sidebar adds these groups after its own.
import {
  IconAward, IconCheck, IconTrophy, IconUsers, IconCalendarDays, IconShield, IconClock,
} from "../common/Icons";

// permission = what the role needs to see the menu item (the server checks again on every call)
export const EXTRA_NAV_GROUPS = [
  {
    label: "Money & orders",
    items: [
      { id: "payments", label: "Payments", icon: IconAward, permission: "payments.view", title: "Payments & refunds" },
      { id: "addon-orders", label: "Add-on orders", icon: IconCheck, permission: "addons.view", title: "Add-on orders" },
      { id: "reports", label: "Reports & exports", icon: IconCalendarDays, permission: "reports.view", title: "Reports & exports" },
    ],
  },
  {
    label: "People & tournaments",
    items: [
      { id: "players", label: "Players", icon: IconUsers, permission: "players.view", title: "Players" },
      { id: "registrations", label: "Registrations", icon: IconTrophy, permission: "registrations.view", title: "Tournament registrations" },
    ],
  },
  {
    label: "Administration",
    items: [
      { id: "team", label: "Admin team", icon: IconShield, permission: "team.view", title: "Admin team" },
      { id: "activity", label: "Activity log", icon: IconClock, permission: "activity.view", title: "Activity log" },
    ],
  },
];

export const EXTRA_TITLES = Object.fromEntries(EXTRA_NAV_GROUPS.flatMap((g) => g.items.map((i) => [i.id, i.title])));
export const EXTRA_TABS = Object.keys(EXTRA_TITLES);

// Existing menu items that a role cannot use at all (hidden so staff are not shown screens that only answer "not allowed").
export const HIDDEN_EXISTING = { turfs: "turfs.manage", settings: "system.view" };

// Jump to a screen from anywhere (a notification, a link in a table). The dashboard listens for this event.
const pending = {};
export function adminNavigate(tab, params = {}) {
  pending[tab] = { params, at: Date.now() };
  window.dispatchEvent(new CustomEvent("admin-navigate", { detail: { tab, params } }));
}
// Read once when the screen opens. Kept for a few seconds (not deleted) so React's double render in development sees it too.
export function takeNavParams(tab) {
  const p = pending[tab];
  return p && Date.now() - p.at < 5000 ? p.params : {};
}
