// API helper for the P1-P4 admin features (payments, players, team, registrations, add-on orders, reports, exports,
// activity log, notifications). Kept separate from api.js so the teammate's api.js stays untouched.
//
// Error handling (see docs/release/ADMIN_UI_INTEGRATION_GUIDE.md):
//   401            -> the stored sign-in is dropped and the app returns to the login screen
//   403 PASSWORD_CHANGE_REQUIRED -> the app shows the "choose a new password" screen
//   403 / 409 / 429 / 400 -> the server's own sentence is kept in error.message, the code in error.code
//   5xx / network  -> a friendly sentence (the server never sends internals)
import { API_URL } from "./config";

function token() {
  return localStorage.getItem("token");
}

export class AdminApiError extends Error {
  constructor(message, status, code, data) {
    super(message);
    this.name = "AdminApiError";
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

function query(params) {
  const p = new URLSearchParams();
  Object.entries(params || {}).forEach(([k, v]) => {
    if (v !== undefined && v !== null && String(v).trim() !== "") p.set(k, String(v).trim());
  });
  const s = p.toString();
  return s ? `?${s}` : "";
}

function signOutLocally() {
  localStorage.removeItem("token");
  localStorage.removeItem("admin");
  window.dispatchEvent(new Event("admin-auth-changed"));
}

function failFrom(response, data) {
  const status = response.status;
  const code = data && data.code;
  if (status === 401) {
    signOutLocally();
    return new AdminApiError((data && data.message) || "Your session has ended. Please sign in again.", 401, code, data);
  }
  if (status === 403 && code === "PASSWORD_CHANGE_REQUIRED") {
    const admin = (() => {
      try {
        return JSON.parse(localStorage.getItem("admin") || "null");
      } catch {
        return null;
      }
    })();
    if (admin && !admin.mustChangePassword) {
      localStorage.setItem("admin", JSON.stringify({ ...admin, mustChangePassword: true }));
      window.dispatchEvent(new Event("admin-auth-changed"));
    }
  }
  if (status === 429) {
    const wait = Number(data && data.retryAfterSeconds);
    const extra = wait > 0 ? ` Try again in about ${Math.max(1, Math.ceil(wait / 60))} minute(s).` : "";
    return new AdminApiError(`${(data && data.message) || "Too many requests."}${extra}`, 429, code, data);
  }
  if (status >= 500) return new AdminApiError("Something went wrong on the server. Please try again.", status, code, data);
  return new AdminApiError((data && (data.message || data.error)) || `Request failed (${status})`, status, code, data);
}

export async function adminRequest(path, { method = "GET", body, params, headers } = {}) {
  let response;
  try {
    response = await fetch(`${API_URL}${path}${query(params)}`, {
      method,
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        Authorization: token() ? `Bearer ${token()}` : "",
        ...(headers || {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new AdminApiError("Can't reach the server. Check your connection and try again.", 0, "NETWORK", null);
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw failFrom(response, data);
  return data;
}

// A fresh random id for money posts: a double click or retry is then recorded once (the server answers 200 duplicate).
export function newRequestId() {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

const get = (path, params) => adminRequest(path, { params });
const post = (path, body = {}) => adminRequest(path, { method: "POST", body });

// ---- account / session
export const getMe = () => get("/api/admin/me");
export async function changePassword(currentPassword, newPassword) {
  const data = await post("/api/auth/change-password", { currentPassword, newPassword });
  if (data.token) {
    localStorage.setItem("token", data.token);
    try {
      const admin = JSON.parse(localStorage.getItem("admin") || "{}");
      delete admin.mustChangePassword;
      localStorage.setItem("admin", JSON.stringify(admin));
    } catch {
      /* keep going */
    }
  }
  return data;
}

// ---- bookings: ledger
export const getBookingPayments = (id) => get(`/api/bookings/${id}/payments`);
export const recordPayment = (id, body) => post(`/api/bookings/${id}/payments`, { ...body, requestId: body.requestId || newRequestId() });
export const recordRefund = (id, body) => post(`/api/bookings/${id}/refunds`, { ...body, requestId: body.requestId || newRequestId() });
export const acceptLegacyPayment = (id) => post(`/api/bookings/${id}/payments/accept-legacy`, {});

// ---- payment history
export const listPayments = (p) => get("/api/admin/payments", p);
export const paymentTotals = (p) => get("/api/admin/payments/totals", p);
export const refundsDue = (p) => get("/api/admin/payments/refunds-due", p);
export const paymentClaims = (p) => get("/api/admin/payments/claims", p);
export const unverifiedBookings = (p) => get("/api/admin/payments/unverified", p);
export const reconcileLedger = () => get("/api/admin/payments/reconcile");

// ---- online payments (Razorpay, test mode): list, details, refunds, "check with Razorpay"
export const listOnlinePayments = (p) => get("/api/admin/online-payments", p);
export const onlinePaymentSummary = () => get("/api/admin/online-payments/summary");
export const getOnlinePayment = (paymentId) => get(`/api/admin/online-payments/${paymentId}`);
export const refundOnlinePayment = (paymentId, body) => post(`/api/admin/online-payments/${paymentId}/refund`, { ...body, requestId: body.requestId || newRequestId() });
export const syncOnlineRefund = (paymentId, refundId) => post(`/api/admin/online-payments/${paymentId}/refunds/${refundId}/sync`, {});
export const reconcileOnlineOrder = (orderId) => post(`/api/admin/online-payments/orders/${orderId}/reconcile`, {});

// ---- add-on orders
export const listAddonOrders = (p) => get("/api/admin/addon-orders", p);
export const getAddonOrder = (id) => get(`/api/admin/addon-orders/${id}`);
export const addonOrderAction = (id, action, body = {}) => post(`/api/admin/addon-orders/${id}/${action}`, body);

// ---- players
export const searchPlayers = (p) => get("/api/admin/players", p);
export const getPlayer = (id) => get(`/api/admin/players/${id}`);
export const addPlayerNote = (id, text) => post(`/api/admin/players/${id}/notes`, { text });
export const blockPlayer = (id, reason) => post(`/api/admin/players/${id}/block`, { reason });
export const unblockPlayer = (id, reason) => post(`/api/admin/players/${id}/unblock`, reason ? { reason } : {});

// ---- team
export const listTeam = () => get("/api/admin/team");
export const addTeamMember = (body) => post("/api/admin/team", body);
export const updateTeamMember = (id, body) => adminRequest(`/api/admin/team/${id}`, { method: "PUT", body });
export const teamAction = (id, action) => post(`/api/admin/team/${id}/${action}`, {});

// ---- registrations
export const listRegistrations = (p) => get("/api/admin/registrations", p);
export const registrationSummary = (p) => get("/api/admin/registrations/summary", p);
export const getRegistration = (id) => get(`/api/admin/registrations/${id}`);
export const setRegistrationStatus = (id, body) => adminRequest(`/api/registrations/${id}`, { method: "PUT", body });
export const promoteNext = (eventId) => post(`/api/admin/registrations/events/${eventId}/promote-next`, {});
export const recordEntryFee = (id, body) => post(`/api/admin/registrations/${id}/fees`, { ...body, requestId: body.requestId || newRequestId() });
export const refundEntryFee = (id, body) => post(`/api/admin/registrations/${id}/fee-refunds`, { ...body, requestId: body.requestId || newRequestId() });
export const setFeeWaiver = (id, waived, note) => post(`/api/admin/registrations/${id}/fee-waiver`, { waived, ...(note ? { note } : {}) });
export const repairCounters = (body) => post("/api/admin/registrations/repair-counters", body);

// ---- reports
export const getReport = (name, p) => get(`/api/admin/reports/${name}`, p);

// ---- activity + notifications
export const listActivity = (p) => get("/api/admin/activity", p);
export const activitySummary = (hours) => get("/api/admin/activity/summary", { hours });
export const listNotifications = (p) => get("/api/admin/notifications", p);
export const notificationCount = () => get("/api/admin/notifications/count");
export const markNotificationRead = (id) => post(`/api/admin/notifications/${id}/read`, {});
export const markAllNotificationsRead = () => post("/api/admin/notifications/read-all", {});

// ---- CSV download: fetch with the token, save the Blob under the server's file name.
// Returns { rows, page, hasMore, filename } so the page can offer "Download next part".
export async function downloadCsv(name, params) {
  let response;
  try {
    response = await fetch(`${API_URL}/api/admin/exports/${name}${query(params)}`, {
      headers: { Authorization: token() ? `Bearer ${token()}` : "" },
    });
  } catch {
    throw new AdminApiError("Can't reach the server. Check your connection and try again.", 0, "NETWORK", null);
  }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw failFrom(response, data);
  }
  const disposition = response.headers.get("Content-Disposition") || "";
  const match = /filename="?([^";]+)"?/i.exec(disposition);
  const filename = (match && match[1]) || name;
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return {
    filename,
    rows: Number(response.headers.get("X-Total-Count")) || 0,
    page: Number(response.headers.get("X-Page")) || 1,
    hasMore: response.headers.get("X-Has-More") === "true",
  };
}
