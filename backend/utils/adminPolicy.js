"use strict";

// Rules for admin e-mail addresses and passwords. Pure functions: no database, easy to test.

const MIN_PASSWORD_LENGTH = 12;
const MAX_PASSWORD_BYTES = 72; // bcrypt ignores everything after 72 bytes, so longer passwords would be silently cut

// Passwords nobody may use, compared in lower case.
const COMMON_PASSWORDS = new Set([
    "admin@123", "admin123", "admin1234", "administrator", "password", "password1", "password123", "password@123",
    "passw0rd", "12345678", "123456789", "1234567890", "123456789012", "qwertyuiop", "qwerty123", "letmein123",
    "welcome123", "iloveyou123", "turfhub", "turfhub123", "turfhub@123", "findyourturf", "findyourturf123",
    "findyourturf@123", "changeme123", "changethis", "change-me-please"
]);

// Returns a clean lower-case address, or null when the value is not a plausible e-mail address.
function normaliseEmail(value) {
    if (typeof value !== "string") return null;
    const email = value.trim().toLowerCase();
    if (email.length < 5 || email.length > 254) return null;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return null;
    return email;
}

// Returns { ok, problems } where problems are plain-language sentences (never contain the password).
function checkPassword(password, { email = "", name = "" } = {}) {
    const problems = [];
    if (typeof password !== "string" || password.length === 0) {
        return { ok: false, problems: ["Enter a password."] };
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
        problems.push(`Use at least ${MIN_PASSWORD_LENGTH} characters.`);
    }
    if (Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES) {
        problems.push(`Use at most ${MAX_PASSWORD_BYTES} bytes (about 70 characters).`);
    }
    const lower = password.toLowerCase();
    if (COMMON_PASSWORDS.has(lower)) {
        problems.push("That password is too common. Choose something only you would know.");
    }
    if (/^(.)\1+$/.test(password)) {
        problems.push("Do not repeat a single character.");
    }
    const local = typeof email === "string" ? email.split("@")[0].toLowerCase() : "";
    if (local.length >= 4 && lower.includes(local)) {
        problems.push("Do not include the e-mail address in the password.");
    }
    const firstName = typeof name === "string" ? name.trim().split(/\s+/)[0].toLowerCase() : "";
    if (firstName.length >= 5 && lower.includes(firstName)) {
        problems.push("Do not include your name in the password.");
    }
    return { ok: problems.length === 0, problems };
}

module.exports = { MIN_PASSWORD_LENGTH, MAX_PASSWORD_BYTES, normaliseEmail, checkPassword };
