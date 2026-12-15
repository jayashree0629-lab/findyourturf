// Tournament registration: talks to the real backend (replaces the old Google Form link).
// A team's last known answer is remembered on this device so the site can say "You are registered" right away; the
// backend (POST /api/registrations/status) is asked for the up-to-date status when the form is opened.
import { API_URL } from "./config";

const STORE_KEY = "fyt_registrations";

async function post(path, body) {
  let response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    const error = new Error("Unable to reach the server. Please check your connection and try again.");
    error.isNetworkError = true;
    throw error;
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    // The registration route puts the specific reason in `error` (for example "Captain email is not a valid address.").
    const specific = typeof data.error === "string" && data.error !== "Duplicate registration" ? data.error : "";
    const error = new Error(specific || data.message || `Request failed (${response.status})`);
    error.status = response.status;
    error.code = data.code;
    throw error;
  }
  return data;
}

export function registerTeam(payload) {
  return post("/api/registrations", { ...payload, source: "Website" });
}

export async function fetchRegistrationStatus(event, captainPhone) {
  const data = await post("/api/registrations/status", { event, captainPhone });
  return data.registrations || [];
}

function readAll() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORE_KEY) || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function getSavedRegistration(eventId) {
  return readAll()[eventId] || null;
}

export function saveRegistration(eventId, info) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({ ...readAll(), [eventId]: info }));
  } catch {
    /* storage unavailable: the status can still be looked up from the server */
  }
}

// Same open/closed rule as the backend: the deadline day itself is still open (India time).
export function isDeadlinePassed(deadline, now = new Date()) {
  const d = new Date(deadline);
  if (!deadline || Number.isNaN(d.getTime())) return false;
  const istDay = new Date(d.getTime() + 5.5 * 3600000).toISOString().slice(0, 10);
  const endOfDay = Date.parse(`${istDay}T00:00:00.000Z`) - 5.5 * 3600000 + 24 * 3600000;
  return now.getTime() >= endOfDay;
}

export const OPEN_REGISTRATION_EVENT = "fyt:register";
export function openRegistration(event) {
  window.dispatchEvent(new CustomEvent(OPEN_REGISTRATION_EVENT, { detail: event }));
}
