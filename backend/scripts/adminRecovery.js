"use strict";

// Server-side recovery for admin accounts. Run by whoever controls the server; there is no web page or API for it.
//
//   MONGODB_URI=<the database address>  node scripts/adminRecovery.js status
//   MONGODB_URI=...  node scripts/adminRecovery.js fix-legacy-roles [--admin-as=manager|staff] [--apply --confirm-database=<name>]
//   MONGODB_URI=...  node scripts/adminRecovery.js restore-owner --email=<address> [--even-if-owner-exists] [--apply --confirm-database=<name>]
//   MONGODB_URI=...  node scripts/adminRecovery.js issue-temp-password --email=<address> [--apply --confirm-database=<name>]
//
// Without --apply it only shows what it WOULD do. The address is read from the environment only (this script never reads a
// .env file) and is never printed. It never deletes anything. See utils/adminRecovery.js for what each command does.

const mongoose = require("mongoose");
const Admin = require("../models/Admin");
const AuditLog = require("../models/AuditLog");
const { run } = require("../utils/adminRecovery");

async function main() {
    const uri = process.env.MONGODB_URI;
    if (!uri) {
        console.error("Set MONGODB_URI in the terminal for this one command. Nothing was changed.");
        return 2;
    }
    try {
        // This command never builds indexes or collections: it only reads and updates existing admin accounts.
        mongoose.set("autoIndex", false);
        mongoose.set("autoCreate", false);
        await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
        const databaseName = mongoose.connection.name;
        const writeAudit = async ({ action, detail, targetId }) => {
            try {
                await AuditLog.create({ adminEmail: "(server command)", adminRole: "", action, method: "CLI", outcome: "success", status: 200, detail, targets: { admin: String(targetId) } });
            } catch { /* the log is best effort; the change itself already happened */ }
        };
        return await run(process.argv.slice(2), { Admin, writeAudit, databaseName });
    } catch (error) {
        console.error(`Could not finish (${error && error.name}). Check the database address and try again.`);
        return 1;
    } finally {
        await mongoose.disconnect().catch(() => {});
    }
}

if (require.main === module) main().then((code) => process.exit(code));
module.exports = { main };
