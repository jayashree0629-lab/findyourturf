const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const Admin = require("../models/Admin");
const { normaliseEmail, checkPassword } = require("../utils/adminPolicy");

// FIRST-OWNER SETUP (server side only; there is no sign-up page and no public setup route).
//
// At start-up, and ONLY when there is not a single admin account in the database, this creates the first account, as an
// OWNER, from settings you put on the server:
//
//   SEED_ADMIN_EMAIL      required: a real e-mail address (there is no default any more)
//   SEED_ADMIN_PASSWORD   required: at least 12 characters, not a common password, not containing the e-mail or name
//   SEED_ADMIN_NAME       optional
//
// The password you configured is treated as temporary: the first owner must choose a new one at the first sign-in
// (mustChangePassword), after which the configured one stops working. Once any admin exists these settings are ignored
// completely, so a leftover setting can never add, change or reset an account. Further admins are added by an owner
// (routes/adminRoutes.js). Lost every owner? See scripts/adminRecovery.js.

// SHA-256 of passwords that have been published in this repository. Anyone can
// know them, so they are refused even when configured on purpose.
const REFUSED_PASSWORD_HASHES = new Set([
  "7676aaafb027c825bd9abab78b234070e702752f625b752e55e55b48e607e358",
]);

const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");

async function seedAdmin() {
  try {
    const password = process.env.SEED_ADMIN_PASSWORD || "";

    if (String(process.env.SEED_ADMIN_RESET || "").toLowerCase() === "true") {
      console.warn("⚠️  SEED_ADMIN_RESET is ignored: startup never changes an existing admin password.");
    }

    if (!password.trim()) {
      console.warn("⚠️  SEED_ADMIN_PASSWORD is not set: no admin account was created. Existing accounts are unchanged.");
      return;
    }

    if (REFUSED_PASSWORD_HASHES.has(sha256(password))) {
      console.warn("⚠️  SEED_ADMIN_PASSWORD is a publicly known default: no admin account was created. Choose another password.");
      return;
    }

    // Only ever on an empty admin list.
    if ((await Admin.countDocuments({})) > 0) return;

    const email = normaliseEmail(process.env.SEED_ADMIN_EMAIL || "");
    if (!email) {
      console.warn("⚠️  SEED_ADMIN_EMAIL is missing or not a valid address: the first owner was not created.");
      return;
    }
    const name = (process.env.SEED_ADMIN_NAME || "Owner").trim() || "Owner";

    const policy = checkPassword(password, { email, name });
    if (!policy.ok) {
      console.warn(`⚠️  SEED_ADMIN_PASSWORD was not accepted, so the first owner was not created: ${policy.problems.join(" ")}`);
      return;
    }

    const hashed = await bcrypt.hash(password, 12);
    await Admin.create({ name, email, password: hashed, role: "owner", mustChangePassword: true });

    console.log(`🔑 Created the first owner account: ${email} (the password must be changed at the first sign-in)`);
  } catch (err) {
    console.error("⚠️  Failed to seed admin account:", err.message);
  }
}

module.exports = seedAdmin;
module.exports.REFUSED_PASSWORD_HASHES = REFUSED_PASSWORD_HASHES;
