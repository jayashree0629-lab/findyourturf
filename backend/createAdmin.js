// Creates an admin account in a LOCAL development or test database. Any other
// address is refused, so this script cannot touch a live site's data.
//
// Set these in the terminal (.env is deliberately not read), then run
// `node createAdmin.js`:
//   MONGODB_URI     mongodb://127.0.0.1:27017/<database>
//   ADMIN_EMAIL     required
//   ADMIN_PASSWORD  required
// An existing account is never deleted. Its password is changed only with
// ADMIN_UPDATE_PASSWORD=true.
const crypto = require("crypto");
const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const Admin = require("./models/Admin");
const { REFUSED_PASSWORD_HASHES } = require("./config/seedAdmin");

// One host, and it must be this computer. No "@" may appear after the host
// (the driver would read what follows it as a different server), and only
// harmless options are accepted (a proxy option would send traffic elsewhere).
const LOCAL_URI = /^mongodb:\/\/(?:[^@\s/?#,\\]*@)?(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?(?:\/[^@\s?#\\]*)?(?:\?(?:(?:authSource|authMechanism|replicaSet|directConnection)=[\w.-]*(?:&|$))*)?$/;

const isLocalDatabase = (uri) => typeof uri === "string" && LOCAL_URI.test(uri);

// Returns the exit code. Passwords and the connection string are never printed.
async function createAdmin(env = process.env, log = console) {
  const uri = env.MONGODB_URI;
  const email = String(env.ADMIN_EMAIL || "").toLowerCase().trim();
  const password = env.ADMIN_PASSWORD || "";

  if (!email || !password.trim()) {
    log.error("Set both ADMIN_EMAIL and ADMIN_PASSWORD. Nothing was changed.");
    return 1;
  }
  if (REFUSED_PASSWORD_HASHES.has(crypto.createHash("sha256").update(password).digest("hex"))) {
    log.error("ADMIN_PASSWORD is a publicly known default. Choose another. Nothing was changed.");
    return 1;
  }
  if (!isLocalDatabase(uri)) {
    log.error("Refused: MONGODB_URI must point to a database on this computer (mongodb://localhost or 127.0.0.1). Nothing was changed.");
    return 1;
  }

  try {
    // directConnection: never follow a server's list of other servers.
    await mongoose.connect(uri, { directConnection: true, serverSelectionTimeoutMS: 5000 });

    const existing = await Admin.findOne({ email });

    if (existing) {
      if (String(env.ADMIN_UPDATE_PASSWORD || "").toLowerCase() !== "true") {
        log.error("An admin with this email already exists. Nothing was changed. To change its password, set ADMIN_UPDATE_PASSWORD=true.");
        return 1;
      }
      existing.password = await bcrypt.hash(password, 12);
      await existing.save();
      log.log(`Password updated for ${email}.`);
      return 0;
    }

    await Admin.create({ name: "Super Admin", email, password: await bcrypt.hash(password, 12), role: "owner" });
    log.log(`Created admin ${email}.`);
    return 0;
  } catch (error) {
    log.error(`Could not create the admin (${error.name}).`);
    return 1;
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  createAdmin().then((code) => process.exit(code));
}

module.exports = { createAdmin, isLocalDatabase };
