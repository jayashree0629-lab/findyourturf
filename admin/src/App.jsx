import { useState, useEffect } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";

import "./App.css";
import AdminDashboard from "./pages/AdminDashboard";
import TournamentManagement from "./pages/TournamentManagement";
import LiveScoringConsole from "./pages/LiveScoringConsole";
import AdminLogin from "./pages/AdminLogin";
import ResetPassword from "./pages/ResetPassword";
import OwnerPortal from "./pages/OwnerPortal";
import ChangePasswordScreen from "./components/admin/ChangePasswordScreen";
import { getAdmin, isAdminAuthenticated } from "./services/auth";

function App() {
  const location = useLocation();
  const [authed, setAuthed] = useState(() => isAdminAuthenticated());
  const [, setAuthVersion] = useState(0);

  // Keep auth state in sync if the token changes in another tab, or is
  // cleared by a 401 handler / logout elsewhere in the app.
  useEffect(() => {
    const sync = () => {
      setAuthed(isAdminAuthenticated());
      setAuthVersion((v) => v + 1); // re-read the stored admin (the temporary-password flag can change)
    };
    window.addEventListener("storage", sync);
    window.addEventListener("admin-auth-changed", sync);
    return () => {
      window.removeEventListener("storage", sync);
      window.removeEventListener("admin-auth-changed", sync);
    };
  }, []);

  // A turf owner's private booking page. It is opened from a secret link and
  // needs no admin login.
  if (location.pathname.startsWith("/owner/")) {
    return (
      <Routes>
        <Route path="/owner/:token" element={<OwnerPortal />} />
      </Routes>
    );
  }

  // Opened from the password-reset e-mail. Needs no sign-in.
  if (location.pathname === "/reset-password") {
    return (
      <Routes>
        <Route path="/reset-password" element={<ResetPassword />} />
      </Routes>
    );
  }

  if (!authed) {
    return (
      <Routes>
        <Route
          path="*"
          element={<AdminLogin onSuccess={() => setAuthed(true)} />}
        />
      </Routes>
    );
  }

  // A temporary password allows nothing except choosing a new one.
  const admin = getAdmin();
  if (admin && admin.mustChangePassword) {
    return <ChangePasswordScreen onDone={() => window.dispatchEvent(new Event("admin-auth-changed"))} />;
  }

  return (
    <Routes>
      <Route path="/admin" element={<AdminDashboard />} />
      <Route path="/tournament/:eventId" element={<TournamentManagement />} />
      <Route
        path="/live-matches/:matchId/score"
        element={<LiveScoringConsole />}
      />

      <Route path="/" element={<Navigate to="/admin" replace />} />
      <Route path="/login" element={<Navigate to="/admin" replace />} />
      <Route path="*" element={<Navigate to="/admin" replace />} />
    </Routes>
  );
}

export default App;
