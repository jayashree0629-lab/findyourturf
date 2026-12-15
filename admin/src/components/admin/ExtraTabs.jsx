// Renders the new admin pages for the extra menu entries. Used by the dashboard with one line.
import { Suspense, lazy } from "react";
import { useAdminSession } from "../../services/adminSession";
import { EXTRA_NAV_GROUPS } from "./navigation";
import EmptyState from "../common/EmptyState";

const PAGES = {
  payments: lazy(() => import("../../pages/admin/PaymentsPage")),
  "addon-orders": lazy(() => import("../../pages/admin/AddonOrdersPage")),
  reports: lazy(() => import("../../pages/admin/ReportsPage")),
  players: lazy(() => import("../../pages/admin/PlayersPage")),
  registrations: lazy(() => import("../../pages/admin/RegistrationsPage")),
  team: lazy(() => import("../../pages/admin/TeamPage")),
  activity: lazy(() => import("../../pages/admin/ActivityPage")),
};
const NEEDS = Object.fromEntries(EXTRA_NAV_GROUPS.flatMap((g) => g.items.map((i) => [i.id, i.permission])));

export default function ExtraTabs({ activeTab }) {
  const { can } = useAdminSession();
  const Page = PAGES[activeTab];
  if (!Page) return null;
  if (!can(NEEDS[activeTab])) {
    return <div className="card" style={{ margin: 20 }}><EmptyState title="Not available for your role" description="Ask an owner if you need this page." /></div>;
  }
  return (
    <Suspense fallback={<div className="card" style={{ margin: 20, padding: 32, textAlign: "center" }}>Loading…</div>}>
      <Page />
    </Suspense>
  );
}
