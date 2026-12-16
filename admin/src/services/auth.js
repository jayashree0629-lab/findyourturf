import { API_URL } from "./config";

export async function loginAdmin(email, password) {
  const response = await fetch(`${API_URL}/api/auth/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      email,
      password,
    }),
  });

  const data = await response.json();

  if (!response.ok) {
    throw new Error(data.message || "Login failed");
  }

  localStorage.setItem("token", data.token);
  localStorage.setItem("admin", JSON.stringify(data.admin));

  return data;
}

export function getAdminToken() {
  return localStorage.getItem("token");
}

export function getAdmin() {
  const admin = localStorage.getItem("admin");

  if (!admin) {
    return null;
  }

  try {
    return JSON.parse(admin);
  } catch {
    return null;
  }
}

export function isAdminAuthenticated() {
  return Boolean(getAdminToken());
}

export function logoutAdmin() {
  localStorage.removeItem("token");
  localStorage.removeItem("admin");
}

// Asks for a password-reset e-mail. The server answers the same for any address, so this never says whether it is an admin.
export async function requestPasswordReset(email) {
  const response = await fetch(`${API_URL}/api/auth/forgot-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || "We couldn't send the reset e-mail. Please try again.");
  return data.message;
}

// Sets a new password with the one-time token from the e-mailed link.
export async function resetPasswordWithToken(token, newPassword) {
  const response = await fetch(`${API_URL}/api/auth/reset-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, newPassword }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || "We couldn't change the password. Please try again.");
  return data.message;
}
