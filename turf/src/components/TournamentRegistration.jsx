import { useEffect, useState } from "react";
import { getProfile } from "../services/profile";
import {
  OPEN_REGISTRATION_EVENT,
  fetchRegistrationStatus,
  getSavedRegistration,
  isDeadlinePassed,
  registerTeam,
  saveRegistration,
} from "../services/registrations";
import "./TournamentRegistration.css";

const STATUS_TEXT = {
  Pending: "Registered, waiting for the organisers to confirm.",
  Confirmed: "Confirmed. See you at the tournament!",
  Waitlisted: "On the waiting list. We will contact you if a place opens up.",
};

function StatusBox({ info }) {
  const text = STATUS_TEXT[info.status] || info.status;
  return (
    <div className={`fyt-reg-status fyt-reg-status-${String(info.status || "").toLowerCase()}`} role="status">
      <strong>{info.teamName}</strong>
      <span>{text}</span>
      {info.status === "Waitlisted" && info.waitingListPosition ? <span>Place on the waiting list: {info.waitingListPosition}</span> : null}
    </div>
  );
}

export default function TournamentRegistration() {
  const [event, setEvent] = useState(null);
  const [form, setForm] = useState({ teamName: "", captainName: "", captainEmail: "", captainPhone: "", teamSize: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [existing, setExisting] = useState([]);
  const [result, setResult] = useState(null);

  useEffect(() => {
    function onOpen(e) {
      const ev = e.detail;
      if (!ev || !ev._id) return;
      const profile = getProfile() || {};
      const size = parseInt(String(ev.teamSize || "").replace(/\D/g, ""), 10);
      setForm({
        teamName: "",
        captainName: profile.name || "",
        captainEmail: profile.email || "",
        captainPhone: profile.phone || "",
        teamSize: Number.isInteger(size) && size > 0 ? String(size) : "",
      });
      setError("");
      setResult(null);
      const saved = getSavedRegistration(ev._id);
      setExisting(saved ? [saved] : []);
      setEvent(ev);
      // Ask the server for the current status of this phone's team(s) (the organisers may have confirmed it since).
      if (profile.phone) {
        fetchRegistrationStatus(ev._id, profile.phone)
          .then((rows) => { if (rows.length) setExisting(rows); })
          .catch(() => { /* keep what this device remembers */ });
      }
    }
    window.addEventListener(OPEN_REGISTRATION_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_REGISTRATION_EVENT, onOpen);
  }, []);

  useEffect(() => {
    if (!event) return undefined;
    const onKey = (e) => { if (e.key === "Escape") setEvent(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [event]);

  if (!event) return null;

  const closedByDate = isDeadlinePassed(event.registrationDeadline);
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    setError("");
    const size = Number(form.teamSize);
    if (!Number.isInteger(size) || size < 1) { setError("Enter how many players are in your team."); return; }
    setBusy(true);
    try {
      const data = await registerTeam({
        event: event._id,
        teamName: form.teamName.trim(),
        captainName: form.captainName.trim(),
        captainEmail: form.captainEmail.trim(),
        captainPhone: form.captainPhone.trim(),
        teamSize: size,
      });
      const reg = data.registration || {};
      const info = { teamName: reg.teamName || form.teamName.trim(), status: reg.status || (data.waitlisted ? "Waitlisted" : "Pending"), waitingListPosition: null, savedAt: Date.now() };
      saveRegistration(event._id, info);
      setResult({ ...info, message: data.message });
    } catch (err) {
      setError(err.message || "Registration failed. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fyt-reg-backdrop" role="presentation" onClick={() => setEvent(null)}>
      <div className="fyt-reg-dialog" role="dialog" aria-modal="true" aria-labelledby="fyt-reg-title" onClick={(e) => e.stopPropagation()}>
        <button type="button" className="fyt-reg-close" aria-label="Close" onClick={() => setEvent(null)}>×</button>
        <h2 id="fyt-reg-title">Register your team</h2>
        <p className="fyt-reg-sub">{event.eventName || "Tournament"}</p>

        {result ? (
          <div>
            <StatusBox info={result} />
            <p className="fyt-reg-note">{result.message}</p>
            <button type="button" className="fyt-btn-primary" onClick={() => setEvent(null)}>Done</button>
          </div>
        ) : (
          <>
            {existing.map((info) => <StatusBox key={info.teamName} info={info} />)}
            {closedByDate ? (
              <p className="fyt-reg-error" role="alert">The registration deadline for this tournament has passed.</p>
            ) : (
              <form onSubmit={submit} noValidate>
                <label>Team name<input value={form.teamName} onChange={set("teamName")} maxLength={100} required autoComplete="off" /></label>
                <label>Captain name<input value={form.captainName} onChange={set("captainName")} maxLength={100} required autoComplete="name" /></label>
                <label>Captain e-mail<input type="email" value={form.captainEmail} onChange={set("captainEmail")} maxLength={254} required autoComplete="email" /></label>
                <label>Captain mobile number<input type="tel" inputMode="tel" value={form.captainPhone} onChange={set("captainPhone")} maxLength={20} required autoComplete="tel" /></label>
                <label>Players in the team<input type="number" min="1" max="100" value={form.teamSize} onChange={set("teamSize")} required /></label>
                {error ? <p className="fyt-reg-error" role="alert">{error}</p> : null}
                <button type="submit" className="fyt-btn-primary" disabled={busy}>{busy ? "Registering…" : existing.length ? "Register another team" : "Register team"}</button>
                <p className="fyt-reg-note">There is no online payment. If the tournament is full your team joins the waiting list.</p>
              </form>
            )}
          </>
        )}
      </div>
    </div>
  );
}
