const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const Admin = require("../models/Admin");

// Creates the admin portal account at startup, but only with a password you
// configure. An account that already exists is never changed or deleted here.
//
//   SEED_ADMIN_PASSWORD                  - required; without it nothing is created
//   SEED_ADMIN_EMAIL / SEED_ADMIN_NAME   - optional overrides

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

    const email = (process.env.SEED_ADMIN_EMAIL || "admin@turfhub.com")
      .toLowerCase()
      .trim();
    const name = process.env.SEED_ADMIN_NAME || "Turf Hub Admin";

    if (await Admin.findOne({ email })) return;

    const hashed = await bcrypt.hash(password, 12);
    await Admin.create({ name, email, password: hashed, role: "owner" });

    console.log(`🔑 Created admin account: ${email}`);
  } catch (err) {
    console.error("⚠️  Failed to seed admin account:", err.message);
  }
}

module.exports = seedAdmin;
module.exports.REFUSED_PASSWORD_HASHES = REFUSED_PASSWORD_HASHES;
